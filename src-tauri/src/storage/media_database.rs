use crate::{clock, err, profile::ProfileRoot, workspace::migrations};
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

pub(crate) const FILE: &str = "media.sqlite3";
pub(crate) const SCHEMA: &str = include_str!("../../media-schema.sql");
type Result<T> = std::result::Result<T, String>;

pub(crate) fn profile(db: &Connection) -> Result<&Path> {
    db.path()
        .and_then(|path| Path::new(path).parent())
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| "Attachments need a workspace profile on disk.".into())
}

pub(crate) fn initialize(root: &Path) -> Result<Connection> {
    let db = crate::sqlite::open(root.join(FILE)).map_err(err)?;
    if t2e_worker::storage::version(&db)? == 0 {
        db.pragma_update(None, "auto_vacuum", 2).map_err(err)?;
    }
    t2e_worker::storage::upgrade_to_v1(&db, |tx| tx.execute_batch(SCHEMA).map_err(err))?;
    migrations::enable_wal(&db)?;
    Ok(db)
}

pub(crate) fn writer(root: &Path) -> Result<Connection> {
    let db = crate::sqlite::open_with_flags(root.join(FILE), OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(err)?;
    check_version(&db)?;
    t2e_worker::storage::configure_reader(&db)?;
    Ok(db)
}

pub(crate) fn reader(path: &Path) -> Result<Connection> {
    let db = crate::sqlite::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
    check_version(&db)?;
    t2e_worker::storage::configure_reader(&db)?;
    Ok(db)
}

fn check_version(db: &Connection) -> Result<()> {
    if t2e_worker::storage::version(db)? != 1 {
        return Err(
            "The attachment database could not be opened with its expected version.".into(),
        );
    }
    Ok(())
}

pub(crate) fn attach(db: &Connection, root: &Path) -> Result<()> {
    attach_path(db, &root.join(FILE))
}

pub(crate) fn attach_path(db: &Connection, path: &Path) -> Result<()> {
    let mut uri =
        url::Url::from_file_path(path).map_err(|()| "Invalid attachment database path.")?;
    uri.query_pairs_mut().append_pair("mode", "ro");
    db.execute("ATTACH DATABASE ?1 AS media_store", [uri.as_str()])
        .map_err(err)?;
    let version = db
        .query_row("PRAGMA media_store.user_version", [], |r| {
            r.get::<_, i64>(0)
        })
        .map_err(err)?;
    if version != 1 {
        return Err(
            "The attachment database could not be opened with its expected version.".into(),
        );
    }
    Ok(())
}

pub(crate) fn verify_references(db: &Connection) -> Result<()> {
    let missing: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM (
          SELECT digest FROM media_links UNION SELECT digest FROM message_attachments
          UNION SELECT digest FROM media_drafts
        ) refs WHERE NOT EXISTS(SELECT 1 FROM media_store.media_objects m WHERE m.digest=refs.digest))",
        [],
        |row| row.get(0),
    ).map_err(err)?;
    if missing {
        return Err(
            "The attachment database is missing records referenced by the workspace.".into(),
        );
    }
    Ok(())
}

pub(crate) fn keep_objects(root: &Path) -> Result<crate::file_lock::FileLock> {
    migrations::until(root, Duration::from_secs(10), || {
        migrations::share_file(root, "media-objects.lock")
    })
}

pub(crate) fn backup_path(workspace: &Path) -> Result<PathBuf> {
    let name = workspace
        .file_name()
        .ok_or("Invalid workspace backup path.")?;
    let mut suffix = name.to_os_string();
    suffix.push(".media.sqlite3");
    Ok(workspace.with_file_name(suffix))
}

pub(crate) const DAY: i64 = 86_400;

pub(super) fn collect_daily(root: &Path) -> Result<()> {
    const SECTION: &str = "media-cleanup";
    let profile = ProfileRoot(root.to_owned());
    let day = clock::today(root).to_string();
    if profile
        .read(SECTION)
        .map_err(err)?
        .and_then(|value| value["day"].as_str().map(str::to_owned))
        .is_some_and(|prior| prior >= day)
    {
        return Ok(());
    }
    if !root.join(FILE).is_file() {
        return Ok(());
    }
    let db = crate::workspace::model::database(root)?;
    if collect(root, &db, clock::now())?.is_some() {
        profile
            .write(SECTION, &serde_json::json!({"day":day}))
            .map_err(err)?;
    }
    Ok(())
}

pub(super) fn collect(root: &Path, db: &Connection, now: i64) -> Result<Option<usize>> {
    let Some(_guard) = migrations::exclusive_file(root, "media-objects.lock")? else {
        return Ok(None);
    };
    let mut media = writer(root)?;
    let tx = media
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut query = tx
        .prepare("SELECT digest,unlinked_at FROM media_objects")
        .map_err(err)?;
    let objects = query
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(query);
    let mut links = db
        .prepare(
            "SELECT digest FROM media_links
        UNION SELECT digest FROM message_attachments UNION SELECT digest FROM media_drafts",
        )
        .map_err(err)?;
    let linked = links
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<std::collections::HashSet<_>>>()
        .map_err(err)?;
    let mut removed = 0;
    for (digest, unlinked) in objects {
        if linked.contains(&digest) {
            if unlinked.is_some() {
                tx.execute(
                    "UPDATE media_objects SET unlinked_at=NULL WHERE digest=?",
                    [&digest],
                )
                .map_err(err)?;
            }
        } else if unlinked.is_some_and(|since| since <= now.saturating_sub(DAY)) {
            removed += tx
                .execute("DELETE FROM media_objects WHERE digest=?", [&digest])
                .map_err(err)?;
        } else if unlinked.is_none() {
            tx.execute(
                "UPDATE media_objects SET unlinked_at=?1 WHERE digest=?2",
                params![now, digest],
            )
            .map_err(err)?;
        }
    }
    tx.commit().map_err(err)?;
    if db_has_free_pages(&media)? {
        {
            let mut reclaim = media.prepare("PRAGMA incremental_vacuum").map_err(err)?;
            let mut rows = reclaim.query([]).map_err(err)?;
            while rows.next().map_err(err)?.is_some() {}
        }
        media
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .map_err(err)?;
    }
    Ok(Some(removed))
}

fn db_has_free_pages(db: &Connection) -> Result<bool> {
    db.pragma_query_value(None, "freelist_count", |row| row.get::<_, i64>(0))
        .map(|count| count > 0)
        .map_err(err)
}
