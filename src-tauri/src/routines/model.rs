use super::artifact::Reference;
use crate::workspace::{model::Turn, Options};
use chrono::{Datelike, Days, Duration, Local, TimeZone, Weekday};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, String>;
use crate::err;
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Repeat {
    Once,
    Daily,
    Weekdays,
    Weekly,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Trigger {
    Clock { at: i64, repeat: Repeat },
    After { parent: String, on: Condition },
}
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Condition {
    Success,
    Failure,
    Always,
}
#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WhenBusy {
    #[default]
    Queue,
    Skip,
    Reject,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Definition {
    pub name: String,
    pub project: String,
    pub options: Options,
    pub prompt: String,
    pub thread: Option<String>,
    pub trigger: Trigger,
    #[serde(default)]
    pub when_busy: WhenBusy,
    pub artifact_ref: Option<Reference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
}
pub struct Dispatch {
    pub routine: String,
    pub org: String,
    pub spec: Definition,
    pub turn: Turn,
}

pub(crate) const LIST: &str = "SELECT r.id,r.definition,r.enabled,r.next_at,(SELECT json_object('status',status,'reason',CASE WHEN detail='target_busy' THEN detail END,'detail',detail,'thread',thread,'at',due) FROM routine_runs WHERE routine=r.id ORDER BY rowid DESC LIMIT 1) FROM routines r WHERE r.org=? ORDER BY json_extract(r.definition,'$.name'),r.id";
pub fn install(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS routines(id TEXT PRIMARY KEY,org TEXT NOT NULL,definition TEXT NOT NULL,enabled INTEGER NOT NULL,next_at INTEGER, parent TEXT REFERENCES routines(id) DEFERRABLE INITIALLY DEFERRED); CREATE INDEX IF NOT EXISTS routines_by_org ON routines(org); CREATE INDEX IF NOT EXISTS routines_due ON routines(next_at) WHERE enabled=1 AND next_at IS NOT NULL; CREATE INDEX IF NOT EXISTS routines_after ON routines(parent) WHERE parent IS NOT NULL; CREATE TABLE IF NOT EXISTS routine_runs(id TEXT PRIMARY KEY,routine TEXT NOT NULL REFERENCES routines(id),cause TEXT NOT NULL,due INTEGER NOT NULL,thread TEXT,status TEXT NOT NULL,detail TEXT,UNIQUE(routine,cause)); CREATE INDEX IF NOT EXISTS routine_pending ON routine_runs(status,due);").map_err(err)
}
pub fn advance(at: i64, repeat: Repeat, now: i64) -> Result<Option<i64>> {
    if repeat == Repeat::Once {
        return Ok(None);
    }
    let base = Local
        .timestamp_opt(at, 0)
        .single()
        .ok_or("Invalid schedule time.")?;
    let current = Local
        .timestamp_opt(now, 0)
        .single()
        .ok_or("Invalid current time.")?;
    let step = if repeat == Repeat::Weekly { 7 } else { 1 };
    let elapsed = (current.date_naive() - base.date_naive()).num_days().max(0) as u64;
    let mut days = (elapsed / step * step).max(step);
    loop {
        let date = base
            .date_naive()
            .checked_add_days(Days::new(days))
            .ok_or("Schedule exceeds the calendar.")?;
        if repeat != Repeat::Weekdays || !matches!(date.weekday(), Weekday::Sat | Weekday::Sun) {
            let wanted = date.and_time(base.time());
            if let Some(next) = (0..=180).find_map(|minute| {
                Local
                    .from_local_datetime(&(wanted + Duration::minutes(minute)))
                    .earliest()
            }) {
                if next.timestamp() > now {
                    return Ok(Some(next.timestamp()));
                }
            }
        }
        days += step;
    }
}
pub fn check(db: &Connection, id: &str, org: &str, spec: &Definition) -> Result<()> {
    if spec
        .purpose
        .as_deref()
        .is_some_and(|p| !["reminder", "task"].contains(&p))
    {
        return Err("A routine's purpose is reminder or task.".into());
    }
    if spec.name.trim().is_empty()
        || spec.name.chars().count() > 160
        || (spec.prompt.trim().is_empty() && spec.artifact_ref.is_none())
        || spec.prompt.len() > 65_536
    {
        return Err("Provide a name and instructions within the supported limits.".into());
    }
    let scoped: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND org=? AND (kind IN ('project','today') OR (kind='bot' AND ? IS NOT NULL)))",
            params![spec.project, org, spec.thread],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !scoped {
        return Err("Choose a project in this organization.".into());
    }
    if let Some(thread) = &spec.thread {
        let valid: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM threads WHERE id=? AND space=?)",
                params![thread, spec.project],
                |r| r.get(0),
            )
            .map_err(err)?;
        if !valid {
            return Err("Choose a conversation in this project.".into());
        }
    }
    if let Some(reference) = &spec.artifact_ref {
        if reference.organization != org
            || reference
                .project
                .as_deref()
                .is_some_and(|p| p != spec.project)
        {
            return Err("Choose an artifact in this routine's scope.".into());
        }
    }
    match &spec.trigger {
        Trigger::Clock { at, .. } => {
            Local
                .timestamp_opt(*at, 0)
                .single()
                .ok_or("Invalid schedule time.")?;
        }
        Trigger::After { parent, .. } => {
            let valid: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM routines WHERE id=? AND org=?)",
                    params![parent, org],
                    |r| r.get(0),
                )
                .map_err(err)?;
            let cycle:bool=db.query_row("WITH RECURSIVE chain(id) AS (VALUES(?1) UNION SELECT parent FROM routines JOIN chain USING(id) WHERE parent IS NOT NULL) SELECT EXISTS(SELECT 1 FROM chain WHERE id=?2)",params![parent,id],|r|r.get(0)).map_err(err)?;
            if !valid || cycle {
                return Err("Choose an existing parent routine without a dependency cycle.".into());
            }
        }
    }
    Ok(())
}
fn resume_time(spec: &Definition) -> Result<Option<i64>> {
    let Trigger::Clock { at, repeat } = spec.trigger else {
        return Ok(None);
    };
    let now = Local::now().timestamp();
    if at > now {
        return Ok(Some(at));
    }
    advance(at, repeat, now)?
        .map(Some)
        .ok_or_else(|| "Choose a future time to restart this one-time routine.".into())
}

pub fn put(db: &Connection, id: &str, org: &str, spec: &Definition, enabled: bool) -> Result<()> {
    let (at, parent) = match &spec.trigger {
        Trigger::Clock { at, .. } => (Some(*at), None),
        Trigger::After { parent, .. } => (None, Some(parent)),
    };
    let restarting = enabled
        && db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM routines WHERE id=? AND org=? AND enabled=0)",
                params![id, org],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?;
    let at = if restarting { resume_time(spec)? } else { at };
    let changed=db.execute("INSERT INTO routines(id,org,definition,enabled,next_at,parent) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET definition=excluded.definition,enabled=excluded.enabled,next_at=CASE WHEN routines.enabled=0 AND excluded.enabled=1 THEN excluded.next_at WHEN json_extract(routines.definition,'$.trigger') = json_extract(excluded.definition,'$.trigger') THEN routines.next_at ELSE excluded.next_at END,parent=excluded.parent WHERE routines.org=excluded.org",params![id,org,serde_json::to_string(spec).map_err(err)?,enabled,at,parent]).map_err(err)?;
    if changed != 1 {
        return Err("Routine belongs to another organization.".into());
    }
    Ok(())
}
pub fn save(
    db: &mut Connection,
    org: &str,
    id: Option<&str>,
    spec: Definition,
    enabled: bool,
) -> Result<String> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let id = match id {
        Some(id) => {
            let existing: Option<String> = tx
                .query_row(
                    "SELECT json_extract(definition,'$.project') FROM routines WHERE id=? AND org=?",
                    params![id, org],
                    |r| r.get(0),
                )
                .optional()
                .map_err(err)?;
            let Some(project) = existing else {
                return Err("Routine is unavailable.".into());
            };
            if project != spec.project {
                return Err("Choose a routine belonging to this project.".into());
            }
            id.to_owned()
        }
        None => Uuid::new_v4().to_string(),
    };
    check(&tx, &id, org, &spec)?;
    put(&tx, &id, org, &spec, enabled)?;
    tx.commit().map_err(err)?;
    Ok(id)
}
pub fn remove(db: &mut Connection, org: &str, id: &str) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let busy:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM routines WHERE parent=?1) OR EXISTS(SELECT 1 FROM routine_runs WHERE routine=?1 AND status='running')",[id],|r|r.get(0)).map_err(err)?;
    if busy {
        return Err("실행 중이거나 연결된 하위 루틴이 있습니다.".into());
    }
    tx.execute("DELETE FROM routine_runs WHERE routine=? AND EXISTS(SELECT 1 FROM routines WHERE id=? AND org=?)",params![id,id,org]).map_err(err)?;
    if tx
        .execute(
            "DELETE FROM routines WHERE id=? AND org=?",
            params![id, org],
        )
        .map_err(err)?
        != 1
    {
        return Err("이 조직에서 루틴을 찾을 수 없어요.".into());
    }
    tx.commit().map_err(err)
}
pub fn toggle(db: &mut Connection, org: &str, id: &str, enabled: bool) -> Result<()> {
    set_enabled(db, org, id, None, enabled)
}
pub fn set_enabled(
    db: &mut Connection,
    org: &str,
    id: &str,
    expected: Option<bool>,
    enabled: bool,
) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let paused: Option<String> = tx
        .query_row(
            "SELECT definition FROM routines WHERE id=? AND org=? AND enabled=0",
            params![id, org],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let next = if let (true, Some(raw)) = (enabled, paused) {
        resume_time(&serde_json::from_str(&raw).map_err(err)?)?
    } else {
        None
    };
    let n = tx
        .execute(
            "UPDATE routines SET enabled=?1,next_at=coalesce(?5,next_at) WHERE id=?2 AND org=?3 AND (?4 IS NULL OR enabled=?4)",
            params![enabled, id, org, expected,next],
        )
        .map_err(err)?;
    if n != 1 {
        return Err("Routine unavailable in this organization.".into());
    }
    if !enabled {
        tx.execute("UPDATE routine_runs SET status='cancelled',detail='Routine paused before dispatch' WHERE routine=? AND status='ready'",[id]).map_err(err)?;
    }
    tx.commit().map_err(err)
}
pub fn list(db: &Connection, org: &str) -> Result<Value> {
    let mut query = db.prepare(LIST).map_err(err)?;
    let rows = query
        .query_map([org], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, bool>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(err)?;
    let mut out = vec![];
    for row in rows {
        let (id, spec, enabled, next, last) = row.map_err(err)?;
        out.push(json!({"id":id,"spec":serde_json::from_str::<Value>(&spec).map_err(err)?,"enabled":enabled,"nextAt":next,"last":last.map(|s|serde_json::from_str::<Value>(&s)).transpose().map_err(err)?}));
    }
    Ok(Value::Array(out))
}
fn enqueue(db: &Connection, id: &str, cause: &str, time: i64) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO routine_runs(id,routine,cause,due,status) VALUES(?,?,?,?,'ready')",
        params![Uuid::new_v4().to_string(), id, cause, time],
    )
    .map_err(err)?;
    Ok(())
}
fn folder_busy(db: &Connection, project: &str) -> Result<bool> {
    db.query_row("WITH peers AS (
        SELECT t.id FROM spaces p JOIN spaces s ON s.id=p.id OR (p.path<>'' AND s.path=p.path)
        JOIN threads t ON t.space=s.id WHERE p.id=?1
    )
    SELECT EXISTS(SELECT 1 FROM run_jobs WHERE thread IN peers AND json_extract(record,'$.state') IN ('queued','running'))
    OR EXISTS(SELECT 1 FROM deliveries WHERE thread IN peers AND state='submitted')
    OR EXISTS(SELECT 1 FROM routine_runs WHERE thread IN peers AND status='submitted')
    OR EXISTS(SELECT 1 FROM background_commands WHERE thread IN peers AND state IN ('starting','running'))",[project],|r|r.get(0)).map_err(err)
}
pub(crate) fn agent_settled(db: &Connection, thread: &str) -> Result<bool> {
    let busy:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM deliveries WHERE thread=?1 AND state='submitted')
        OR EXISTS(SELECT 1 FROM thread_decisions WHERE thread=?1 AND state='pending')
        OR EXISTS(SELECT 1 FROM followups WHERE thread=?1 AND state IN ('ready','running','sending','held'))
        OR EXISTS(SELECT 1 FROM conversation_mail WHERE target=?1 AND state IN ('queued','dispatching'))",[thread],|r|r.get(0)).map_err(err)?;
    if busy {
        return Ok(false);
    }
    for (table, condition) in [
        (
            "run_jobs",
            "json_extract(record,'$.state') IN ('queued','running','waiting')",
        ),
        ("tickets", "state='pending' AND expires>unixepoch()"),
        ("routine_runs", "status IN ('submitted','waiting')"),
    ] {
        let installed: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?) WHERE name='thread')",
                [table],
                |r| r.get(0),
            )
            .map_err(err)?;
        if installed
            && db
                .query_row(
                    &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE thread=? AND {condition})"),
                    [thread],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(err)?
        {
            return Ok(false);
        }
    }
    Ok(true)
}
#[cfg(test)]
pub fn claim(db: &mut Connection, now: i64) -> Result<Option<Dispatch>> {
    Ok(claim_due(db, now)?.0)
}
#[derive(Serialize)]
pub struct BusyOutcome {
    pub routine: String,
    pub status: &'static str,
    pub reason: &'static str,
}

pub fn claim_due(db: &mut Connection, now: i64) -> Result<(Option<Dispatch>, Vec<BusyOutcome>)> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut clocks = tx
        .prepare("SELECT id,definition,next_at FROM routines WHERE enabled=1 AND next_at<=?")
        .map_err(err)?;
    let due = clocks
        .query_map([now], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(clocks);
    for (id, raw, at) in due {
        let spec: Definition = serde_json::from_str(&raw).map_err(err)?;
        if let Trigger::Clock { at: anchor, repeat } = spec.trigger {
            enqueue(&tx, &id, &format!("clock:{at}"), at)?;
            let next = advance(anchor, repeat, now)?;
            tx.execute(
                "UPDATE routines SET next_at=?1,enabled=(?1 IS NOT NULL) WHERE id=?2",
                params![next, id],
            )
            .map_err(err)?;
        }
    }
    let ready = tx
        .prepare(
            "SELECT q.id,q.routine,r.org,r.definition,parent.thread FROM routine_runs q
        JOIN routines r ON r.id=q.routine LEFT JOIN routine_runs parent ON parent.id=q.cause
        WHERE q.status='ready' ORDER BY q.due,q.rowid",
        )
        .map_err(err)?
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut dispatch = None;
    let mut changed = Vec::new();
    for (request, routine, org, raw, parent) in ready {
        let spec: Definition = serde_json::from_str(&raw).map_err(err)?;
        if spec.thread.is_none() && folder_busy(&tx, &spec.project)? {
            tx.execute(
                "UPDATE routine_runs SET detail='target_busy' WHERE id=?",
                [&request],
            )
            .map_err(err)?;
            continue;
        }
        let settled = |id: &str| agent_settled(&tx, id);
        let parent = parent.filter(|id| Some(id) != spec.thread.as_ref());
        if spec.thread.as_deref().map(settled).transpose()? == Some(false)
            || parent.as_deref().map(settled).transpose()? == Some(false)
        {
            let status = match spec.when_busy {
                WhenBusy::Reject => "rejected",
                WhenBusy::Skip => "skipped",
                WhenBusy::Queue => "ready",
            };
            let outcome = BusyOutcome {
                routine,
                status,
                reason: "target_busy",
            };
            tx.execute(
                "UPDATE routine_runs SET status=?,detail=?,thread=? WHERE id=?",
                params![outcome.status, outcome.reason, spec.thread, request],
            )
            .map_err(err)?;
            if status != "ready" {
                changed.push(outcome)
            }
            continue;
        }
        if dispatch.is_some() {
            continue;
        }
        let thread = if let Some(id) = &spec.thread {
            id.clone()
        } else {
            let id = Uuid::new_v4().simple().to_string();
            tx.execute(
                "INSERT INTO threads(id,space,title) VALUES(?,?,?)",
                params![id, spec.project, spec.name],
            )
            .map_err(err)?;
            id
        };
        tx.execute(
            "UPDATE routine_runs SET status='submitted',detail=NULL,thread=? WHERE id=?",
            params![thread, request],
        )
        .map_err(err)?;
        dispatch = Some(Dispatch {
            routine,
            org,
            turn: Turn {
                id: thread,
                request,
                text: spec.prompt.clone(),
            },
            spec,
        });
    }
    tx.commit().map_err(err)?;
    Ok((dispatch, changed))
}
fn complete(db: &Connection, request: &str, state: &str, detail: &str, at: i64) -> Result<()> {
    let changed=db.execute("UPDATE routine_runs SET status=?,detail=? WHERE id=? AND status IN ('submitted','waiting')",params![state,detail,request]).map_err(err)?;
    if changed == 0 || !matches!(state, "succeeded" | "failed" | "cancelled") {
        return Ok(());
    }
    let condition = if state == "succeeded" {
        "success"
    } else {
        "failure"
    };
    let mut q=db.prepare("SELECT id FROM routines WHERE parent=(SELECT routine FROM routine_runs WHERE id=?) AND enabled=1 AND json_extract(definition,'$.trigger.on') IN (?, 'always')").map_err(err)?;
    let ids = q
        .query_map(params![request, condition], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(q);
    for id in ids {
        enqueue(db, &id, request, at)?
    }
    Ok(())
}
pub fn finish(
    db: &mut Connection,
    request: &str,
    state: &str,
    detail: &str,
    at: i64,
) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    complete(&tx, request, state, detail, at)?;
    tx.commit().map_err(err)
}
pub fn reconcile(db: &mut Connection, at: i64, restart: bool) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let has_jobs: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='run_jobs')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    let has_resumes: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='wait_resumes')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    let sql = if has_jobs && has_resumes {
        "WITH RECURSIVE paths(root,request,thread) AS (
            SELECT id,id,thread FROM routine_runs WHERE status IN ('submitted','waiting')
            UNION SELECT p.root,s.target,p.thread FROM paths p JOIN runner_switches s ON s.source=p.request AND s.thread=p.thread
            UNION SELECT p.root,w.job,p.thread FROM paths p JOIN wait_roots w ON w.root=p.request
            UNION SELECT p.root,r.target,p.thread FROM paths p JOIN restart_resume_links r ON r.root=p.request AND r.thread=p.thread
        ), latest(root,job) AS (
            SELECT p.root,max(j.rowid) FROM paths p LEFT JOIN run_jobs j ON j.id=p.request AND j.thread=p.thread GROUP BY p.root
        )
        SELECT l.root,json_extract(j.record,'$.state'),
           (SELECT f.state FROM paths p JOIN followups f ON f.thread=p.thread AND
              (f.request=p.request OR f.id=(SELECT followup FROM wait_resumes WHERE job=p.request))
             WHERE p.root=l.root AND (f.state<>'failed' OR p.request=j.id OR NOT EXISTS(SELECT 1 FROM run_jobs WHERE id=p.request))
             ORDER BY f.state='failed',f.id DESC LIMIT 1)
          FROM latest l LEFT JOIN run_jobs j ON j.rowid=l.job"
    } else if has_jobs {
        "SELECT q.id,json_extract(j.record,'$.state'),NULL FROM routine_runs q LEFT JOIN run_jobs j ON j.id=q.id WHERE q.status IN ('submitted','waiting')"
    } else {
        "SELECT id,NULL,NULL FROM routine_runs WHERE status IN ('submitted','waiting')"
    };
    let mut stmt = tx.prepare(sql).map_err(err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(stmt);
    for (id, state, resumed) in rows {
        let workflow: Option<String> = tx
            .query_row(
                "SELECT state FROM workflow_runs WHERE id=?1 OR replace(id,'-','')=?1",
                [&id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if let Some(workflow) = workflow {
            match workflow.as_str() {
                "done" => complete(&tx, &id, "succeeded", "", at)?,
                "stopped" => complete(&tx, &id, "cancelled", "", at)?,
                "failed" => complete(&tx, &id, "failed", "Workflow failed.", at)?,
                "uncertain" => complete(
                    &tx,
                    &id,
                    "uncertain",
                    "The workflow result needs review.",
                    at,
                )?,
                _ => complete(&tx, &id, "waiting", "Waiting for workflow.", at)?,
            }
            continue;
        }
        match (state.as_deref(), resumed.as_deref()) {
            (_, Some("ready" | "running" | "held" | "sending")) | (Some("waiting"), _) => {
                tx.execute("UPDATE routine_runs SET status='waiting' WHERE id=?", [id])
                    .map_err(err)?;
            }
            (_, Some("failed")) => complete(
                &tx,
                &id,
                "failed",
                "The run that resumed after the wait failed.",
                at,
            )?,
            (Some("succeeded" | "failed" | "cancelled" | "uncertain"), _) => {
                complete(&tx, &id, state.as_deref().unwrap_or("uncertain"), "", at)?
            }
            (Some("running" | "queued") | None, _) if restart => complete(
                &tx,
                &id,
                "uncertain",
                "The app restarted before it recorded a final result.",
                at,
            )?,
            _ => (),
        }
    }
    tx.commit().map_err(err)
}
pub fn next(db: &Connection, now: i64) -> Result<Option<i64>> {
    db.query_row("SELECT min(at) FROM (SELECT min(next_at) AS at FROM routines WHERE enabled=1 UNION ALL SELECT min(CASE WHEN status='ready' AND coalesce(detail,'')!='target_busy' THEN ?1 ELSE ?1+5 END) FROM routine_runs WHERE status IN ('ready','submitted','waiting'))",[now],|r|r.get(0)).map_err(err)
}

pub fn promote_weekly_memories(
    db: &mut Connection,
    org: &str,
    project: &str,
    now: i64,
) -> Result<Value> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let allowed:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND org=? AND kind='project' AND connected=1)",params![project,org],|r|r.get(0)).map_err(err)?;
    if !allowed {
        return Err("Choose a project in this organization.".into());
    }
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS weekly_memory_candidates(
        org_scope TEXT NOT NULL,project TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        scope_kind TEXT NOT NULL,kind TEXT NOT NULL,pattern TEXT NOT NULL,example TEXT NOT NULL,
        promoted_from_ids TEXT NOT NULL,PRIMARY KEY(org_scope,project,scope_kind,kind,pattern))",
    )
    .map_err(err)?;
    tx.execute(
        "DELETE FROM weekly_memory_candidates WHERE org_scope=? AND project=?",
        params![org, project],
    )
    .map_err(err)?;
    tx.execute("INSERT INTO weekly_memory_candidates
        SELECT ?1,?2,m.scope_kind,CASE WHEN m.namespace='fact' THEN 'semantic' ELSE 'procedural' END,
            trim(substr(m.body,1,instr(m.body||char(10),char(10))-1)),max(m.body),json_group_array(m.id ORDER BY m.id)
        FROM automatic_run_records a JOIN memories m ON m.id=a.memory
        JOIN deliveries d ON d.request=a.request AND d.state='done'
        JOIN threads t ON t.id=d.thread AND t.space=m.space
        WHERE m.space=?2 AND coalesce(nullif(m.org,''),?1)=?1 AND m.scope_kind IN ('project','org')
          AND m.category='run' AND m.archived=0 AND m.namespace!='do_not' AND m.certainty='fact'
          AND a.created_at BETWEEN ?3-604800 AND ?3
        GROUP BY 3,4,5 HAVING count(*)>=2 AND length(trim(m.body))>0",params![org,project,now]).map_err(err)?;
    let rows = tx
        .prepare(
            "SELECT scope_kind,kind,pattern,example,promoted_from_ids FROM weekly_memory_candidates
        WHERE org_scope=? AND project=? AND pattern!='' ORDER BY scope_kind,kind,pattern",
        )
        .map_err(err)?
        .query_map(params![org, project], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut candidates = Vec::new();
    for (scope, kind, pattern, example, ids) in rows {
        candidates.push(json!({"org_scope":org,"project":project,"scope_kind":scope,"kind":kind,"pattern":pattern,
            "example":example,"state":"candidate","promoted_from_ids":serde_json::from_str::<Vec<i64>>(&ids).map_err(err)?}));
    }
    tx.commit().map_err(err)?;
    Ok(Value::Array(candidates))
}
