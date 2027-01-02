mod backup;
mod barrier;
mod consolidate;
pub(crate) mod media_split;
mod open;
pub mod progress;
mod rebuild;
mod recovery;
mod schedule_zones;
mod stored_keys;
mod strict;
mod workspace_upgrade;

#[cfg(test)]
pub(crate) use workspace_upgrade::fixture_steps;

use crate::err;
use crate::language::Language;
use rusqlite::{Connection, Transaction, TransactionBehavior};
use std::path::Path;

pub use backup::write as write_backup;
pub(crate) use barrier::{exclusive_file, live_workers, share_file, until, upgrade_is_waiting};
#[cfg(test)]
pub(crate) fn wait_like_an_app_that_wants_to_upgrade(root: &Path) -> crate::file_lock::FileLock {
    barrier::announce_waiting(root).unwrap().unwrap()
}
pub(crate) use open::{database, reader, reopen, Reader};
pub use open::{forbid_upgrades, is_behind, restore};
pub use rebuild::rebuild;
pub use recovery::{explain, show as show_start_failure, StartFailure, Unavailable};
pub use schedule_zones::show as show_schedule_zone_upgrade;

pub type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy)]
pub enum Up {
    Baseline(fn(&mut Connection) -> Result<()>),
    Sql(&'static str),
    Run(fn(&Transaction) -> Result<()>),
    RunProfile(fn(&Transaction, &Path) -> Result<()>),
    MediaSplit,
}

#[derive(Clone, Copy)]
pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub destructive: bool,
    pub rebuilds: bool,
    pub up: Up,
}

pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "legacy_baseline",
        destructive: false,
        rebuilds: false,
        up: Up::Baseline(super::legacy_baseline::run),
    },
    Migration {
        version: 2,
        name: "upgrade_workspace",
        destructive: true,
        rebuilds: true,
        up: Up::RunProfile(workspace_upgrade::run),
    },
    Migration {
        version: 3,
        name: "split_attachments",
        destructive: true,
        rebuilds: true,
        up: Up::MediaSplit,
    },
    Migration {
        version: 4,
        name: "link_alert_messages",
        destructive: false,
        rebuilds: false,
        up: Up::Sql(include_str!("link_alert_messages.sql")),
    },
    Migration {
        version: 5,
        name: "overlay_shortcuts",
        destructive: false,
        rebuilds: false,
        up: Up::Sql(include_str!("overlay_shortcuts.sql")),
    },
    Migration {
        version: 6,
        name: "keep_worktree_branches",
        destructive: false,
        rebuilds: false,
        up: Up::Sql(include_str!("keep_worktree_branches.sql")),
    },
    Migration {
        version: 7,
        name: "task_changes",
        destructive: false,
        rebuilds: false,
        up: Up::Sql(include_str!("task_changes.sql")),
    },
    Migration {
        version: 8,
        name: "drop_imported_project_folders",
        destructive: true,
        rebuilds: false,
        up: Up::Sql(include_str!("drop_imported_project_folders.sql")),
    },
    Migration {
        version: 9,
        name: "dedupe_improvement_verifications",
        destructive: true,
        rebuilds: false,
        up: Up::Sql(include_str!("dedupe_improvement_verifications.sql")),
    },
    Migration {
        version: 10,
        name: "external_remote_access",
        destructive: false,
        rebuilds: false,
        up: Up::Sql(include_str!("external_remote_access.sql")),
    },
    Migration {
        version: 11,
        name: "substring_search",
        destructive: true,
        rebuilds: false,
        up: Up::Sql(include_str!("substring_search.sql")),
    },
    Migration {
        version: 12,
        name: "project_features",
        destructive: true,
        rebuilds: false,
        up: Up::RunProfile(features),
    },
    Migration {
        version: 13,
        name: "task_leftovers",
        destructive: false,
        rebuilds: false,
        up: Up::Sql(include_str!("leftovers.sql")),
    },
    Migration {
        version: 14,
        name: "drop_client_requests",
        destructive: true,
        rebuilds: false,
        up: Up::Sql(include_str!("drop_client_requests.sql")),
    },
];

fn features(tx: &Transaction, root: &Path) -> Result<()> {
    tx.execute_batch(include_str!("features.sql"))
        .map_err(err)?;
    let mut stmt = tx
        .prepare("SELECT thread_id,state,kept_branches FROM project_worktrees ORDER BY thread_id")
        .map_err(err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(stmt);
    for (thread, state, raw) in rows {
        let group = crate::flows::folder_threads(tx, &thread)?;
        let id = &group[0];
        let tree = root.join("worktrees").join(id);
        let kept: serde_json::Value =
            serde_json::from_str(raw.as_deref().unwrap_or("{}")).map_err(err)?;
        let saved = kept.as_object().is_some_and(|b| !b.is_empty());
        if state == "source" && !saved && !tree.exists() {
            continue;
        }
        let state = if state == "source" {
            if saved {
                "parked"
            } else {
                "active"
            }
        } else {
            &state
        };
        let mut branches = kept.as_object().cloned().unwrap_or_default();
        let mut dirs = vec![(".".to_owned(), tree.clone())];
        if !tree.join(".git").exists() {
            dirs = std::fs::read_dir(&tree)
                .into_iter()
                .flatten()
                .flatten()
                .map(|d| (d.file_name().to_string_lossy().into_owned(), d.path()))
                .collect();
        }
        for (key, path) in dirs {
            if path.join(".git").is_file() {
                if let Ok(name) = crate::organizations::project_git::migration_branch(&path) {
                    branches.insert(key, name.into());
                }
            }
        }
        let mut data = serde_json::json!({});
        let mut branch = String::new();
        for (key, name) in branches {
            if let Some(b) = name.as_str() {
                branch = b.to_owned();
                data[key] = serde_json::json!({"branch":b,"app_owned":([format!("bot/{}",id.get(..8).unwrap_or("")),format!("bot/{}",id.get(..12).unwrap_or(""))].contains(&branch)),"start_sha":null});
            }
        }
        let now = crate::clock::now();
        tx.execute("INSERT OR IGNORE INTO project_features(id,project_id,title,branch,state,worktrees,kept_branches,created_at,last_active_at) SELECT ?1,space_id,title,?2,?3,?4,?5,?6,?6 FROM threads WHERE id=?1",rusqlite::params![id,branch,state,data.to_string(),raw,now]).map_err(err)?;
        for member in &group {
            tx.execute(
                "UPDATE threads SET feature_id=?1,writes_feature=1 WHERE id=?2",
                rusqlite::params![id, member],
            )
            .map_err(err)?;
        }
    }
    tx.execute_batch("DROP TABLE project_worktrees")
        .map_err(err)
}

pub const LATEST: i64 = MIGRATIONS[MIGRATIONS.len() - 1].version;

pub fn version(db: &Connection) -> Result<i64> {
    t2e_worker::storage::version(db)
}

fn version_label(language: Language, version: i64) -> String {
    language.fill("Version {version}", "{version}번", &[("version", &version)])
}

fn newer(language: Language, found: i64) -> String {
    language.fill("This workspace was written by a newer version of the app. Please update the app. (Workspace version {found}, this app supports version {LATEST}.)","더 새 버전의 앱이 쓴 저장소라 열 수 없어요. 앱을 업데이트해 주세요. (저장소 {found}번, 이 앱 {LATEST}번)",&[("found",&found),("LATEST",&LATEST)])
}

pub(crate) fn enable_wal(db: &Connection) -> Result<()> {
    let mode: String = db
        .query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))
        .map_err(err)?;
    if mode != "wal" {
        return Err("Workspace requires WAL support.".into());
    }
    Ok(())
}

fn bootstrap_empty(db: &mut Connection, root: &Path) -> Result<bool> {
    if version(db)? != 0
        || db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM main.sqlite_schema)",
                [],
                |row| row.get::<_, bool>(0),
            )
            .map_err(err)?
    {
        return Ok(false);
    }

    let media = crate::storage::media_database::initialize(root)?;
    let detached: bool = media
        .query_row("SELECT EXISTS(SELECT 1 FROM media_objects)", [], |row| {
            row.get(0)
        })
        .map_err(err)?;
    if detached {
        return Err(Language::read(root)
            .text(
                "Attachments already exist and were preserved. If you have a matching workspace backup, restore it before reopening.",
                "기존 첨부 데이터는 보존했어요. 첨부와 짝이 맞는 작업 DB 백업이 있다면 복원한 뒤 다시 열어 주세요.",
            )
            .into());
    }

    enable_wal(db)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute_batch(include_str!("../../../schema.sql"))
        .map_err(err)?;
    tx.pragma_update(None, "user_version", LATEST)
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(true)
}

struct ForeignKeysOff<'a>(&'a Connection);

impl<'a> ForeignKeysOff<'a> {
    fn new(db: &'a Connection) -> Result<Self> {
        db.execute_batch("PRAGMA foreign_keys=OFF").map_err(err)?;
        Ok(Self(db))
    }
}

impl Drop for ForeignKeysOff<'_> {
    fn drop(&mut self) {
        let _ = self.0.execute_batch("PRAGMA foreign_keys=ON");
    }
}

fn broken_references(db: &Connection) -> Result<usize> {
    let mut check = db.prepare("PRAGMA foreign_key_check").map_err(err)?;
    let rows = check.query_map([], |_| Ok(())).map_err(err)?;
    Ok(rows
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?
        .len())
}

fn run_step(up: &Up, tx: &Transaction, root: &Path) -> Result<()> {
    match *up {
        Up::Baseline(_) => Err("The legacy baseline must run before the migration batch.".into()),
        Up::Sql(sql) => tx.execute_batch(sql).map_err(err),
        Up::Run(run) => run(tx),
        Up::RunProfile(run) => run(tx, root),
        Up::MediaSplit => media_split::strip(tx),
    }
}

fn apply_batch<'a>(
    db: &Connection,
    migrations: &'a [Migration],
    root: &Path,
) -> std::result::Result<(), (&'a Migration, String)> {
    let Some(first) = migrations.first() else {
        return Ok(());
    };
    let last = &migrations[migrations.len() - 1];
    let rebuilds = migrations.iter().any(|migration| migration.rebuilds);
    let _foreign_keys = rebuilds
        .then(|| ForeignKeysOff::new(db))
        .transpose()
        .map_err(|reason| (first, reason))?;
    let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate)
        .map_err(|cause| (first, err(cause)))?;
    let from = version(&tx).map_err(|reason| (first, reason))?;
    if from >= last.version {
        return Ok(());
    }
    for migration in migrations
        .iter()
        .filter(|migration| migration.version > from)
    {
        run_step(&migration.up, &tx, root).map_err(|reason| (migration, reason))?;
    }
    tx.pragma_update(None, "user_version", last.version)
        .map_err(|cause| (last, err(cause)))?;
    if rebuilds {
        let broken = broken_references(&tx).map_err(|reason| (last, reason))?;
        if broken > 0 {
            return Err((last, format!("{broken} row(s) point to a missing parent.")));
        }
    }
    tx.commit().map_err(|cause| (last, err(cause)))
}

pub fn apply(db: &mut Connection, root: &Path, list: &[Migration]) -> Result<()> {
    let from = version(db)?;
    apply_with_backup_format(db, root, list, from, backup::Format::for_version(from))
}

#[cfg(test)]
pub(crate) fn apply_fixture(db: &mut Connection, root: &Path, list: &[Migration]) -> Result<()> {
    let from = version(db)?;
    apply_with_backup_format(db, root, list, from, backup::Format::Embedded)
}

fn apply_with_backup_format(
    db: &mut Connection,
    root: &Path,
    list: &[Migration],
    from: i64,
    backup_format: backup::Format,
) -> Result<()> {
    let mut pending = &list[list.partition_point(|migration| migration.version <= from)..];
    let Some(first) = pending.first() else {
        return Ok(());
    };
    if pending
        .iter()
        .any(|migration| matches!(migration.up, Up::MediaSplit))
    {
        media_split::require_room(db, root)?;
    }
    let first_destructive = pending
        .iter()
        .find(|m| m.destructive || m.rebuilds)
        .map(|m| m.version);
    let stages = progress::stages(pending, first.version == 1 || first_destructive.is_some());
    let starts = |stage: progress::Stage| {
        if stages.contains(&stage) {
            progress::report(progress::Event::Begin(stage));
        }
    };
    progress::report(progress::Event::Plan(stages.clone()));
    starts(progress::Stage::Backup);
    let saved = backup::before(db, root, first.version, first_destructive, backup_format)?;
    enable_wal(db)?;
    starts(progress::Stage::Workspace);
    let explain = |migration: &Migration, reason: String| {
        let language = Language::read(root);
        let detail = language.text(
            "The workspace could not be upgraded and was not opened.",
            "저장소를 새 형식으로 바꾸지 못해 열지 않았어요.",
        );
        let stage = version_label(language, migration.version);
        let kept = saved.as_ref().map_or_else(String::new, |path| {
            let label = language.text("Backup before upgrade:", "바꾸기 전 백업:");
            format!(" {label} {}", path.display())
        });
        format!("{detail} ({stage} {}) {reason}{kept}", migration.name)
    };
    if let Up::Baseline(run) = first.up {
        run(db).map_err(|reason| explain(first, reason))?;
        db.pragma_update(None, "user_version", first.version)
            .map_err(|cause| explain(first, err(cause)))?;
        pending = &pending[1..];
    }
    if let Some(index) = pending
        .iter()
        .position(|migration| matches!(migration.up, Up::MediaSplit))
    {
        let (earlier, rest) = pending.split_at(index);
        let (split, later) = rest.split_first().expect("media migration");
        apply_batch(db, earlier, root).map_err(|(migration, reason)| explain(migration, reason))?;
        starts(progress::Stage::Attachments);
        media_split::prepare(db, root, saved.as_deref())
            .map_err(|reason| explain(split, reason))?;
        apply_batch(db, std::slice::from_ref(split), root)
            .map_err(|(migration, reason)| explain(migration, reason))?;
        media_split::stop("removed");
        media_split::retry_vacuum(db);
        pending = later;
    }
    apply_batch(db, pending, root).map_err(|(migration, reason)| explain(migration, reason))?;
    backup::finished(root, saved.as_deref())
}

#[cfg(test)]
mod tests;
