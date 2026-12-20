use super::{backup, rebuild, version, Result};
use crate::{clock, err, storage::media_database as media};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::path::Path;

pub(super) const VERSION: i64 = 29;

pub(super) fn require_room(db: &Connection, root: &Path) -> Result<()> {
    let size: i64 = db
        .query_row(
            "SELECT page_count*page_size FROM pragma_page_count,pragma_page_size",
            [],
            |row| row.get(0),
        )
        .map_err(err)?;
    let bytes: i64 = if crate::workspace::model::table_exists(db, "media_objects")? {
        db.query_row(
            "SELECT coalesce(sum(size),0) FROM media_objects",
            [],
            |row| row.get(0),
        )
        .map_err(err)?
    } else {
        0
    };
    let needed = required_bytes(
        u64::try_from(size).map_err(err)?,
        u64::try_from(bytes).map_err(err)?,
    );
    if backup::free_bytes(root)? < needed {
        return Err(format!("There is not enough space to move the attachments safely. This upgrade needs {} MiB free.", needed.div_ceil(1024*1024)));
    }
    Ok(())
}

fn required_bytes(workspace: u64, attachments: u64) -> u64 {
    workspace
        .saturating_mul(2)
        .saturating_add(workspace.div_ceil(2))
        .saturating_add(attachments)
}

fn objects(db: &Connection) -> Result<Vec<(String, i64)>> {
    let mut statement = db
        .prepare("SELECT digest,size FROM media_objects ORDER BY digest")
        .map_err(err)?;
    let rows = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
}

fn chunk_count(db: &Connection) -> Result<i64> {
    db.query_row("SELECT count(*) FROM media_chunks", [], |row| row.get(0))
        .map_err(err)
}

fn signature(db: &Connection, digest: &str, size: i64) -> Result<i64> {
    let mut query = db
        .prepare("SELECT sequence,data FROM media_chunks WHERE digest=? ORDER BY sequence")
        .map_err(err)?;
    let mut rows = query.query([digest]).map_err(err)?;
    let mut hash = Sha256::new();
    let mut bytes = 0i64;
    let mut chunks = 0i64;
    while let Some(row) = rows.next().map_err(err)? {
        let sequence: i64 = row.get(0).map_err(err)?;
        let data: Vec<u8> = row.get(1).map_err(err)?;
        let expected = (size - bytes).clamp(0, crate::storage::media::CHUNK as i64) as usize;
        if sequence != chunks || expected == 0 || data.len() != expected {
            return Err(
                "An attachment has an invalid chunk sequence or size. Its original copy was kept."
                    .into(),
            );
        }
        bytes = bytes
            .checked_add(data.len() as i64)
            .ok_or("Attachment size overflow.")?;
        chunks += 1;
        hash.update(&data);
    }
    if bytes != size || format!("{:x}", hash.finalize()) != digest {
        return Err(
            "An attachment failed size or content verification. Its original copy was kept.".into(),
        );
    }
    Ok(chunks)
}

pub(crate) fn copy_objects(
    source: &Connection,
    destination: &mut Connection,
    repair_existing: bool,
) -> Result<()> {
    let rows = objects(source)?;
    let tx = destination
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let now = clock::now();
    let mut source_chunks = source
        .prepare("SELECT sequence,data FROM media_chunks WHERE digest=? ORDER BY sequence")
        .map_err(err)?;
    let mut insert = tx
        .prepare("INSERT INTO media_chunks(digest,sequence,data) VALUES(?1,?2,?3)")
        .map_err(err)?;
    for (digest, size) in rows {
        let added = tx.execute("INSERT INTO media_objects(digest,size,created_at) VALUES(?1,?2,?3) ON CONFLICT(digest) DO NOTHING", params![digest,size,now]).map_err(err)?;
        if added == 0 {
            if !repair_existing
                || signature(&tx, &digest, size).is_ok()
                    && tx
                        .query_row(
                            "SELECT size FROM media_objects WHERE digest=?1",
                            [&digest],
                            |row| row.get::<_, i64>(0),
                        )
                        .map_err(err)?
                        == size
            {
                continue;
            }
            tx.execute("DELETE FROM media_chunks WHERE digest=?1", [&digest])
                .map_err(err)?;
            tx.execute(
                "UPDATE media_objects SET size=?1,unlinked_at=NULL WHERE digest=?2",
                params![size, digest],
            )
            .map_err(err)?;
        }
        let mut chunks = source_chunks.query([&digest]).map_err(err)?;
        while let Some(chunk) = chunks.next().map_err(err)? {
            insert
                .execute(params![
                    digest,
                    chunk.get::<_, i64>(0).map_err(err)?,
                    chunk.get::<_, Vec<u8>>(1).map_err(err)?
                ])
                .map_err(err)?;
        }
    }
    drop(insert);
    tx.commit().map_err(err)
}

pub(crate) fn verify_objects(source: &Connection, destination: &Connection) -> Result<()> {
    let source_objects = objects(source)?;
    let mut verified = 0;
    let mut target_size = destination
        .prepare("SELECT size FROM media_objects WHERE digest=?")
        .map_err(err)?;
    for (digest, size) in source_objects {
        let actual = target_size
            .query_row([&digest], |row| row.get::<_, i64>(0))
            .map_err(err)?;
        let chunks = signature(source, &digest, size)?;
        if actual != size || signature(destination, &digest, size)? != chunks {
            return Err("Attachment copies do not match the original object and chunk counts. Original attachments were kept.".into());
        }
        verified += chunks;
    }
    if verified != chunk_count(source)? {
        return Err("The original database contains attachment chunks without a matching object. Original attachments were kept.".into());
    }
    Ok(())
}

pub(super) fn prepare(db: &Connection, root: &Path, current_backup: Option<&Path>) -> Result<()> {
    let current_backup = current_backup.filter(|path| {
        crate::sqlite::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .is_ok_and(|snapshot| version(&snapshot).is_ok_and(|found| found == VERSION - 1))
    });
    if current_backup.is_none() {
        // A legacy table rebuild may have increased the DB size before the split.
        require_room(db, root)?;
    }
    backup::before_media_split(db, root, current_backup)?;
    let missing: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM (
           SELECT digest FROM media_links UNION SELECT digest FROM message_attachments
           UNION SELECT digest FROM media_drafts
         ) refs WHERE NOT EXISTS(SELECT 1 FROM media_objects o WHERE o.digest=refs.digest))",
            [],
            |row| row.get(0),
        )
        .map_err(err)?;
    if missing {
        return Err(
            "The workspace has attachment references without a matching original object.".into(),
        );
    }
    let mut target = media::initialize(root)?;
    copy_objects(db, &mut target, false)?;
    let pending: i64 = target
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))
        .map_err(err)?;
    if pending != 0 {
        return Err("The attachment copy is still busy. Original attachments were kept.".into());
    }
    drop(target);
    stop("copied");
    let verified = media::reader(&root.join(media::FILE))?;
    verify_objects(db, &verified)?;
    stop("verified");
    Ok(())
}

pub(super) fn strip(tx: &Transaction<'_>) -> Result<()> {
    tx.execute_batch("DROP TRIGGER drop_unused_media;")
        .map_err(err)?;
    rebuild(
        tx,
        "media_links",
        "(
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        digest TEXT NOT NULL,
        name TEXT NOT NULL,
        PRIMARY KEY(thread_id,digest,name)
    ) STRICT",
        &[
            ("rowid", "rowid"),
            ("thread_id", "thread_id"),
            ("digest", "digest"),
            ("name", "name"),
        ],
    )?;
    tx.execute_batch(
        "DROP TABLE media_chunks; DROP TABLE media_objects;
        INSERT INTO renderer_records(key,value) VALUES('media-split-vacuum-v29','true');",
    )
    .map_err(err)
}

pub(super) fn vacuum_pending(db: &Connection) -> Result<bool> {
    if version(db)? < VERSION {
        return Ok(false);
    }
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM renderer_records WHERE key='media-split-vacuum-v29')",
        [],
        |row| row.get(0),
    )
    .map_err(err)
}

pub(super) fn vacuum(db: &Connection) -> Result<()> {
    if vacuum_pending(db)? {
        db.execute_batch(
            "VACUUM; DELETE FROM renderer_records WHERE key='media-split-vacuum-v29';",
        )
        .map_err(err)?;
    }
    Ok(())
}

pub(super) fn retry_vacuum(db: &Connection) {
    if let Err(error) = vacuum(db) {
        eprintln!(
            "Workspace attachment storage moved. Disk compaction will be retried later: {error}"
        );
    }
}

pub(super) fn stop(phase: &str) {
    #[cfg(test)]
    if std::env::var("T2E_TEST_MEDIA_SPLIT_STOP").is_ok_and(|stop| stop == phase) {
        std::process::exit(71);
    }
    #[cfg(not(test))]
    let _ = phase;
}
