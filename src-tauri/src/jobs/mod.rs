pub(crate) mod codemode_batch;
mod core;
pub(crate) use core::{desktop_run, interruption};
mod policy;
mod resume;
pub(crate) mod swarm_board;
pub mod worker;
use crate::{profile::ProfileRoot, workspace::model::database};
use core::*;
pub(crate) fn start(db: &rusqlite::Connection) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO run_policy(id,stall) VALUES(1,30)",
        [],
    )
    .map_err(crate::err)?;
    resume::start(db)
}
#[cfg(test)]
pub(crate) fn prepare_overview(db: &rusqlite::Connection) -> Result<()> {
    crate::workspace::legacy_baseline::jobs::runs(db)?;
    if crate::workspace::model::table_exists(db, "followups")? {
        return start(db);
    }
    db.execute(
        "INSERT OR IGNORE INTO run_policy(id,stall) VALUES(1,30)",
        [],
    )
    .map(|_| ())
    .map_err(crate::err)
}
pub use core::{
    awaiting_user, close_left_parked, close_left_running, wake_waiting_runs, with_options,
    with_slot,
};
pub(crate) use core::{
    cancel_waits, close_left_queued, decision_denied, forget_queued, left_queued, WaitFor,
    WaitPolicy,
};
#[cfg(test)]
use policy::{Active, Policy};
#[cfg(test)]
use prepare_overview as init;
pub(crate) use resume::parked;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        mpsc::{self, SyncSender},
        Mutex, OnceLock,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(test)]
mod contention_tests;
#[cfg(test)]
mod task_wait_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
use crate::workspace::model::Turn;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Worker {
        request: worker::Action,
    },
    Status,
    Stall {
        minutes: i64,
    },
    Watch {
        thread: String,
        target: WaitFor,
        minutes: Option<i64>,
    },
    ShortWait {
        run: String,
        seconds: i64,
    },
    Conversations {
        organization: String,
    },
    Cancel {
        id: String,
    },
}
fn choices(db: &rusqlite::Connection, org: &str) -> Result<Value> {
    let mut st=db.prepare("SELECT t.id,t.title,s.name,s.id FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.archived=0 AND s.connected=1 AND s.org=? ORDER BY t.title,t.id LIMIT 250").map_err(|e|e.to_string())?;
    let rows=st.query_map([org],|r|Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"space":r.get::<_,String>(2)?,"spaceId":r.get::<_,String>(3)?}))).map_err(|e|e.to_string())?;
    Ok(Value::Array(
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())?,
    ))
}
pub fn stall_policy(db: &rusqlite::Connection, minutes: Option<i64>) -> Result<i64> {
    if let Some(minutes) = minutes {
        if !(1..=1440).contains(&minutes) {
            return Err("Choose 1 to 1440 minutes".into());
        }
        db.execute("UPDATE run_policy SET stall=? WHERE id=1", [minutes])
            .map_err(|e| e.to_string())?;
        return Ok(minutes);
    }
    current_stall(db)
}
fn current_stall(db: &rusqlite::Connection) -> Result<i64> {
    db.query_row("SELECT stall FROM run_policy WHERE id=1", [], |r| r.get(0))
        .map_err(|e| e.to_string())
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunJob {
    queued_at: Option<i64>,
    id: String,
    thread: String,
    title: String,
    org: String,
    space_id: String,
    kind: String,
    lane: Option<String>,
    runner: Option<String>,
    state: String,
    started: i64,
    stalled: bool,
    result: Value,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunJobs {
    jobs: Vec<RunJob>,
    stall_minutes: i64,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobConversation {
    id: String,
    title: String,
    space: String,
    space_id: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Capabilities {
    journal: bool,
    browser: bool,
    github: bool,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkerLocation {
    id: String,
    name: String,
    capabilities: Capabilities,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoteWorkerLocation {
    id: String,
    name: String,
    // This snapshot belongs to the installed worker version. Older workers can omit keys.
    capabilities: Value,
    connector_id: Option<String>,
    account_id: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum Location {
    Local(WorkerLocation),
    Remote(RemoteWorkerLocation),
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct HostAlias {
    alias: String,
    label: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkerHosts {
    hosts: Vec<HostAlias>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkerConnected {
    id: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkerDisconnected {
    disconnected: bool,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum JobReply {
    Status(RunJobs),
    Conversations(Vec<JobConversation>),
    Locations(Vec<Location>),
    Hosts(WorkerHosts),
    Connected(WorkerConnected),
    Disconnected(WorkerDisconnected),
    // The selected worker owns the shape of its add-on and tool result.
    WorkerResult(Value),
}
fn decode<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(crate::err)
}

#[tauri::command]
pub async fn jobs_control(
    profile: State<'_, ProfileRoot>,
    app: AppHandle,
    action: Action,
) -> Result<JobReply> {
    let root = profile.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = database(&root)?;
        match action {
            Action::Status => return decode(list(&db)?).map(JobReply::Status),
            Action::Worker { request } => {
                let encode: fn(Value) -> Result<JobReply> = match &request {
                    worker::Action::Locations { .. } => |v| decode(v).map(JobReply::Locations),
                    worker::Action::DiscoverHosts { .. } => |v| decode(v).map(JobReply::Hosts),
                    worker::Action::Connect { .. } => |v| decode(v).map(JobReply::Connected),
                    worker::Action::Disconnect { .. } => |v| decode(v).map(JobReply::Disconnected),
                    _ => |v| Ok(JobReply::WorkerResult(v)),
                };
                let value = worker::run(&root, request)?;
                start_wakes(&app, &root);
                return encode(value);
            }
            Action::Stall { minutes } => {
                stall_policy(&db, Some(minutes))?;
            }
            Action::Conversations { organization } => {
                return decode(choices(&db, &organization)?).map(JobReply::Conversations)
            }
            Action::Cancel { id } => cancel(&mut db, &id)?,
            Action::Watch {
                thread,
                target,
                minutes,
            } => {
                register_watch(&mut db, thread, &target, minutes, now())?;
            }
            Action::ShortWait { run, seconds } => {
                short_wait(&mut db, &run, seconds)?;
                std::thread::sleep(Duration::from_secs(seconds as u64));
            }
        }
        start_wakes(&app, &root);
        let value = list(&db)?;
        let _ = app.emit("t2e:jobs", ());
        decode(value).map(JobReply::Status)
    })
    .await
    .map_err(|e| e.to_string())?
}
pub(crate) fn park_conversation_until(
    root: &Path,
    thread: &str,
    target: &WaitFor,
    minutes: Option<i64>,
    until: Option<i64>,
    options: &crate::workspace::Options,
    reason: &str,
) -> Result<()> {
    let mut db = database(root)?;
    park_until(
        &mut db,
        thread,
        target,
        minutes,
        until,
        (options, reason),
        now(),
    )?;
    notify_wakes(root);
    Ok(())
}
pub(crate) use resume::{conversation_result, digest, reserve, wire_packet};
pub(crate) fn clock() -> i64 {
    now()
}
static ROOTS: OnceLock<Mutex<HashMap<PathBuf, SyncSender<()>>>> = OnceLock::new();
pub(crate) fn notify_wakes(root: &Path) {
    if let Some(roots) = ROOTS.get().and_then(|r| r.lock().ok()) {
        if let Some(sender) = roots.get(root) {
            let _ = sender.try_send(());
        }
    }
}
pub fn start_wakes(app: &AppHandle, root: &Path) {
    if crate::dev::isolated() {
        return;
    }
    let registry = ROOTS.get_or_init(Default::default);
    let Ok(mut roots) = registry.lock() else {
        return;
    };
    if let Some(existing) = roots.get(root) {
        let _ = existing.try_send(());
        return;
    }
    if next_due(root).ok().flatten().is_none() {
        return;
    }
    let (send, receive) = mpsc::sync_channel(1);
    roots.insert(root.to_owned(), send);
    drop(roots);
    let root = root.to_owned();
    let app = app.clone();
    let mut last_check = std::time::Instant::now();
    std::thread::spawn(move || loop {
        let wait = match registry.lock() {
            Ok(mut roots) => match next_due(&root) {
                Ok(Some(at)) => Duration::from_secs(at.saturating_sub(now()).max(0) as u64),
                Ok(None) => {
                    roots.remove(&root);
                    return;
                }
                Err(_) => Duration::from_secs(3),
            },
            Err(_) => return,
        };
        if !wait.is_zero()
            && receive.recv_timeout(wait).is_ok()
            && last_check.elapsed() < Duration::from_secs(10)
        {
            continue;
        }
        last_check = std::time::Instant::now();
        let result = database(&root).and_then(|mut db| {
            let recovered = interruption::sweep(&root, &db)?;
            let count = recovered.len();
            for thread in recovered {
                crate::workspace::schedule_drain(&app, thread);
            }
            if let Err(reason) = crate::workspace::scratch::clean(&root, &db, now()) {
                eprintln!("Temporary file cleanup failed: {reason}");
            }
            let archived = crate::workspace::model::delegation::archive_due(&db, now())?;
            let completed = archived + wake(&mut db, now())? + worker::tick_local(&root, now())?;
            crate::organizations::background::refill(&root, &db, &app)?;
            for thread in resume::dispatchable(&mut db, now())? {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = crate::workspace::workspace_drain(
                        app.clone(),
                        app.state::<ProfileRoot>(),
                        thread,
                    )
                    .await;
                });
            }
            Ok(completed + count)
        });
        match result {
            Ok(count) if count > 0 => {
                let _ = app.emit("t2e:jobs", ());
            }
            Ok(_) => (),
            Err(error) => {
                eprintln!("jobs wake error: {error}");
                let _ = receive.recv_timeout(Duration::from_secs(3));
            }
        }
    });
}
