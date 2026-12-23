use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior};
use std::{path::Path, time::Duration};

type Result<T> = std::result::Result<T, String>;

pub const READ_ONLY: OpenFlags = OpenFlags::SQLITE_OPEN_READ_ONLY;

pub fn harden(db: &Connection) -> Result<()> {
    db.busy_timeout(Duration::from_secs(4))
        .map_err(super::error)?;
    db.execute_batch("PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;")
        .map_err(super::error)?;
    #[cfg(target_os = "macos")]
    db.pragma_update(None, "checkpoint_fullfsync", true)
        .map_err(super::error)?;
    Ok(())
}

pub fn version(db: &Connection) -> Result<i64> {
    db.pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(super::error)
}

fn v1_version(db: &Connection) -> Result<i64> {
    let version = version(db)?;
    if !(0..=1).contains(&version) {
        return Err(format!(
            "This SQLite file has version {version}. This version of t2e supports up to version 1."
        ));
    }
    Ok(version)
}

pub fn configure_reader(db: &Connection) -> Result<()> {
    v1_version(db)?;
    harden(db)?;
    db.pragma_update(None, "foreign_keys", true)
        .map_err(super::error)
}

pub fn upgrade_to_v1(
    db: &Connection,
    install: impl FnOnce(&Transaction<'_>) -> Result<()>,
) -> Result<()> {
    let from = v1_version(db)?;
    harden(db)?;
    if from == 0 {
        let tx =
            Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(super::error)?;
        if v1_version(&tx)? == 0 {
            install(&tx)?;
            let mut violations = tx
                .prepare("PRAGMA foreign_key_check")
                .map_err(super::error)?;
            if violations.exists([]).map_err(super::error)? {
                return Err("The SQLite file contains a reference to a missing row. Its original records were kept.".into());
            }
            drop(violations);
            tx.pragma_update(None, "user_version", 1)
                .map_err(super::error)?;
        }
        tx.commit().map_err(super::error)?;
    }
    db.pragma_update(None, "foreign_keys", true)
        .map_err(super::error)
}

/// Turns off SQLite's memory counters before its first use in this process.
///
/// With the counters on, every allocation SQLite makes takes one process-wide lock. Threads
/// that each open a workspace then wait on each other. Nothing reads the counters.
pub fn prepare() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        // Refused once SQLite is in use, which leaves the counters on and changes nothing else.
        let off: std::ffi::c_int = 0;
        unsafe { rusqlite::ffi::sqlite3_config(rusqlite::ffi::SQLITE_CONFIG_MEMSTATUS, off) };
    });
}

pub(super) fn connect(path: &Path, read_only: bool) -> Result<Connection> {
    prepare();
    let flags = if read_only {
        READ_ONLY
    } else {
        OpenFlags::default()
    };
    Connection::open_with_flags(path, flags).map_err(super::error)
}

pub(super) fn enable_wal(db: &Connection) -> Result<()> {
    let mode: String = db
        .pragma_query_value(None, "journal_mode", |row| row.get(0))
        .map_err(super::error)?;
    if mode != "wal" {
        let actual: String = db
            .query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))
            .map_err(super::error)?;
        if actual != "wal" {
            return Err("The worker SQLite journal could not switch to WAL.".into());
        }
    }
    Ok(())
}
