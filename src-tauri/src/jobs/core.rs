use super::policy::{Active, Policy};
use crate::{
    onboarding::RunnerId,
    workspace::model::{database, Turn},
};
use agent_kit_task_queue::{self as kit, Job, State, Store};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{Condvar, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
pub type Result<T> = std::result::Result<T, String>;
use crate::err;
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
static CHANGED: (Mutex<()>, Condvar) = (Mutex::new(()), Condvar::new());
pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS run_jobs(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,record TEXT NOT NULL,started INTEGER NOT NULL DEFAULT 0,short_count INTEGER NOT NULL DEFAULT 0,short_seconds INTEGER NOT NULL DEFAULT 0,subject TEXT,deadline INTEGER,result TEXT);
        CREATE TABLE IF NOT EXISTS run_origins(job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,state TEXT NOT NULL,at INTEGER NOT NULL);
        CREATE TRIGGER IF NOT EXISTS run_first_state AFTER INSERT ON run_jobs BEGIN
        INSERT INTO run_origins(job,state,at) VALUES(NEW.id,json_extract(NEW.record,'$.state'),json_extract(NEW.record,'$.nextAt'));END;
        CREATE INDEX IF NOT EXISTS run_jobs_state ON run_jobs(json_extract(record,'$.state'),started);
        CREATE INDEX IF NOT EXISTS run_jobs_wait ON run_jobs(subject) WHERE subject IS NOT NULL;
        CREATE TABLE IF NOT EXISTS run_policy(id INTEGER PRIMARY KEY CHECK(id=1),stall INTEGER NOT NULL);
        INSERT OR IGNORE INTO run_policy VALUES(1,30);
        CREATE TABLE IF NOT EXISTS interrupted_notices_ack(job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,acked_at INTEGER NOT NULL);").map_err(err)?;
    super::resume::init(db)
}
struct Selected<'a> {
    db: &'a Connection,
    id: &'a str,
}
impl Store for Selected<'_> {
    fn list(&self) -> Result<Vec<Job>> {
        let value: Option<String> = self
            .db
            .query_row("SELECT record FROM run_jobs WHERE id=?", [self.id], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)?;
        value
            .into_iter()
            .map(|s| serde_json::from_str(&s).map_err(err))
            .collect()
    }
    fn put(&self, j: &Job, expected: Option<u64>) -> Result<()> {
        let raw = serde_json::to_string(j).map_err(err)?;
        let rows = if let Some(rev) = expected {
            self.db.execute(
                "UPDATE run_jobs SET record=? WHERE id=? AND json_extract(record,'$.revision')=?",
                params![raw, j.id, i64::try_from(rev).map_err(err)?],
            )
        } else {
            self.db.execute(
                "INSERT OR IGNORE INTO run_jobs(id,thread,record) VALUES(?,?,?)",
                params![j.id, j.scope, raw],
            )
        }
        .map_err(err)?;
        if rows != 1 {
            return Err("Job revision conflict".into());
        }
        Ok(())
    }
}
fn load(db: &Connection, id: &str) -> Result<Job> {
    Selected { db, id }
        .list()?
        .pop()
        .ok_or("Job is unavailable".into())
}
pub(super) fn enroll(
    db: &mut Connection,
    turn: &Turn,
    runner: RunnerId,
    delegated: bool,
    time: i64,
) -> Result<Job> {
    if turn.request.is_empty() || turn.request.len() > 128 {
        return Err("Invalid request ID".into());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let fingerprint = crate::sha256_hex(
        serde_json::to_vec(&(&turn.id, &turn.text, runner, delegated)).map_err(err)?,
    );
    let kind = if delegated { "delegated" } else { "chat" };
    let job = kit::enqueue(
        &Selected {
            db: &tx,
            id: &turn.request,
        },
        Job {
            id: turn.request.clone(),
            scope: turn.id.clone(),
            kind: kind.into(),
            payload: json!({"runner":runner}),
            fingerprint,
            state: State::Queued,
            dependencies: vec![],
            revision: 0,
            next_at: time,
            lease_until: 0,
            result: None,
            notification_id: format!("run:{}", turn.request),
            notified: false,
        },
    )?;
    tx.commit().map_err(err)?;
    Ok(job)
}
pub(super) fn keep_request(
    db: &Connection,
    turn: &Turn,
    options: &crate::workspace::Options,
) -> Result<()> {
    db.execute(
        "UPDATE run_jobs SET record=json_set(record,'$.payload.text',?,'$.payload.options',json(?)) WHERE id=? AND json_extract(record,'$.state')='queued'",
        params![
            turn.text,
            serde_json::to_string(options).map_err(err)?,
            turn.request
        ],
    )
    .map_err(err)?;
    Ok(())
}
#[path = "interruption.rs"]
pub(crate) mod interruption;
const LEASE: i64 = 1200;
static LIVE: std::sync::LazyLock<Mutex<std::collections::HashSet<String>>> =
    std::sync::LazyLock::new(Mutex::default);
fn live(id: &str) -> bool {
    LIVE.lock().is_ok_and(|ids| ids.contains(id))
}
static WAITING: std::sync::LazyLock<Mutex<std::collections::HashMap<String, usize>>> =
    std::sync::LazyLock::new(Mutex::default);
fn awaiting(id: &str) -> bool {
    WAITING.lock().is_ok_and(|ids| ids.contains_key(id))
}
pub fn wake_waiting_runs() {
    CHANGED.1.notify_all();
}
pub fn awaiting_user(id: &str, waiting: bool) {
    if let Ok(mut ids) = WAITING.lock() {
        let count = ids.entry(id.to_owned()).or_default();
        if waiting {
            *count += 1;
        } else {
            *count = count.saturating_sub(1);
        }
        if *count == 0 {
            ids.remove(id);
        }
    }
    CHANGED.1.notify_all();
}
pub(super) struct Running(String);
impl Running {
    pub(super) fn hold(id: &str) -> Self {
        if let Ok(mut ids) = LIVE.lock() {
            ids.insert(id.to_owned());
        }
        Self(id.to_owned())
    }
}
impl Drop for Running {
    fn drop(&mut self) {
        if let Ok(mut ids) = LIVE.lock() {
            ids.remove(&self.0);
        }
        if let Ok(mut ids) = WAITING.lock() {
            ids.remove(&self.0);
        }
    }
}
fn active(db: &Connection, time: i64) -> Result<Vec<(String, Active)>> {
    let mut st=db.prepare("SELECT record,started FROM run_jobs WHERE json_extract(record,'$.state')='running' ORDER BY started,id").map_err(err)?;
    let rows = st
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(st);
    let mut running = Vec::new();
    for (record, started) in rows {
        let job: Job = serde_json::from_str(&record).map_err(err)?;
        if job.lease_until <= time {
            if !live(&job.id) {
                kit::claim(&Selected { db, id: &job.id }, time, LEASE)?;
                continue;
            }
            kit::renew(&Selected { db, id: &job.id }, &job, time + LEASE)?;
        }
        if awaiting(&job.id) {
            continue;
        }
        running.push((
            job.id,
            Active {
                runner: serde_json::from_value(job.payload["runner"].clone()).map_err(err)?,
                delegated: job.kind == "delegated",
                started,
            },
        ));
    }
    Ok(running)
}
pub struct LeftQueued {
    pub id: String,
    pub thread: String,
    pub queued_at: i64,
    pub text: Option<String>,
    pub options: Option<String>,
}
pub fn left_queued(db: &Connection) -> Result<Vec<LeftQueued>> {
    let mut stmt = db
        .prepare("SELECT id,thread,json_extract(record,'$.nextAt'),json_extract(record,'$.payload.text'),json_extract(record,'$.payload.options') FROM run_jobs WHERE json_extract(record,'$.state')='queued' ORDER BY rowid")
        .map_err(err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(LeftQueued {
                id: r.get(0)?,
                thread: r.get(1)?,
                queued_at: r.get(2)?,
                text: r.get(3)?,
                options: r.get(4)?,
            })
        })
        .map_err(err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(err)?;
    Ok(rows)
}
pub fn forget_queued(db: &Connection, id: &str) -> Result<()> {
    db.execute(
        "DELETE FROM run_jobs WHERE id=? AND json_extract(record,'$.state')='queued'",
        [id],
    )
    .map_err(err)?;
    Ok(())
}
pub fn close_left_running(db: &Connection) -> Result<()> {
    close_left(db, "running")
}
pub fn close_left_queued(db: &Connection) -> Result<()> {
    close_left(db, "queued")
}
fn close_left(db: &Connection, state: &str) -> Result<()> {
    let mut stmt = db
        .prepare("SELECT id FROM run_jobs WHERE json_extract(record,'$.state')=?")
        .map_err(err)?;
    let ids = stmt
        .query_map([state], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(stmt);
    for id in ids {
        let job = load(db, &id)?;
        kit::finish(
            &Selected { db, id: &id },
            &job,
            State::Uncertain,
            json!({"reason":"app_restarted"}),
            0,
        )?;
    }
    Ok(())
}
pub(super) fn admit(db: &mut Connection, id: &str, time: i64) -> Result<Option<Job>> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let job = load(&tx, id)?;
    if job.state != State::Queued {
        return Err("Job is no longer queued".into());
    }
    let occupied: Vec<_> = active(&tx, time)?.into_iter().map(|(_, a)| a).collect();
    let allowed = Policy::default().permits(
        &occupied,
        serde_json::from_value(job.payload["runner"].clone()).map_err(err)?,
        job.kind == "delegated",
        time,
    );
    let selected = if allowed {
        kit::claim(&Selected { db: &tx, id }, time, LEASE)?
    } else {
        None
    };
    if selected.is_some() {
        tx.execute(
            "UPDATE run_jobs SET started=? WHERE id=?",
            params![time, id],
        )
        .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(selected)
}
pub fn with_slot(
    root: &Path,
    turn: &Turn,
    runner: RunnerId,
    delegated: bool,
    execute: impl FnOnce() -> Result<()>,
) -> Result<()> {
    execute_bound(root, turn, runner, None, delegated, execute)
}
pub fn with_options(
    root: &Path,
    turn: &Turn,
    options: &crate::workspace::Options,
    delegated: bool,
    execute: impl FnOnce() -> Result<()>,
) -> Result<()> {
    execute_bound(
        root,
        turn,
        options.runner,
        Some(options),
        delegated,
        execute,
    )
}
fn execute_bound(
    root: &Path,
    turn: &Turn,
    runner: RunnerId,
    options: Option<&crate::workspace::Options>,
    delegated: bool,
    execute: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let _maintenance = crate::storage::maintenance::execution(root, &turn.id)?;
    let mut db = database(root)?;
    let job = enroll(&mut db, turn, runner, delegated, now())?;
    match job.state {
        State::Succeeded | State::Waiting => return Ok(()),
        State::Queued => (),
        _ => return Err("Request already has a recorded execution. Check its status.".into()),
    }
    if let Some(options) = options.filter(|_| delegated) {
        keep_request(&db, turn, options)?;
    }
    let _stop = crate::workspace::cancel::Run::begin(&turn.id)?;
    let claimed = loop {
        if let Some(job) = admit(&mut db, &turn.request, now())? {
            break job;
        }
        if let Err(stopped) = crate::workspace::cancel::check() {
            cancel(&mut db, &turn.request)?;
            return Err(stopped);
        }
        let guard = CHANGED.0.lock().map_err(err)?;
        drop(
            CHANGED
                .1
                .wait_timeout(guard, Duration::from_secs(5))
                .map_err(err)?,
        );
    };
    let _running = Running::hold(&claimed.id);
    let result = match wait_command(&turn.text, now()) {
        Ok(Some((target, minutes))) => {
            let tx = db
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(err)?;
            let registered=set_wait(&tx,&claimed,&target,minutes,now()).and_then(|_|{
                if let Some(options)=options{super::resume::remember(&tx,&claimed.id,options)?;super::resume::bind_root(&tx,&claimed.id,&turn.id,None)?;}
                tx.execute("INSERT INTO messages(thread,role,body) VALUES(?,'user',?)",params![turn.id,turn.text]).map_err(err)?;
                tx.execute("INSERT INTO messages(thread,role,body) VALUES(?,'system','Waiting for the selected result')",[&turn.id]).map_err(err)?;
                tx.commit().map_err(err)
            });
            if registered.is_ok() {
                CHANGED.1.notify_all();
                return Ok(());
            }
            registered
        }
        Ok(None) => match short_command(&turn.text) {
            Ok(Some(seconds)) => (|| {
                for value in seconds {
                    short_wait(&mut db, &claimed.id, value)?;
                    std::thread::sleep(Duration::from_secs(value as u64));
                }
                let tx = crate::workspace::model::completion_transaction(&db, "대기 완료 기록을")?;
                tx.execute(
                    "INSERT INTO messages(thread,role,body) VALUES(?,'user',?)",
                    params![turn.id, turn.text],
                )
                .map_err(err)?;
                tx.execute("INSERT INTO messages(thread,role,body) VALUES(?,'system','Short wait completed')",[&turn.id]).map_err(err)?;
                tx.commit().map_err(err)
            })(),
            Ok(None) => execute(),
            Err(error) => Err(error),
        },
        Err(error) => Err(error),
    };
    let tx = crate::workspace::model::completion_transaction(&db, "작업 완료 상태를")?;
    if result.is_err() && interruption::finish(&tx, &turn.id, &turn.request)? {
        tx.commit().map_err(err)?;
        CHANGED.1.notify_all();
        return Err(interruption::REASON.into());
    }
    let pending:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM thread_decisions WHERE thread=? AND source=? AND state='pending')",params![turn.id,turn.request],|row|row.get(0)).map_err(err)?;
    let state = if pending {
        State::Waiting
    } else if result.is_ok() {
        State::Succeeded
    } else {
        State::Failed
    };
    let claimed = load(&tx, &claimed.id)?;
    if claimed.state == State::Uncertain {
        CHANGED.1.notify_all();
        return result;
    }
    kit::finish(
        &Selected {
            db: &tx,
            id: &claimed.id,
        },
        &claimed,
        state.clone(),
        json!({"completed":result.is_ok()&&!pending,"decision":pending}),
        0,
    )?;
    if !pending {
        let summary = if result.is_ok() {
            tx.query_row("SELECT substr(body,1,4096) FROM messages WHERE thread=? AND role='assistant' ORDER BY id DESC LIMIT 1",[&turn.id],|r|r.get(0)).optional().map_err(err)?.unwrap_or_else(||"Conversation completed".to_owned())
        } else {
            "Conversation run failed".to_owned()
        };
        let original =
            crate::workspace::model::decisions::root_request(&tx, &turn.id, &turn.request)?;
        settle_watchers(&tx, &turn.id, &original, state, &summary)?;
    }
    tx.commit().map_err(err)?;
    CHANGED.1.notify_all();
    result
}
fn settle_watchers(
    db: &Connection,
    thread: &str,
    original: &str,
    state: State,
    summary: &str,
) -> Result<()> {
    let store = Selected { db, id: original };
    if let Some(job) = store.list()?.pop().filter(|job| job.scope == thread) {
        if job.state == State::Waiting && job.result.as_ref().is_some_and(|r| r["decision"] == true)
        {
            let complete = state == State::Succeeded;
            kit::finish(
                &store,
                &job,
                state.clone(),
                json!({"completed":complete}),
                0,
            )?;
        }
        if job.kind == "delegated" || state == State::Uncertain {
            signal_tx(
                db,
                &WaitFor::Background {
                    id: original.into(),
                },
                summary,
                now(),
            )?;
        }
    }
    if state != State::Uncertain
        && (super::resume::review_pending(db, thread)?
            || !crate::routines::model::agent_settled(db, thread)?)
    {
        return Ok(());
    }
    let status = if state == State::Succeeded {
        "completed"
    } else {
        "failed"
    };
    signal_tx(
        db,
        &WaitFor::Conversation { id: thread.into() },
        &format!("Conversation {status}: {summary}"),
        now(),
    )
}
pub(crate) fn decision_denied(db: &Connection, thread: &str, original: &str) -> Result<()> {
    if db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='run_jobs')",
            [],
            |r| r.get::<_, bool>(0),
        )
        .map_err(err)?
    {
        settle_watchers(
            db,
            thread,
            original,
            State::Cancelled,
            "Permission denied by user.",
        )?;
    }
    Ok(())
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InterruptedWork {
    pub job_id: String,
    pub kind: String,
    pub prompt: String,
    pub reason: String,
}
pub fn interrupted_work_for_thread(db: &Connection, thread: &str) -> Result<Vec<InterruptedWork>> {
    let has_jobs: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='run_jobs')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !has_jobs {
        return Ok(Vec::new());
    }
    let has_ack: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='interrupted_notices_ack')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    let has_tasks: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='tasks')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    let ack_filter = if has_ack {
        "AND id NOT IN (SELECT job FROM interrupted_notices_ack)"
    } else {
        ""
    };
    let prompt_expr = if has_tasks {
        "coalesce((SELECT substr(t.prompt,1,120) FROM tasks t WHERE t.request=run_jobs.id LIMIT 1),coalesce(json_extract(record,'$.payload.text'),''))"
    } else {
        "coalesce(json_extract(record,'$.payload.text'),'')"
    };
    let sql = format!(
        "SELECT id,coalesce(json_extract(record,'$.kind'),'run'),{prompt_expr},coalesce(json_extract(record,'$.result.reason'),'app_restarted') FROM run_jobs WHERE thread=?1 AND json_extract(record,'$.state')='uncertain' AND json_extract(record,'$.result.reason')='app_restarted' {ack_filter} ORDER BY rowid DESC LIMIT 5"
    );
    let mut st = db.prepare(&sql).map_err(err)?;
    let rows = st
        .query_map([thread], |r| {
            Ok(InterruptedWork {
                job_id: r.get(0)?,
                kind: r.get(1)?,
                prompt: r.get(2)?,
                reason: r.get(3)?,
            })
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    Ok(rows)
}
pub fn format_interrupted_notice(items: &[InterruptedWork]) -> Option<String> {
    if items.is_empty() {
        return None;
    }
    let list = items
        .iter()
        .map(|item| {
            let summary = item.prompt.trim();
            if summary.is_empty() {
                format!("[{}] ({}, {})", item.job_id, item.reason, item.kind)
            } else {
                format!(
                    "[{}] ({}, {}: {})",
                    item.job_id, item.reason, item.kind, summary
                )
            }
        })
        .collect::<Vec<_>>()
        .join("; ");
    Some(format!(
        "Interrupted prior jobs on restart (verify state before continuing): {list}"
    ))
}
pub fn acknowledge_interrupted_work(db: &Connection, items: &[InterruptedWork]) -> Result<()> {
    if items.is_empty() {
        return Ok(());
    }
    let at = now();
    for item in items {
        db.execute(
            "INSERT OR IGNORE INTO interrupted_notices_ack(job,acked_at) VALUES(?,?)",
            params![item.job_id, at],
        )
        .map_err(err)?;
    }
    Ok(())
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum WaitPolicy {
    AllSettled,
    FailFast,
    Any,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum WaitFor {
    Conversation {
        id: String,
    },
    Background {
        id: String,
    },
    Generation {
        id: String,
    },
    SwarmBoard {
        id: String,
    },
    Timer {
        at: i64,
    },
    Group {
        policy: WaitPolicy,
        targets: Vec<WaitFor>,
    },
}
fn short_command(text: &str) -> Result<Option<Vec<i64>>> {
    let mut terms = text.split_whitespace();
    if terms.next() != Some("/wait") {
        return Ok(None);
    }
    let mut times = Vec::new();
    let mut total = 0;
    for term in terms {
        let number = term
            .parse::<i64>()
            .map_err(|_| "Use /wait followed by seconds")?;
        if !(1..=120).contains(&number) || times.len() == 3 || total + number > 120 {
            return Err("One run can wait up to three times for a total of 120 seconds".into());
        }
        times.push(number);
        total += number;
    }
    if times.is_empty() {
        return Err("Enter the duration in seconds".into());
    }
    Ok(Some(times))
}
fn wait_command(text: &str, time: i64) -> Result<Option<(WaitFor, Option<i64>)>> {
    let mut fields = text.split_whitespace();
    if fields.next() != Some("/wait_for") {
        return Ok(None);
    }
    let kind = fields
        .next()
        .ok_or("Specify time, conversation, background or generation")?;
    let value = fields.next().ok_or("Specify the wait target")?;
    let limit = fields
        .next()
        .map(str::parse::<i64>)
        .transpose()
        .map_err(|_| "Invalid wait limit")?;
    if fields.next().is_some() {
        return Err("Unexpected wait arguments".into());
    }
    let target = match kind {
        "time" => WaitFor::Timer {
            at: time
                .checked_add(value.parse::<i64>().map_err(|_| "Invalid wait time")?)
                .ok_or("Invalid wait time")?,
        },
        "conversation" => WaitFor::Conversation { id: value.into() },
        "background" => WaitFor::Background { id: value.into() },
        "generation" => WaitFor::Generation { id: value.into() },
        "board" | "swarm_board" | "swarmBoard" => WaitFor::SwarmBoard { id: value.into() },
        _ => return Err("Unsupported wait target".into()),
    };
    Ok(Some((target, limit)))
}

pub(super) fn next_due(root: &Path) -> Result<Option<i64>> {
    let path = root.join("workspace.sqlite3");
    if !path.is_file() {
        return Ok(None);
    }
    let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(err)?;
    let exists = |table: &str| {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)",
            [table],
            |r| r.get::<_, bool>(0),
        )
        .map_err(err)
    };
    if exists("wait_resumes")? && !exists("async_results")? {
        return Ok(Some(0));
    }
    let waits = if exists("run_jobs")? {
        db.query_row(
            "SELECT MIN(json_extract(record,'$.nextAt')) FROM run_jobs WHERE subject IS NOT NULL",
            [],
            |r| r.get::<_, Option<i64>>(0),
        )
        .map_err(err)?
    } else {
        None
    };
    let scratch = if exists("runner_scratch")? {
        db.query_row("SELECT min(due) FROM runner_scratch", [], |r| {
            r.get::<_, Option<i64>>(0)
        })
        .map_err(err)?
    } else {
        None
    };
    let archive = if exists("tasks")? {
        crate::workspace::model::delegation::next_archive_at(&db)?
    } else {
        None
    };
    let check = if exists("run_jobs")? && exists("deliveries")? {
        interruption::due(&db)?
    } else {
        None
    };
    Ok(waits
        .into_iter()
        .chain(check)
        .chain(super::resume::next(&db)?)
        .chain(crate::organizations::background::next(&db)?)
        .chain(archive)
        .chain(scratch)
        .chain(super::worker::next(root)?)
        .min())
}
pub(super) fn short_wait(db: &mut Connection, id: &str, seconds: i64) -> Result<()> {
    if !(1..=120).contains(&seconds) {
        return Err("Short waits must be between 1 and 120 seconds".into());
    }
    let changed=db.execute("UPDATE run_jobs SET short_count=short_count+1,short_seconds=short_seconds+?1 WHERE id=?2 AND json_extract(record,'$.state')='running' AND short_count<3 AND short_seconds+?1<=120",params![seconds,id]).map_err(err)?;
    if changed != 1 {
        return Err("Short-wait budget exhausted or job is not running".into());
    }
    Ok(())
}
fn org(db: &Connection, thread: &str) -> Result<String> {
    db.query_row("SELECT s.org FROM spaces s JOIN threads t ON s.id=t.space WHERE t.id=? AND s.connected=1 AND t.archived=0",[thread],|r|r.get(0)).optional().map_err(err)?.ok_or("Conversation unavailable".into())
}
pub(super) fn register_watch(
    db: &mut Connection,
    thread: String,
    target: &WaitFor,
    minutes: Option<i64>,
    time: i64,
) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    watch(&tx, thread, target, minutes, time)?;
    tx.commit().map_err(err)
}
fn watch_with_until(
    tx: &Connection,
    thread: String,
    target: &WaitFor,
    minutes: Option<i64>,
    until: Option<i64>,
    time: i64,
) -> Result<String> {
    let id = uuid::Uuid::new_v4().to_string();
    org(tx, &thread)?;
    let record = Selected { db: tx, id: &id };
    let watch = kit::enqueue(
        &record,
        Job {
            id: id.clone(),
            scope: thread,
            kind: "watch".into(),
            payload: Value::Null,
            fingerprint: id.clone(),
            state: State::Queued,
            dependencies: vec![],
            revision: 0,
            next_at: time,
            lease_until: 0,
            result: None,
            notification_id: format!("watch:{id}"),
            notified: false,
        },
    )?;
    set_wait_deadline(tx, &watch, target, minutes, until, time)?;
    Ok(id)
}
fn watch(
    tx: &Connection,
    thread: String,
    target: &WaitFor,
    minutes: Option<i64>,
    time: i64,
) -> Result<String> {
    watch_with_until(tx, thread, target, minutes, None, time)
}
#[cfg(test)]
pub(super) fn park(
    db: &mut Connection,
    thread: &str,
    target: &WaitFor,
    minutes: Option<i64>,
    options: &crate::workspace::Options,
    time: i64,
) -> Result<()> {
    park_until(db, thread, target, minutes, None, (options, ""), time)
}
pub(super) fn park_until(
    db: &mut Connection,
    thread: &str,
    target: &WaitFor,
    minutes: Option<i64>,
    until: Option<i64>,
    (options, reason): (&crate::workspace::Options, &str),
    time: i64,
) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    crate::workspace::cancel::check()?;
    let earlier = super::resume::parked_root(&tx, thread)?;
    drop_waits(&tx, thread)?;
    let id = watch_with_until(&tx, thread.to_owned(), target, minutes, until, time)?;
    super::resume::remember(&tx, &id, options)?;
    super::resume::bind_root(&tx, &id, thread, earlier)?;
    tx.execute("UPDATE run_jobs SET record=json_set(record,'$.payload',json_object('reason',?)) WHERE id=?",params![reason,id]).map_err(err)?;
    tx.commit().map_err(err)?;
    CHANGED.1.notify_all();
    Ok(())
}
pub(crate) fn cancel_waits(tx: &Connection, thread: &str) -> Result<bool> {
    let root = super::resume::parked_root(tx, thread)?;
    let cancelled = drop_waits(tx, thread)?;
    super::resume::abandon(tx, thread, root)?;
    Ok(cancelled)
}
fn drop_waits(tx: &Connection, thread: &str) -> Result<bool> {
    let removed=tx.execute("DELETE FROM followups WHERE thread=? AND state IN ('ready','held') AND id IN (SELECT followup FROM wait_resumes WHERE followup IS NOT NULL)",[thread]).map_err(err)?;
    let mut earlier = tx
        .prepare("SELECT j.id FROM run_jobs j WHERE j.thread=? AND j.subject IS NOT NULL AND json_extract(j.record,'$.state')='waiting'")
        .map_err(err)?;
    let replaced = earlier
        .query_map([thread], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(earlier);
    let cancelled = removed > 0 || !replaced.is_empty();
    for old in replaced {
        let job = load(tx, &old)?;
        kit::finish(
            &Selected { db: tx, id: &old },
            &job,
            State::Cancelled,
            json!({"cancelled":true}),
            0,
        )?;
        tx.execute(
            "UPDATE run_jobs SET subject=NULL,result=NULL WHERE id=?",
            [&old],
        )
        .map_err(err)?;
        tx.execute("DELETE FROM wait_resumes WHERE job=?", [old])
            .map_err(err)?;
    }
    Ok(cancelled)
}
#[cfg(test)]
pub(super) fn wait_for(
    db: &mut Connection,
    id: &str,
    target: &WaitFor,
    minutes: Option<i64>,
    time: i64,
) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let job = load(&tx, id)?;
    if job.state != State::Running {
        return Err("Only an active job can yield its slot".into());
    }
    set_wait(&tx, &job, target, minutes, time)?;
    tx.commit().map_err(err)?;
    CHANGED.1.notify_all();
    Ok(())
}
fn is_failure_outcome(text: &str) -> bool {
    let lower = text
        .split_once(": ")
        .map_or(text, |(status, _)| status)
        .to_ascii_lowercase();
    [
        "failed",
        "cancelled",
        "error",
        "uncertain",
        "interrupted",
        "blocked",
        "denied",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}
fn validate_single_wait(
    tx: &Connection,
    job: &Job,
    target: &WaitFor,
    deadline: i64,
    time: i64,
) -> Result<(i64, Option<String>)> {
    let mut completed = None;
    let due = match target {
        WaitFor::Timer { at } if *at > time && *at <= deadline => *at,
        WaitFor::Timer { .. } => return Err("Timer exceeds the wait limit".into()),
        WaitFor::Conversation { id }
            if *id != job.scope && org(tx, id)? == org(tx, &job.scope)? =>
        {
            completed = super::resume::conversation_result(tx, id)?;
            deadline
        }
        WaitFor::Generation { id }
            if crate::storage::creative::job_state(tx, &org(tx, &job.scope)?, None, id)?
                .is_some() =>
        {
            super::resume::reserve(tx, &job.scope, "generation", id)?;
            deadline
        }
        WaitFor::Background { id }
            if crate::organizations::background::job_state(tx, &org(tx, &job.scope)?, id)?
                .is_some() =>
        {
            super::resume::reserve(tx, &job.scope, "background", id)?;
            deadline
        }
        WaitFor::Background { id } => {
            let original = load(tx, id)?;
            if id == &job.id
                || original.kind != "delegated"
                || org(tx, &original.scope)? != org(tx, &job.scope)?
            {
                return Err("Wait target is outside this conversation's scope".into());
            }
            if original.terminal() {
                completed = Some(format!(
                    "Background {}",
                    serde_json::to_value(original.state)
                        .map_err(err)?
                        .as_str()
                        .unwrap_or("finished")
                ));
            }
            deadline
        }
        WaitFor::SwarmBoard { id } => {
            let board_row: Option<(String, String)> = tx
                .query_row(
                    "SELECT org_id, state FROM swarm_boards WHERE id=?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(err)?;
            let Some((board_org, state)) = board_row else {
                return Err("Wait target is outside this conversation's scope".into());
            };
            if board_org != org(tx, &job.scope)? {
                return Err("Wait target is outside this conversation's scope".into());
            }
            if matches!(state.as_str(), "done" | "failed" | "cancelled") {
                completed = Some(super::resume::board_result_summary(tx, id, &state)?);
            }
            deadline
        }
        WaitFor::Group { .. } => return Err("Nested wait groups are not allowed.".into()),
        _ => return Err("Wait target is outside this conversation's scope".into()),
    };
    if completed.is_some() && super::resume::exists(tx, "bot_receipts")? {
        let (child, request) = match target {
            WaitFor::Conversation { id } => (Some(id), None),
            WaitFor::Background { id } => (None, Some(id)),
            _ => (None, None),
        };
        tx.execute(
            "DELETE FROM bot_receipts WHERE parent IN
            (SELECT id FROM threads WHERE space=(SELECT space FROM threads WHERE id=?1))
            AND (child=?2 OR request=?3)",
            params![job.scope, child, request],
        )
        .map_err(err)?;
    }
    Ok((due, completed))
}
fn set_wait(
    tx: &Connection,
    job: &Job,
    target: &WaitFor,
    minutes: Option<i64>,
    time: i64,
) -> Result<()> {
    set_wait_deadline(tx, job, target, minutes, None, time)
}
fn set_wait_deadline(
    tx: &Connection,
    job: &Job,
    target: &WaitFor,
    minutes: Option<i64>,
    until: Option<i64>,
    time: i64,
) -> Result<()> {
    let deadline = if let Some(at) = until {
        if minutes.is_some() {
            return Err("Provide either timeoutMinutes or until, not both.".into());
        }
        if at < time + 60 || at > time + 90 * 86_400 {
            return Err("Wait until must be between 1 minute and 90 days from now".into());
        }
        at
    } else {
        let limit = minutes.unwrap_or(60);
        if !(1..=720).contains(&limit) {
            return Err("Wait limit must be between 1 and 720 minutes".into());
        }
        time + limit * 60
    };
    if let WaitFor::Group { targets, .. } = target {
        if !(1..=16).contains(&targets.len()) {
            return Err("Wait group must contain between 1 and 16 targets.".into());
        }
        let mut completed_items = Vec::new();
        for (idx, item) in targets.iter().enumerate() {
            let (_, completed) = validate_single_wait(tx, job, item, deadline, time)?;
            if let Some(summary) = completed {
                completed_items.push((idx as i64, summary));
            }
        }
        kit::finish(
            &Selected {
                db: tx,
                id: &job.id,
            },
            job,
            State::Waiting,
            json!({"for":target}),
            deadline,
        )?;
        tx.execute(
            "UPDATE run_jobs SET subject=?,deadline=? WHERE id=?",
            params![
                serde_json::to_string(target).map_err(err)?,
                deadline,
                job.id
            ],
        )
        .map_err(err)?;
        super::resume::seed_group(tx, &job.id, targets)?;
        for (idx, summary) in completed_items {
            let item_state = if is_failure_outcome(&summary) {
                "failed"
            } else {
                "done"
            };
            tx.execute(
                "UPDATE wait_group_items SET state=?,outcome=? WHERE job=? AND idx=?",
                params![item_state, summary, job.id, idx],
            )
            .map_err(err)?;
        }
        evaluate_group(tx, &job.id, time)?;
        return Ok(());
    }
    let (due, completed) = validate_single_wait(tx, job, target, deadline, time)?;
    tx.execute("DELETE FROM wait_group_items WHERE job=?", [&job.id])
        .map_err(err)?;
    kit::finish(
        &Selected {
            db: tx,
            id: &job.id,
        },
        job,
        State::Waiting,
        json!({"for":target}),
        due,
    )?;
    tx.execute(
        "UPDATE run_jobs SET subject=?,deadline=? WHERE id=?",
        params![
            serde_json::to_string(target).map_err(err)?,
            deadline,
            job.id
        ],
    )
    .map_err(err)?;
    if let Some(summary) = completed {
        signal_tx(tx, target, &summary, time)?;
    }
    Ok(())
}
pub(super) fn evaluate_group(db: &Connection, job_id: &str, time: i64) -> Result<()> {
    let row: Option<(String, i64)> = db
        .query_row(
            "SELECT subject,deadline FROM run_jobs WHERE id=? AND subject IS NOT NULL AND result IS NULL AND json_extract(record,'$.state')='waiting'",
            [job_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    let Some((subject, deadline)) = row else {
        return Ok(());
    };
    if deadline <= time {
        return Ok(());
    }
    let WaitFor::Group { policy, .. } = serde_json::from_str(&subject).map_err(err)? else {
        return Ok(());
    };
    let mut st = db
        .prepare("SELECT state,coalesce(outcome,'') FROM wait_group_items WHERE job=? ORDER BY idx")
        .map_err(err)?;
    let items = st
        .query_map([job_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(st);
    if items.is_empty() {
        return Ok(());
    }
    let all_settled = items.iter().all(|(s, _)| s != "pending");
    let settled = match policy {
        WaitPolicy::AllSettled => all_settled,
        WaitPolicy::FailFast => items.iter().any(|(s, _)| s == "failed") || all_settled,
        WaitPolicy::Any => items.iter().any(|(s, _)| s != "pending"),
    };
    if !settled {
        return Ok(());
    }
    let summary = super::resume::group_wire_packet(&items);
    db.execute(
        "UPDATE run_jobs SET result=?,record=json_set(record,'$.nextAt',?) WHERE id=? AND result IS NULL",
        params![summary, time, job_id],
    )
    .map_err(err)?;
    Ok(())
}
pub(super) fn signal_tx(db: &Connection, target: &WaitFor, result: &str, time: i64) -> Result<()> {
    let encoded = serde_json::to_string(target).map_err(err)?;
    let truncated = result.chars().take(4096).collect::<String>();
    db.execute(
        "UPDATE run_jobs SET result=?,record=json_set(record,'$.nextAt',?) WHERE subject=? AND result IS NULL AND deadline>?",
        params![truncated, time, encoded, time],
    )
    .map_err(err)?;
    let has_groups: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='wait_group_items')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !has_groups {
        return Ok(());
    }
    let mut st = db
        .prepare("SELECT DISTINCT i.job FROM wait_group_items i JOIN run_jobs j ON j.id=i.job WHERE i.target=?1 AND i.state='pending' AND j.result IS NULL AND j.deadline>?2")
        .map_err(err)?;
    let group_jobs = st
        .query_map(params![encoded, time], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(st);
    if group_jobs.is_empty() {
        return Ok(());
    }
    let item_state = if is_failure_outcome(result) {
        "failed"
    } else {
        "done"
    };
    db.execute(
        "UPDATE wait_group_items SET state=?,outcome=? WHERE target=? AND state='pending' AND job IN (SELECT id FROM run_jobs WHERE result IS NULL AND deadline>?)",
        params![item_state, truncated, encoded, time],
    )
    .map_err(err)?;
    for job_id in group_jobs {
        evaluate_group(db, &job_id, time)?;
    }
    Ok(())
}
#[cfg(test)]
pub(super) fn signal(db: &mut Connection, target: &WaitFor, result: &str, time: i64) -> Result<()> {
    signal_tx(db, target, result, time)
}
pub(super) fn wake(db: &mut Connection, time: i64) -> Result<usize> {
    crate::organizations::background::recover(db)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let delivered = super::resume::collect(&tx, time)?;
    let mut st=tx.prepare("SELECT id,subject,result FROM run_jobs WHERE subject IS NOT NULL AND json_extract(record,'$.nextAt')<=? AND json_extract(record,'$.state')='waiting'").map_err(err)?;
    let ready = st
        .query_map([time], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(st);
    let count = ready.len() + delivered;
    for (id, subject, output) in ready {
        let target: WaitFor = serde_json::from_str(&subject).map_err(err)?;
        let content = output.unwrap_or_else(|| {
            if matches!(target, WaitFor::Timer { .. }) {
                "Scheduled time reached".into()
            } else {
                "Wait timed out".into()
            }
        });
        let record = Selected { db: &tx, id: &id };
        let job = load(&tx, &id)?;
        let content = match job.payload["reason"].as_str().filter(|s| !s.is_empty()) {
            Some(reason) => format!("Wait reason: {reason}\nResult: {content}"),
            None => content,
        };
        kit::finish(&record, &job, State::Succeeded, json!({"wake":content}), 0)?;
        tx.execute(
            "INSERT INTO messages(thread,role,body,internal,request) VALUES(?1,'system',?2,EXISTS(SELECT 1 FROM wait_resumes WHERE job=?3),?3)",
            params![job.scope, content, id],
        )
        .map_err(err)?;
        super::resume::queue(&tx, &id, &job.scope, &content)?;
        kit::acknowledge(&record, &load(&tx, &id)?)?;
        tx.execute(
            "UPDATE run_jobs SET subject=NULL,result=NULL WHERE id=?",
            [id],
        )
        .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(count)
}
pub(super) fn list(db: &Connection) -> Result<Value> {
    let at = now();
    let activity = active(db, at)?;
    let seats =
        Policy::default().long_seats(&activity.iter().map(|(_, a)| *a).collect::<Vec<_>>(), at);
    let lanes: std::collections::HashMap<_, _> = activity
        .into_iter()
        .zip(seats)
        .map(|((id, a), long)| {
            let lane = if !a.delegated {
                "chat"
            } else if long {
                "long"
            } else {
                "quick"
            };
            (id, lane)
        })
        .collect();
    let mut st=db.prepare("SELECT j.id,t.title,j.record,j.started,j.thread,s.org,s.id,(SELECT at FROM run_origins o WHERE o.job=j.id),max(j.started,coalesce((SELECT max(a.at) FROM run_activities a WHERE a.request=j.id),0)) FROM run_jobs j JOIN threads t ON t.id=j.thread JOIN spaces s ON t.space=s.id ORDER BY j.rowid DESC LIMIT 200").map_err(err)?;
    let rows = st
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, Option<i64>>(7)?,
                r.get::<_, i64>(8)?,
            ))
        })
        .map_err(err)?;
    let stall = super::current_stall(db)?;
    let mut data = vec![];
    for row in rows {
        let (id, title, record, started, thread, org, space, queued_at, active) =
            row.map_err(err)?;
        let job: Job = serde_json::from_str(&record).map_err(err)?;
        data.push(json!({"queuedAt":queued_at,"id":id,"thread":thread,"title":title,"org":org,"spaceId":space,"kind":job.kind,"lane":lanes.get(&id),"runner":job.payload["runner"],"state":job.state,"started":started,"stalled":job.state==State::Running&&at-active>=stall*60,"result":job.result}));
    }
    Ok(json!({"jobs":data,"stallMinutes":stall}))
}
pub(super) fn cancel(db: &mut Connection, id: &str) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let job = load(&tx, id)?;
    if !matches!(job.state, State::Queued | State::Waiting) {
        return Err("Only a pending job may be cancelled".into());
    }
    let root: Option<String> = tx
        .query_row("SELECT root FROM wait_roots WHERE job=?", [id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(err)?;
    kit::finish(
        &Selected { db: &tx, id },
        &job,
        State::Cancelled,
        json!({"cancelled":true}),
        0,
    )?;
    tx.execute(
        "UPDATE run_jobs SET subject=NULL,result=NULL WHERE id=?",
        [id],
    )
    .map_err(err)?;
    super::resume::abandon(&tx, &job.scope, root)?;
    tx.commit().map_err(err)?;
    CHANGED.1.notify_all();
    Ok(())
}

#[cfg(test)]
#[test]
fn performance_contract_forty_status_changes_keep_only_initial_and_latest_state() {
    let root = tempfile::tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let id = crate::workspace::model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Job states"}))
            .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let turn = Turn {
        id,
        request: "p-states".into(),
        text: "measure".into(),
    };
    let mut job = enroll(&mut db, &turn, RunnerId::Codex, false, 123).unwrap();
    let store = Selected {
        db: &db,
        id: &turn.request,
    };
    for i in 0..40 {
        let before = job.revision;
        job.revision += 1;
        job.state = if i % 2 == 0 {
            State::Waiting
        } else {
            State::Running
        };
        store.put(&job, Some(before)).unwrap();
    }
    let first: (String, i64) = db
        .query_row(
            "SELECT state,at FROM run_origins WHERE job=?",
            [&turn.request],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(first, ("queued".into(), 123));
    assert_eq!(load(&db, &turn.request).unwrap().state, State::Running);
    let total: i64 = db
        .query_row(
            "SELECT (SELECT count(*) FROM run_jobs)+(SELECT count(*) FROM run_origins)",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(total, 2);
}

#[cfg(test)]
#[test]
fn performance_contract_wait_releases_capacity_and_resumes_once() -> Result<()> {
    use super::resume;
    use crate::workspace::model::followups;
    use RunnerId::Codex;

    fn finish(db: &Connection, job: &Job) -> Result<()> {
        kit::finish(
            &Selected { db, id: &job.id },
            job,
            State::Succeeded,
            Value::Null,
            0,
        )
    }

    let mut db = Connection::open_in_memory().map_err(err)?;
    db.execute_batch(
        "PRAGMA foreign_keys=ON;
         CREATE TABLE spaces(id TEXT PRIMARY KEY,org TEXT,connected INTEGER);
         CREATE TABLE threads(id TEXT PRIMARY KEY,space TEXT,archived INTEGER);
         CREATE TABLE messages(thread TEXT,role TEXT,body TEXT,internal INTEGER NOT NULL DEFAULT 0,request TEXT);
         CREATE TABLE deliveries(thread TEXT,state TEXT);
         CREATE TABLE thread_decisions(thread TEXT,state TEXT);
         CREATE TABLE conversation_mail(target TEXT,state TEXT);
         INSERT INTO spaces VALUES('project','team',1);
         INSERT INTO threads VALUES('owner','project',0),('peer','project',0),('next','project',0);",
    ).map_err(err)?;
    db.execute_batch(followups::SCHEMA).map_err(err)?;
    init(&db)?;
    let options =
        serde_json::from_value(json!({"runner":Codex,"model":"","effort":null})).map_err(err)?;
    let target = WaitFor::Conversation { id: "peer".into() };
    let waiting = |db: &Connection| -> Result<i64> {
        db.query_row(
            "SELECT count(*) FROM run_jobs WHERE json_extract(record,'$.state')='waiting'",
            [],
            |row| row.get(0),
        )
        .map_err(err)
    };
    for id in ["owner", "peer", "next"] {
        let turn = Turn {
            id: id.into(),
            request: format!("job-{id}"),
            text: "test".into(),
        };
        enroll(&mut db, &turn, Codex, true, 10)?;
    }
    let owner = admit(&mut db, "job-owner", 10)?.unwrap();
    let peer = admit(&mut db, "job-peer", 10)?.unwrap();
    assert!(admit(&mut db, "job-next", 10)?.is_none());
    assert_eq!((active(&db, 10)?.len(), waiting(&db)?), (2, 0));

    wait_for(&mut db, &owner.id, &target, None, 11)?;
    resume::remember(&db, &owner.id, &options)?;
    assert_eq!((active(&db, 11)?.len(), waiting(&db)?), (1, 1));
    let next = admit(&mut db, "job-next", 11)?.unwrap();
    assert_eq!(active(&db, 11)?.len(), 2);
    finish(&db, &next)?;
    db.execute("INSERT INTO deliveries VALUES('peer','submitted')", [])
        .map_err(err)?;
    finish(&db, &peer)?;
    assert!(active(&db, 12)?.is_empty());
    assert_eq!(wake(&mut db, 12)?, 0);

    db.execute("UPDATE deliveries SET state='done' WHERE thread='peer'", [])
        .map_err(err)?;
    assert_eq!(wake(&mut db, 13)?, 1);
    assert_eq!((active(&db, 13)?.len(), waiting(&db)?), (0, 0));
    assert_eq!(resume::dispatchable(&mut db, 13)?, ["owner"]);
    assert!(resume::dispatchable(&mut db, 13)?.is_empty());
    let mut resumed = 0;
    followups::drain(
        &mut db,
        "owner",
        |db, turn, opts| {
            resumed += 1;
            assert_eq!(opts.runner, Codex);
            assert!(turn.text.contains("Conversation succeeded"));
            enroll(db, turn, opts.runner, false, 14)?;
            let job = admit(db, &turn.request, 14)?.unwrap();
            assert_eq!(active(db, 14)?.len(), 1);
            finish(db, &job)
        },
        || {},
    )?;
    assert_eq!(resumed, 1);
    signal(&mut db, &target, "duplicate", 15)?;
    assert_eq!(wake(&mut db, 15)?, 0);
    assert!(resume::dispatchable(&mut db, 200)?.is_empty());
    assert_eq!((active(&db, 15)?.len(), waiting(&db)?), (0, 0));
    Ok(())
}
