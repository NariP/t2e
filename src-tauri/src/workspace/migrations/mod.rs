mod backup;
mod barrier;
mod language;
mod open;
mod rebuild;
mod recovery;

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

pub type Result<T> = std::result::Result<T, String>;

pub enum Up {
    Baseline(fn(&mut Connection) -> Result<()>),
    Sql(&'static str),
    Run(fn(&Transaction) -> Result<()>),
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
];

pub const LATEST: i64 = MIGRATIONS[MIGRATIONS.len() - 1].version;

pub fn version(db: &Connection) -> Result<i64> {
    db.query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(err)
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

fn enable_wal(db: &Connection) -> Result<()> {
    let mode: String = db
        .query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))
        .map_err(err)?;
    if mode != "wal" {
        return Err("Workspace requires WAL support.".into());
    }
    Ok(())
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

fn step(db: &mut Connection, migration: &Migration) -> Result<()> {
    if let Up::Baseline(run) = migration.up {
        run(db)?;
    }
    let db = &*db;
    let _foreign_keys = migration
        .rebuilds
        .then(|| ForeignKeysOff::new(db))
        .transpose()?;
    let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    if version(&tx)? >= migration.version {
        return Ok(());
    }
    match migration.up {
        Up::Baseline(_) => {}
        Up::Sql(sql) => tx.execute_batch(sql).map_err(err)?,
        Up::Run(run) => run(&tx)?,
    }
    if migration.rebuilds {
        let broken = broken_references(&tx)?;
        if broken > 0 {
            return Err(format!("{broken} row(s) point to a missing parent."));
        }
    }
    tx.pragma_update(None, "user_version", migration.version)
        .map_err(err)?;
    tx.commit().map_err(err)
}

pub fn apply(db: &mut Connection, root: &Path, list: &[Migration]) -> Result<()> {
    let from = version(db)?;
    let pending: Vec<&Migration> = list.iter().filter(|m| m.version > from).collect();
    let Some(first) = pending.first() else {
        return Ok(());
    };
    let first_destructive = pending
        .iter()
        .find(|m| m.destructive || m.rebuilds)
        .map(|m| m.version);
    let saved = backup::before(db, root, first.version, first_destructive)?;
    enable_wal(db)?;
    for migration in pending {
        step(db, migration).map_err(|reason| {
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
        })?;
    }
    backup::finished(root, saved.as_deref())
}

#[cfg(test)]
mod tests;
