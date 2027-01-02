use crate::{clock, err, profile::ProfileRoot, workspace::model};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::Path;

const SECTION: &str = "workspace-integrity";
pub(super) const IDLE_SECONDS: i64 = 300;

#[derive(Deserialize, Serialize)]
struct LastCheck {
    day: String,
    healthy: bool,
}

fn saved(root: &Path) -> Result<Option<LastCheck>, String> {
    ProfileRoot(root.to_owned())
        .read(SECTION)
        .map_err(err)?
        .map(|record| serde_json::from_value(record).map_err(err))
        .transpose()
}

pub(crate) fn allow_backup(db: &Connection) -> Result<(), String> {
    let Some(path) = db.path().map(Path::new) else {
        return Ok(());
    };
    if path
        .file_name()
        .is_none_or(|name| name != "workspace.sqlite3")
    {
        return Ok(());
    }
    let root = path.parent().ok_or("Missing workspace folder.")?;
    let has_failed_check =
        saved(root).map_or(true, |check| check.is_some_and(|check| !check.healthy));
    if has_failed_check {
        if !quick_check(db).is_ok_and(|rows| healthy(&rows)) {
            return Err(
                "Workspace integrity could not be confirmed. The existing backups were kept."
                    .into(),
            );
        }
        let date = check_date(root, clock::now())?;
        if let Err(error) = record(root, date, true) {
            eprintln!("Could not write the successful workspace integrity check: {error}");
        }
    }
    Ok(())
}

pub(crate) fn clear_after_restore(root: &Path) -> Result<(), String> {
    match std::fs::remove_file(root.join("settings").join(format!("{SECTION}.json"))) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(err(error)),
        _ => Ok(()),
    }
}

fn check_date(root: &Path, now: i64) -> Result<String, String> {
    Ok(clock::day_of(now, clock::user_zone(root))
        .ok_or("Invalid clock.")?
        .to_string())
}

fn record(root: &Path, day: String, healthy: bool) -> Result<(), String> {
    let state = serde_json::to_value(LastCheck { day, healthy }).map_err(err)?;
    ProfileRoot(root.to_owned())
        .write(SECTION, &state)
        .map_err(err)
}

fn healthy(rows: &[String]) -> bool {
    rows == ["ok"]
}

fn quick_check(db: &Connection) -> Result<Vec<String>, String> {
    let mut query = db.prepare("PRAGMA quick_check").map_err(err)?;
    let rows = query.query_map([], |row| row.get(0)).map_err(err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
}

fn check_idle(db: &Connection, now: i64) -> Result<bool, String> {
    db.query_row(
        "SELECT NOT (
           EXISTS(SELECT 1 FROM proposal_activity WHERE at>?1)
           OR EXISTS(SELECT 1 FROM run_jobs WHERE state='running')
           OR EXISTS(SELECT 1 FROM background_commands WHERE state IN ('starting','running'))
           OR EXISTS(SELECT 1 FROM workflow_runs WHERE state='running')
        )",
        [now.saturating_sub(IDLE_SECONDS)],
        |row| row.get(0),
    )
    .map_err(err)
}

type Check = fn(&Connection) -> Result<Vec<String>, String>;

pub(super) fn inspect(root: &Path, now: i64) -> Result<Option<bool>, String> {
    inspect_with(root, now, quick_check)
}

fn inspect_with(root: &Path, now: i64, verify: Check) -> Result<Option<bool>, String> {
    let date = check_date(root, now)?;
    let due = || {
        saved(root).map_or(true, |status| {
            status.as_ref().is_none_or(|prior| prior.day < date)
        })
    };
    if !due() || !root.join("workspace.sqlite3").is_file() {
        return Ok(None);
    }
    let Ok(_idle) = super::maintenance::exclusive(root) else {
        return Ok(None);
    };
    if !due() {
        return Ok(None);
    }
    let passed =
        match model::database(root).and_then(|db| check_idle(&db, now).map(|idle| (db, idle))) {
            Ok((db, true)) => verify(&db).is_ok_and(|rows| healthy(&rows)),
            Ok((_, false)) => return Ok(None),
            Err(error) => {
                eprintln!("Workspace integrity check could not read its workspace: {error}");
                false
            }
        };
    record(root, date, passed)?;
    Ok(Some(passed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn s6_integrity_check_runs_idle_once_and_protects_previous_backup() {
        let root = tempfile::tempdir().unwrap();
        let db = model::database(root.path()).unwrap();
        let now = crate::test_support::NOW;
        let file = root.path().join("backup.sqlite3");
        let work = super::super::maintenance::execution(root.path(), "synthetic").unwrap();
        fn bad(_: &Connection) -> Result<Vec<String>, String> {
            Ok(vec!["ok".into(), "also bad".into()])
        }
        assert_eq!(inspect_with(root.path(), now, bad).unwrap(), None);
        drop(work);
        assert_eq!(inspect_with(root.path(), now, bad).unwrap(), Some(false));
        db.execute_batch(
            "CREATE TABLE fixture(amount INTEGER CHECK(amount>0)) STRICT;
            PRAGMA ignore_check_constraints=ON;
            INSERT INTO fixture(amount) VALUES(0);
            PRAGMA ignore_check_constraints=OFF;",
        )
        .unwrap();
        assert!(crate::workspace::migrations::write_backup(&db, &file).is_err());
        assert!(!file.exists());
        assert_eq!(inspect(root.path(), now + 60).unwrap(), None);
        db.execute_batch("DROP TABLE fixture").unwrap();
        assert_eq!(inspect(root.path(), now + 86_400).unwrap(), Some(true));
        crate::workspace::migrations::write_backup(&db, &file).unwrap();
        assert!(file.is_file());
    }

    #[test]
    fn s6_quick_check_requires_a_single_ok_row() {
        assert!(!healthy(&[]));
        assert!(!healthy(&["broken".into()]));
        assert!(!healthy(&["ok".into(), "broken".into()]));
        assert!(healthy(&["ok".into()]));
    }
}
