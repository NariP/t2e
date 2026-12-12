use super::{
    auth::{auth_adapter, Subscription},
    RunnerId,
};
use crate::profile::ProfileRoot;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};
use tauri::{Emitter, State};
use uuid::Uuid;

pub const EVENT: &str = "t2e:runner-profiles-changed";
pub const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS runner_profiles(
    id TEXT PRIMARY KEY,
    runner TEXT NOT NULL,
    label TEXT NOT NULL,
    account_hint TEXT NOT NULL DEFAULT '',
    org_id TEXT,
    is_active INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS runner_profiles_active_idx
    ON runner_profiles(runner) WHERE is_active = 1;";

pub const BUSY_ERROR: &str = "현재 실행 중인 작업이 끝난 뒤 프로필을 변경해 주세요.";
const LABEL_LIMIT: usize = 40;

static RUNNING: [AtomicUsize; 3] = [
    AtomicUsize::new(0),
    AtomicUsize::new(0),
    AtomicUsize::new(0),
];

pub struct ActivityGuard(RunnerId);

impl Drop for ActivityGuard {
    fn drop(&mut self) {
        RUNNING[self.0.index()].fetch_sub(1, Ordering::AcqRel);
    }
}

pub fn begin_run(runner: RunnerId) -> ActivityGuard {
    RUNNING[runner.index()].fetch_add(1, Ordering::AcqRel);
    ActivityGuard(runner)
}

pub fn is_busy(runner: RunnerId) -> bool {
    RUNNING[runner.index()].load(Ordering::Acquire) > 0
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RunnerProfile {
    pub id: String,
    pub runner: RunnerId,
    pub label: String,
    pub account_hint: String,
    pub org_id: Option<String>,
    pub is_active: bool,
    #[serde(skip)]
    pub dir: PathBuf,
}

fn err(e: impl ToString) -> String {
    e.to_string()
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn clean_label(raw: &str) -> Result<String, String> {
    let label: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(LABEL_LIMIT)
        .collect();
    if label.is_empty() {
        return Err("프로필 이름을 입력해 주세요.".into());
    }
    Ok(label)
}

fn clean_org(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 64
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
        .map(str::to_owned)
}

pub fn default_id(runner: RunnerId) -> String {
    format!("prof_{}_default", runner.name())
}

pub fn profile_dir(root: &Path, runner: RunnerId, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("올바르지 않은 프로필 ID예요.".into());
    }
    Ok(root.join("runner-profiles").join(runner.name()).join(id))
}

fn ensure_dir(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(err)?;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    Ok(())
}

pub fn personal_home() -> Option<PathBuf> {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        None
    } else {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

pub fn ensure_schema(db: &Connection) -> Result<(), String> {
    db.execute_batch(SCHEMA).map_err(err)?;
    let now = chrono::Utc::now().timestamp();
    for runner in RunnerId::ALL {
        let count: i64 = db
            .query_row(
                "SELECT count(*) FROM runner_profiles WHERE runner=?",
                [runner.name()],
                |r| r.get(0),
            )
            .map_err(err)?;
        if count == 0 {
            db.execute(
                "INSERT INTO runner_profiles(id,runner,label,account_hint,org_id,is_active,created_at,updated_at) VALUES(?,?,?,?,NULL,1,?,?)",
                params![default_id(runner), runner.name(), "기본", "", now, now],
            )
            .map_err(err)?;
        } else {
            let active_count: i64 = db
                .query_row(
                    "SELECT count(*) FROM runner_profiles WHERE runner=? AND is_active=1",
                    [runner.name()],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if active_count == 0 {
                db.execute(
                    "UPDATE runner_profiles SET is_active=1 WHERE id=(SELECT id FROM runner_profiles WHERE runner=? ORDER BY created_at ASC, rowid ASC LIMIT 1)",
                    [runner.name()],
                )
                .map_err(err)?;
            }
        }
    }
    Ok(())
}

fn open(root: &Path) -> Result<Connection, String> {
    let db = crate::workspace::model::database(root)?;
    ensure_schema(&db)?;
    Ok(db)
}

fn map_row(root: &Path, row: &rusqlite::Row<'_>) -> rusqlite::Result<RunnerProfile> {
    let id: String = row.get(0)?;
    let runner_raw: String = row.get(1)?;
    let runner = runner_raw.parse::<RunnerId>().unwrap_or(RunnerId::Claude);
    let label: String = row.get(2)?;
    let account_hint: String = row.get(3)?;
    let org_id: Option<String> = row.get(4)?;
    let is_active: i64 = row.get(5)?;
    let dir = profile_dir(root, runner, &id).unwrap_or_default();
    Ok(RunnerProfile {
        id,
        runner,
        label,
        account_hint,
        org_id,
        is_active: is_active == 1,
        dir,
    })
}

pub fn active_profile(root: &Path, runner: RunnerId) -> Result<RunnerProfile, String> {
    let db = open(root)?;
    let profile = db
        .query_row(
            "SELECT id,runner,label,account_hint,org_id,is_active FROM runner_profiles WHERE runner=? AND is_active=1 LIMIT 1",
            [runner.name()],
            |r| map_row(root, r),
        )
        .map_err(err)?;
    ensure_dir(&profile.dir)?;
    Ok(profile)
}

pub fn profile_by_id(root: &Path, profile_id: &str) -> Result<RunnerProfile, String> {
    if !valid_id(profile_id) {
        return Err("올바르지 않은 프로필 ID예요.".into());
    }
    let db = open(root)?;
    let profile = db
        .query_row(
            "SELECT id,runner,label,account_hint,org_id,is_active FROM runner_profiles WHERE id=?",
            [profile_id],
            |r| map_row(root, r),
        )
        .optional()
        .map_err(err)?
        .ok_or_else(|| "선택한 AI 프로필을 찾을 수 없어요.".to_owned())?;
    ensure_dir(&profile.dir)?;
    Ok(profile)
}

pub fn resolve_profile(
    root: &Path,
    runner: RunnerId,
    profile_id: Option<&str>,
) -> Result<RunnerProfile, String> {
    match profile_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => {
            let profile = profile_by_id(root, id)?;
            if profile.runner != runner {
                return Err("선택한 프로필이 이 AI 프로바이더와 일치하지 않아요.".into());
            }
            Ok(profile)
        }
        None => active_profile(root, runner),
    }
}

pub fn list_profiles(root: &Path) -> Result<Vec<RunnerProfile>, String> {
    let db = open(root)?;
    let mut stmt = db
        .prepare("SELECT id,runner,label,account_hint,org_id,is_active FROM runner_profiles ORDER BY is_active DESC, created_at ASC, rowid ASC")
        .map_err(err)?;
    let rows = stmt
        .query_map([], |r| map_row(root, r))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    Ok(rows)
}

pub fn create_profile(
    root: &Path,
    runner: RunnerId,
    label: &str,
    org_id: Option<&str>,
    activate: bool,
) -> Result<RunnerProfile, String> {
    if activate && is_busy(runner) {
        return Err(BUSY_ERROR.into());
    }
    let label = clean_label(label)?;
    let org_id = clean_org(org_id);
    let mut db = open(root)?;
    let suffix: String = Uuid::new_v4()
        .simple()
        .to_string()
        .chars()
        .take(8)
        .collect();
    let id = format!("prof_{}_{}", runner.name(), suffix);
    let dir = profile_dir(root, runner, &id)?;
    ensure_dir(&dir)?;
    auth_adapter(runner).prepare_profile_dir(&dir, personal_home().as_deref())?;
    let now = chrono::Utc::now().timestamp();
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    if activate {
        tx.execute(
            "UPDATE runner_profiles SET is_active=0 WHERE runner=?",
            [runner.name()],
        )
        .map_err(err)?;
    }
    tx.execute(
        "INSERT INTO runner_profiles(id,runner,label,account_hint,org_id,is_active,created_at,updated_at) VALUES(?,?,?,'',?,?,?,?)",
        params![id, runner.name(), label, org_id, i64::from(activate), now, now],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    profile_by_id(root, &id)
}

pub fn activate_profile(
    root: &Path,
    runner: RunnerId,
    profile_id: &str,
) -> Result<RunnerProfile, String> {
    if is_busy(runner) {
        return Err(BUSY_ERROR.into());
    }
    let target = resolve_profile(root, runner, Some(profile_id))?;
    let mut db = open(root)?;
    let now = chrono::Utc::now().timestamp();
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute(
        "UPDATE runner_profiles SET is_active=0 WHERE runner=?",
        [runner.name()],
    )
    .map_err(err)?;
    tx.execute(
        "UPDATE runner_profiles SET is_active=1,updated_at=? WHERE id=? AND runner=?",
        params![now, target.id, runner.name()],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    profile_by_id(root, &target.id)
}

pub fn sync_shared_assets(
    root: &Path,
    runner: RunnerId,
    home: Option<&Path>,
) -> Result<(), String> {
    let profiles = list_profiles(root)?;
    let adapter = auth_adapter(runner);
    for profile in profiles.into_iter().filter(|p| p.runner == runner) {
        ensure_dir(&profile.dir)?;
        adapter.prepare_profile_dir(&profile.dir, home)?;
    }
    Ok(())
}

pub fn update_profile(
    root: &Path,
    profile_id: &str,
    label: &str,
    org_id: Option<&str>,
) -> Result<RunnerProfile, String> {
    let existing = profile_by_id(root, profile_id)?;
    let label = clean_label(label)?;
    let org_id = clean_org(org_id);
    let db = open(root)?;
    let now = chrono::Utc::now().timestamp();
    db.execute(
        "UPDATE runner_profiles SET label=?,org_id=?,updated_at=? WHERE id=?",
        params![label, org_id, now, existing.id],
    )
    .map_err(err)?;
    profile_by_id(root, &existing.id)
}

pub fn set_account_hint(root: &Path, profile_id: &str, hint: &str) -> Result<(), String> {
    if !valid_id(profile_id) {
        return Ok(());
    }
    let cleaned: String = hint
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect();
    let db = open(root)?;
    let now = chrono::Utc::now().timestamp();
    db.execute(
        "UPDATE runner_profiles SET account_hint=?,updated_at=? WHERE id=?",
        params![cleaned, now, profile_id],
    )
    .map_err(err)?;
    Ok(())
}

pub fn logout_profile(root: &Path, profile_id: &str) -> Result<(), String> {
    let profile = profile_by_id(root, profile_id)?;
    if profile.is_active && is_busy(profile.runner) {
        return Err(BUSY_ERROR.into());
    }
    let adapter = auth_adapter(profile.runner);
    let executable = personal_home().and_then(|_| adapter.locate().ok());
    adapter.clear_auth_in(
        executable.as_deref(),
        &profile.dir,
        personal_home().as_deref(),
    )?;
    set_account_hint(root, &profile.id, "")?;
    Ok(())
}

pub fn delete_profile(root: &Path, profile_id: &str) -> Result<RunnerProfile, String> {
    let target = profile_by_id(root, profile_id)?;
    if target.is_active && is_busy(target.runner) {
        return Err(BUSY_ERROR.into());
    }
    let expected_parent = root.join("runner-profiles").join(target.runner.name());
    if !target.dir.starts_with(&expected_parent) {
        return Err("프로필 경로를 삭제할 수 없어요.".into());
    }
    let mut db = open(root)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute("DELETE FROM runner_profiles WHERE id=?", [&target.id])
        .map_err(err)?;
    tx.commit().map_err(err)?;
    if target.dir.exists() {
        let _ = fs::remove_dir_all(&target.dir);
    }
    let db = open(root)?;
    ensure_schema(&db)?;
    active_profile(root, target.runner)
}

pub fn status_payload(root: &Path) -> Result<Value, String> {
    let personal = personal_home().is_some();
    let all = list_profiles(root)?;
    let node_found = personal && super::find_program("node", &[]).is_ok();
    let mut providers = serde_json::Map::new();
    for runner in RunnerId::ALL {
        let adapter = auth_adapter(runner);
        let executable = personal.then(|| adapter.locate().ok()).flatten();
        let installed = executable.is_some();
        let rows: Vec<Value> = all
            .iter()
            .filter(|p| p.runner == runner)
            .map(|p| {
                let (connected, hint) = match executable.as_deref() {
                    Some(exe) => {
                        let _ = adapter.prepare_profile_dir(&p.dir, personal_home().as_deref());
                        let check =
                            adapter.check_subscription_in(exe, &p.dir, personal_home().as_deref());
                        let connected = check.subscription == Subscription::Active;
                        let hint = check
                            .account_hint
                            .filter(|s| !s.is_empty())
                            .or_else(|| {
                                connected
                                    .then(|| p.account_hint.clone())
                                    .filter(|s| !s.is_empty())
                            })
                            .unwrap_or_default();
                        if connected && !hint.is_empty() && hint != p.account_hint {
                            let _ = set_account_hint(root, &p.id, &hint);
                        }
                        (connected, hint)
                    }
                    None => (false, p.account_hint.clone()),
                };
                json!({
                    "id": p.id,
                    "runner": p.runner,
                    "label": p.label,
                    "accountHint": hint,
                    "orgId": p.org_id,
                    "isActive": p.is_active,
                    "connected": connected,
                })
            })
            .collect();
        let active_id = rows
            .iter()
            .find(|r| r["isActive"] == true)
            .and_then(|r| r["id"].as_str())
            .map(str::to_owned)
            .unwrap_or_else(|| default_id(runner));
        providers.insert(
            runner.name().to_owned(),
            json!({
                "installed": installed,
                "activeProfileId": active_id,
                "profiles": rows,
            }),
        );
    }
    Ok(json!({
        "nodeFound": node_found,
        "providers": Value::Object(providers),
    }))
}

fn notify<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let _ = app.emit(EVENT, ());
}

#[tauri::command]
pub async fn runner_profiles_status(root: State<'_, ProfileRoot>) -> Result<Value, String> {
    let path = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || status_payload(&path))
        .await
        .map_err(err)?
}

#[tauri::command]
pub async fn runner_profile_create<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    root: State<'_, ProfileRoot>,
    runner: RunnerId,
    label: String,
    org_id: Option<String>,
    activate: Option<bool>,
) -> Result<RunnerProfile, String> {
    let path = root.0.clone();
    let created = tauri::async_runtime::spawn_blocking(move || {
        create_profile(
            &path,
            runner,
            &label,
            org_id.as_deref(),
            activate.unwrap_or(false),
        )
    })
    .await
    .map_err(err)??;
    notify(&app);
    Ok(created)
}

#[tauri::command]
pub async fn runner_profile_activate<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    root: State<'_, ProfileRoot>,
    runner: RunnerId,
    profile_id: String,
) -> Result<RunnerProfile, String> {
    let path = root.0.clone();
    let activated =
        tauri::async_runtime::spawn_blocking(move || activate_profile(&path, runner, &profile_id))
            .await
            .map_err(err)??;
    notify(&app);
    Ok(activated)
}

#[tauri::command]
pub async fn runner_profile_update<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    root: State<'_, ProfileRoot>,
    profile_id: String,
    label: String,
    org_id: Option<String>,
) -> Result<RunnerProfile, String> {
    let path = root.0.clone();
    let updated = tauri::async_runtime::spawn_blocking(move || {
        update_profile(&path, &profile_id, &label, org_id.as_deref())
    })
    .await
    .map_err(err)??;
    notify(&app);
    Ok(updated)
}

#[tauri::command]
pub async fn runner_profile_logout<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    root: State<'_, ProfileRoot>,
    profile_id: String,
) -> Result<(), String> {
    let path = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || logout_profile(&path, &profile_id))
        .await
        .map_err(err)??;
    notify(&app);
    Ok(())
}

#[tauri::command]
pub async fn runner_profile_delete<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    root: State<'_, ProfileRoot>,
    profile_id: String,
) -> Result<RunnerProfile, String> {
    let path = root.0.clone();
    let next_active =
        tauri::async_runtime::spawn_blocking(move || delete_profile(&path, &profile_id))
            .await
            .map_err(err)??;
    notify(&app);
    Ok(next_active)
}

#[cfg(test)]
#[path = "profiles_tests.rs"]
mod tests;
