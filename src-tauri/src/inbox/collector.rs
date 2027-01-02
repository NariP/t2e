use super::{database, model::Result};
use crate::{profile::ProfileRoot, workspace::migrations::upgrade_is_waiting};
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
};
use tauri::State;
use uuid::Uuid;
mod agent;
pub(crate) mod stop;
const FLAG: &str = "--collect-notifications";
const INTERVAL: i64 = 180;
pub(super) fn checked(db: &Connection, source: &str, now: i64) -> Result<()> {
    db.execute(
        "INSERT INTO inbox_poll(inbox_source_id,attempted,next_attempt,failures) VALUES(?1,?2,?2+?3,0) ON CONFLICT(inbox_source_id) DO UPDATE SET attempted=excluded.attempted",
        params![source, now, INTERVAL],
    )
    .map_err(error)?;
    Ok(())
}

use crate::err as error;
pub(super) struct CollectionLock(File);
impl Drop for CollectionLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}
fn lock(root: &Path, name: &str) -> Result<CollectionLock> {
    let dir = root.join("inbox-locks");
    fs::create_dir_all(&dir).map_err(error)?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join(name))
        .map_err(error)?;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(CollectionLock(file)),
            Err(std::fs::TryLockError::WouldBlock) => {
                return Err("Another collection or configuration change is running".into())
            }
            Err(std::fs::TryLockError::Error(e)) if e.kind() == std::io::ErrorKind::Interrupted => {
                continue
            }
            Err(std::fs::TryLockError::Error(e)) => return Err(error(e)),
        }
    }
}
pub(super) fn source_lock(root: &Path, id: &str) -> Result<CollectionLock> {
    let id = Uuid::parse_str(id).map_err(|_| "Invalid notification source ID")?;
    lock(root, &format!("{id}.lock"))
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectorStatus {
    pub enabled: bool,
    pub last_attempt: Option<i64>,
    pub failed: i64,
}

pub fn status(db: &Connection, org: &str) -> Result<CollectorStatus> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM inbox_background WHERE org=?1),max(p.attempted),coalesce(sum(p.failures>0),0) FROM inbox_sources s LEFT JOIN inbox_poll p ON p.inbox_source_id=s.id WHERE s.org=?1",
        [org],
        |row| Ok(CollectorStatus {
            enabled: row.get(0)?,
            last_attempt: row.get(1)?,
            failed: row.get(2)?,
        }),
    )
    .map_err(error)
}
pub fn set_enabled(
    root: &ProfileRoot,
    org: &str,
    enabled: bool,
    configure: impl FnOnce(bool) -> Result<()>,
) -> Result<CollectorStatus> {
    let _lock = lock(&root.0, "configuration.lock")?;
    let db = database(&root.0)?;
    if enabled {
        let exists = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM inbox_sources WHERE org=? AND paused=0)",
                [org],
                |r| r.get::<_, bool>(0),
            )
            .map_err(error)?;
        if !exists {
            return Err("Register or resume a source in this organization first".into());
        }
        configure(true)?;
        db.execute(
            "INSERT OR IGNORE INTO inbox_background(org) VALUES(?)",
            [org],
        )
        .map_err(error)?;
    } else {
        db.execute("DELETE FROM inbox_background WHERE org=?", [org])
            .map_err(error)?;
        let another = db
            .query_row("SELECT EXISTS(SELECT 1 FROM inbox_background)", [], |r| {
                r.get::<_, bool>(0)
            })
            .map_err(error)?;
        if !another {
            configure(false)?;
        }
    }
    status(&db, org)
}
fn claim_due(db: &Connection, ids: &str, now: i64) -> Result<Vec<String>> {
    let mut stmt = db.prepare(
        "INSERT INTO inbox_poll(inbox_source_id,attempted,next_attempt,failures)
         SELECT s.id,?2,?3,0 FROM inbox_sources s JOIN inbox_background b ON b.org=s.org
         WHERE s.id IN (SELECT value FROM json_each(?1))
           AND s.paused=0
         ON CONFLICT(inbox_source_id) DO UPDATE SET attempted=excluded.attempted,next_attempt=excluded.next_attempt
         WHERE inbox_poll.next_attempt<=?2 RETURNING inbox_source_id",
    ).map_err(error)?;
    let rows = stmt
        .query_map(params![ids, now, now + INTERVAL], |r| r.get(0))
        .map_err(error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)
}

pub fn tick(
    root: &ProfileRoot,
    now: i64,
    mut sync: impl FnMut(&ProfileRoot, &str, &str) -> Result<usize>,
) -> Result<Value> {
    let _lock = lock(&root.0, "collector.lock")?;
    let db = database(&root.0)?;
    let candidates = {
        let mut stmt = db
            .prepare(&format!(
                "{}
            SELECT json_group_array(s.id)
            FROM inputs s JOIN inbox_background b ON b.org=s.org
            LEFT JOIN inbox_poll p ON p.inbox_source_id=s.id
            WHERE p.next_attempt IS NULL OR p.next_attempt<=?1
            GROUP BY coalesce(s.shared_key,s.id)
            ORDER BY min(coalesce(p.attempted,0)),min(s.registered)",
                super::model::INPUTS
            ))
            .map_err(error)?;
        let rows = stmt
            .query_map([now], |r| r.get::<_, String>(0))
            .map_err(error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?
    };
    let mut attempted = 0;
    let mut failed = 0;
    for ids in candidates {
        if upgrade_is_waiting(&root.0) {
            break;
        }
        let acquired = claim_due(&db, &ids, now)?;
        if acquired.is_empty() {
            continue;
        }
        let ids = json!(acquired).to_string();
        let (org, id): (String, String) = db
            .query_row(
                "SELECT org,id FROM inbox_sources WHERE id IN (SELECT value FROM json_each(?))
             ORDER BY rowid LIMIT 1",
                [&ids],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(error)?;
        attempted += 1;
        if sync(root, &org, &id).is_err() {
            failed += 1;
            db.execute("UPDATE inbox_poll SET next_attempt=?2+?3*min(10,1<<min(failures,4)),failures=min(10,failures+1)
                WHERE inbox_source_id IN (SELECT value FROM json_each(?1))",params![ids,now,INTERVAL]).map_err(error)?;
        } else {
            db.execute("UPDATE inbox_poll SET failures=0 WHERE inbox_source_id IN (SELECT value FROM json_each(?1))", [&ids])
                .map_err(error)?;
        }
    }
    Ok(json!({"attempted":attempted,"failed":failed}))
}
fn isolated() -> bool {
    crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some()
}
#[tauri::command(async)]
pub fn collector_status(root: State<ProfileRoot>, organization: String) -> Result<CollectorStatus> {
    status(&database(&root.0)?, &organization)
}
#[tauri::command(async)]
pub fn collector_set(
    root: State<ProfileRoot>,
    organization: String,
    enabled: bool,
) -> Result<CollectorStatus> {
    ensure_scheduling()?;
    set_enabled(&root, &organization, enabled, configure)
}

pub(crate) fn ensure_scheduling() -> Result<()> {
    if !cfg!(target_os = "macos") || isolated() {
        return Err("System scheduling is unavailable in this environment".into());
    }
    Ok(())
}

pub(crate) fn configure(on: bool) -> Result<()> {
    ensure_scheduling()?;
    agent::configure(on, &home()?, &std::env::current_exe().map_err(error)?)
}

fn collected_profile(bundle: &str) -> Result<PathBuf> {
    Ok(home()?.join("Library/Application Support").join(bundle))
}

fn home() -> Result<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or_else(|| "Home directory is unavailable".into())
}
pub fn collect_once(
    root: &ProfileRoot,
    now: i64,
    mut send: impl FnMut(&ProfileRoot, Value) -> Result<Value>,
) -> Result<Value> {
    tick(root, now, |profile, org, id| {
        super::collect_source(profile, org, id, |call| send(profile, call))
    })
}
pub fn headless_requested() -> Option<Result<()>> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new(FLAG)) {
        return None;
    }
    Some((|| {
        if args.next().is_some() || isolated() || !cfg!(target_os = "macos") {
            return Err("Background collection is unavailable in this environment".into());
        }
        let path = collected_profile(crate::dev::bundle_identifier())?;
        let workspace = path.join("workspace.sqlite3");
        crate::workspace::migrations::forbid_upgrades();
        if !workspace.is_file() || crate::workspace::migrations::is_behind(&workspace)? {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        let _no_dialogs =
            security_framework::os::macos::keychain::SecKeychain::disable_user_interaction()
                .map_err(error)?;
        let root = ProfileRoot::open(path).map_err(error)?;
        collect_once(
            &root,
            crate::clock::moment().timestamp(),
            crate::artifacts::run_local_action,
        )?;
        super::analysis::drain(&root);
        Ok(())
    })())
}

#[cfg(test)]
#[test]
fn a_finished_collection_releases_its_lock_even_if_a_child_inherited_the_handle() {
    let profile = tempfile::tempdir().unwrap();
    let held = lock(profile.path(), "collector.lock").unwrap();
    let inherited = held.0.try_clone().unwrap();
    assert!(lock(profile.path(), "collector.lock").is_err());
    drop(held);
    let next = lock(profile.path(), "collector.lock").unwrap();
    drop(next);
    drop(inherited);
}

#[cfg(test)]
#[test]
fn collector_status_and_set_keep_the_boolean_counts_and_null_timestamp() {
    let tmp = tempfile::tempdir().unwrap();
    let root = ProfileRoot(tmp.path().to_owned());
    let db = database(tmp.path()).unwrap();
    db.execute(
        "INSERT INTO inbox_sources(id,org,name,config) VALUES('fixture','personal','Fixture','{}')",
        [],
    )
    .unwrap();
    assert_eq!(
        serde_json::to_value(status(&db, "personal").unwrap()).unwrap(),
        serde_json::json!({"enabled":false,"lastAttempt":null,"failed":0})
    );
    assert_eq!(
        serde_json::to_value(
            set_enabled(&root, "personal", true, |enabled| {
                assert!(enabled);
                Ok(())
            })
            .unwrap()
        )
        .unwrap(),
        serde_json::json!({"enabled":true,"lastAttempt":null,"failed":0})
    );
    db.execute("INSERT INTO inbox_poll(inbox_source_id,attempted,next_attempt,failures) VALUES('fixture',7,8,1)", []).unwrap();
    assert_eq!(
        serde_json::to_value(status(&db, "personal").unwrap()).unwrap(),
        serde_json::json!({"enabled":true,"lastAttempt":7,"failed":1})
    );
}
