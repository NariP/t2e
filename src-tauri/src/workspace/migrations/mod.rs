mod backup;
mod barrier;
mod open;
mod rebuild;
mod recovery;

use crate::err;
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

pub const MIGRATIONS: &[Migration] = &[Migration {
    version: 1,
    name: "legacy_baseline",
    destructive: false,
    rebuilds: false,
    up: Up::Baseline(super::legacy_baseline::run),
}];

pub const LATEST: i64 = MIGRATIONS[MIGRATIONS.len() - 1].version;

pub fn version(db: &Connection) -> Result<i64> {
    db.query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(err)
}

fn newer(found: i64) -> String {
    format!(
        "더 새 버전의 앱이 쓴 저장소라 열 수 없어요. 앱을 업데이트해 주세요. (저장소 {found}번, 이 앱 {LATEST}번)"
    )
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
    let rewrites = pending.iter().any(|m| m.destructive || m.rebuilds);
    let saved = backup::before(db, root, first.version, rewrites)?;
    enable_wal(db)?;
    for migration in pending {
        step(db, migration).map_err(|reason| {
            let kept = saved.as_ref().map_or_else(String::new, |path| {
                format!(" 바꾸기 전 백업: {}", path.display())
            });
            format!(
                "저장소를 새 형식으로 바꾸지 못해 열지 않았어요. ({}번 {}) {reason}{kept}",
                migration.version, migration.name
            )
        })?;
    }
    backup::finished(root, saved.as_deref())
}

#[cfg(test)]
mod tests;
