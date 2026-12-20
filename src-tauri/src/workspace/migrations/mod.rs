mod backup;
mod barrier;
mod consolidate;
mod language;
pub(crate) mod media_split;
mod open;
mod rebuild;
mod recovery;
mod schedule_zones;
mod stored_keys;
mod strict;

use crate::err;
use language::Language;
use rusqlite::{Connection, Transaction, TransactionBehavior};
use std::path::Path;

pub use backup::write as write_backup;
pub(crate) use barrier::{exclusive_file, live_workers, share_file, until};
pub(crate) use open::{database, reader, reopen, Reader};
pub use open::{forbid_upgrades, is_behind, restore};
pub use rebuild::rebuild;
pub use recovery::{explain, show as show_start_failure, StartFailure, Unavailable};
pub use schedule_zones::show as show_schedule_zone_upgrade;

pub type Result<T> = std::result::Result<T, String>;

pub enum Up {
    Baseline(fn(&mut Connection) -> Result<()>),
    Sql(&'static str),
    Run(fn(&Transaction) -> Result<()>),
    RunProfile(fn(&Transaction, &Path) -> Result<()>),
    MediaSplit,
}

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
        name: "drop_dead_tables",
        destructive: true,
        rebuilds: false,
        up: Up::Sql(
            "DROP TABLE IF EXISTS inquiry_candidates;
             DROP TABLE IF EXISTS inquiry_runs;
             DROP TABLE IF EXISTS inquiry_rules;
             DROP TABLE IF EXISTS skill_drafts;
             DROP TABLE IF EXISTS skill_last;
             DROP TABLE IF EXISTS skill_routes;
             DROP TABLE IF EXISTS migration_last_report;
             DROP TABLE IF EXISTS thread_context;
             DROP TABLE IF EXISTS journal_captures;
             DROP TABLE IF EXISTS journal_destinations;
             DROP TABLE IF EXISTS browser_publications;
             DELETE FROM migration_ids WHERE kind NOT IN ('message', 'project');",
        ),
    },
    Migration {
        version: 3,
        name: "indexes",
        destructive: false,
        rebuilds: false,
        up: Up::Sql(
            "CREATE INDEX run_jobs_thread ON run_jobs(thread);
             CREATE INDEX notices_todo ON notices(todo) WHERE todo IS NOT NULL;
             CREATE INDEX wait_roots_root ON wait_roots(root);
             CREATE INDEX restart_resume_links_root_thread ON restart_resume_links(root, thread);
             CREATE INDEX memories_source_ref ON memories(source_ref);",
        ),
    },
    Migration {
        version: 4,
        name: "move_state_triggers",
        destructive: false,
        rebuilds: false,
        up: Up::Sql(
            "DROP TRIGGER IF EXISTS creative_receipt;
             DROP TRIGGER IF EXISTS bot_report_fallback;
             DROP TRIGGER IF EXISTS background_receipt;
             DROP TRIGGER IF EXISTS bot_waiting_receipt;
             DROP TRIGGER IF EXISTS bot_resolved_receipt;
             DROP TRIGGER IF EXISTS task_ended;
             DROP TRIGGER IF EXISTS task_put_away;
             DROP TRIGGER IF EXISTS task_restarted;",
        ),
    },
    Migration {
        version: 5,
        name: "thread_handoff",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "thread_handoff", "thread", "threads", "id", "handoff")),
    },
    Migration {
        version: 6,
        name: "thread_compacted",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "thread_compacted", "thread", "threads", "id", "compacted")),
    },
    Migration {
        version: 7,
        name: "inbox_archived",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_archived", "notice", "notices", "id", "archived")),
    },
    Migration {
        version: 8,
        name: "inbox_paused",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_paused", "source", "inbox_sources", "id", "paused")),
    },
    Migration {
        version: 9,
        name: "inbox_partial",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_partial", "source", "inbox_sources", "id", "partial")),
    },
    Migration {
        version: 10,
        name: "inbox_watch_sync",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_watch_sync", "bot", "bot_renderer_settings", "bot", "watch_synced")),
    },
    Migration {
        version: 11,
        name: "disabled_workers",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "disabled_workers", "id", "worker_hosts", "id", "disabled")),
    },
    Migration {
        version: 12,
        name: "inbox_alert_messages",
        destructive: true,
        rebuilds: false,
        up: Up::Run(|tx| consolidate::flag(tx, "inbox_alert_messages", "message", "messages", "id", "inbox_alert")),
    },
    Migration {
        version: 13,
        name: "message_timestamps",
        destructive: true,
        rebuilds: true,
        up: Up::Run(consolidate::message_timestamps),
    },
    Migration {
        version: 14,
        name: "peer_reviewers",
        destructive: true,
        rebuilds: false,
        up: Up::Run(consolidate::peer_reviewers),
    },
    Migration {
        version: 15,
        name: "rename_inferred_feedback",
        destructive: false,
        rebuilds: false,
        up: Up::Sql("ALTER TABLE message_feedback RENAME TO inferred_feedback"),
    },
    Migration {
        version: 16,
        name: "usage_event_keys",
        destructive: true,
        rebuilds: true,
        up: Up::Run(consolidate::usage_event_keys),
    },
    Migration {
        version: 17,
        name: "run_job_projections",
        destructive: false,
        rebuilds: false,
        up: Up::Sql(
            "ALTER TABLE run_jobs ADD COLUMN state TEXT GENERATED ALWAYS AS(json_extract(record,'$.state')) VIRTUAL;
             ALTER TABLE run_jobs ADD COLUMN next_at INTEGER GENERATED ALWAYS AS(json_extract(record,'$.nextAt')) VIRTUAL;
             ALTER TABLE run_jobs ADD COLUMN lease_until INTEGER GENERATED ALWAYS AS(json_extract(record,'$.leaseUntil')) VIRTUAL;
             DROP INDEX run_jobs_state;
             CREATE INDEX run_jobs_state ON run_jobs(state,started);
             CREATE INDEX run_jobs_wait_next ON run_jobs(next_at) WHERE subject IS NOT NULL;
             CREATE INDEX run_jobs_running_lease ON run_jobs(lease_until) WHERE state='running';
             DROP TRIGGER run_first_state;
             CREATE TRIGGER run_first_state AFTER INSERT ON run_jobs BEGIN
                 INSERT INTO run_origins(job,state,at) VALUES(new.id,new.state,new.next_at);
             END;"
        ),
    },
    Migration {
        version: 18,
        name: "restart_resume_timestamps",
        destructive: true,
        rebuilds: true,
        up: Up::Run(consolidate::restart_resume_timestamps),
    },
    Migration {
        version: 19,
        name: "strict_deployment",
        destructive: true,
        rebuilds: true,
        up: Up::Run(strict::deployment),
    },
    Migration {
        version: 20,
        name: "strict_conversation",
        destructive: true,
        rebuilds: true,
        up: Up::Run(strict::conversation),
    },
    Migration {
        version: 21,
        name: "strict_inbox",
        destructive: true,
        rebuilds: true,
        up: Up::Run(strict::inbox),
    },
    Migration {
        version: 22,
        name: "strict_jobs",
        destructive: true,
        rebuilds: true,
        up: Up::Run(strict::jobs),
    },
    Migration {
        version: 23,
        name: "strict_usage",
        destructive: true,
        rebuilds: true,
        up: Up::Run(strict::usage),
    },
    Migration {
        version: 24,
        name: "strict_bot",
        destructive: true,
        rebuilds: true,
        up: Up::Run(strict::bot),
    },
    Migration {
        version: 25,
        name: "strict_workspace",
        destructive: true,
        rebuilds: true,
        up: Up::Run(strict::workspace),
    },
    Migration {
        version: 26,
        name: "rename_workspace_storage",
        destructive: true,
        rebuilds: false,
        up: Up::Sql(include_str!("rename_columns.sql")),
    },
    Migration {
        version: 27,
        name: "normalize_stored_workspace_keys",
        destructive: true,
        rebuilds: false,
        up: Up::Run(stored_keys::migrate),
    },
    Migration {
        version: 28,
        name: "schedule_zones",
        destructive: true,
        rebuilds: false,
        up: Up::RunProfile(schedule_zones::migrate),
    },
    Migration {
        version: 29,
        name: "split_attachments",
        destructive: true,
        rebuilds: true,
        up: Up::MediaSplit,
    },
];

pub const LATEST: i64 = MIGRATIONS[MIGRATIONS.len() - 1].version;

pub fn version(db: &Connection) -> Result<i64> {
    t2e_worker::storage::version(db)
}

fn newer(language: Language, found: i64) -> String {
    match language {
        Language::English => format!(
            "This workspace was written by a newer version of the app. Please update the app. (Workspace version {found}, this app supports version {LATEST}.)"
        ),
        Language::Korean => format!(
            "더 새 버전의 앱이 쓴 저장소라 열 수 없어요. 앱을 업데이트해 주세요. (저장소 {found}번, 이 앱 {LATEST}번)"
        ),
    }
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

    // Commit the empty attachment store first so a restart can attach it once the workspace is current.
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
        let result = match migration.up {
            Up::Baseline(_) => {
                Err("The legacy baseline must run before the migration batch.".into())
            }
            Up::Sql(sql) => tx.execute_batch(sql).map_err(err),
            Up::Run(run) => run(&tx),
            Up::RunProfile(run) => run(&tx, root),
            Up::MediaSplit => media_split::strip(&tx),
        };
        result.map_err(|reason| (migration, reason))?;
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
    let saved = backup::before(db, root, first.version, first_destructive)?;
    enable_wal(db)?;
    let explain = |migration: &Migration, reason: String| {
        let language = Language::read(root);
        let detail = language.text(
            "The workspace could not be upgraded and was not opened.",
            "저장소를 새 형식으로 바꾸지 못해 열지 않았어요.",
        );
        let stage = match language {
            Language::English => format!("Version {}", migration.version),
            Language::Korean => format!("{}번", migration.version),
        };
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
