use super::artifact::Reference;
use crate::workspace::{model::Turn, Options};
use chrono::{Datelike, Days, Duration, Local, TimeZone, Timelike, Utc, Weekday};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, String>;
use crate::err;
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Repeat {
    Once,
    Daily,
    Weekdays,
    Weekly,
}
fn default_precheck_timeout() -> u64 {
    15
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Precheck {
    pub command: String,
    #[serde(default = "default_precheck_timeout")]
    pub timeout_secs: u64,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Trigger {
    Clock {
        at: i64,
        repeat: Repeat,
    },
    After {
        parent: String,
        on: Condition,
    },
    Interval {
        minutes: u32,
        anchor: i64,
    },
    Cron {
        expr: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        tz: Option<String>,
    },
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Condition {
    Success,
    Failure,
    Always,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WhenBusy {
    #[default]
    Queue,
    Skip,
    Reject,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "RoutineDefinition"))]
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Definition {
    pub name: String,
    #[serde(alias = "project")]
    pub space_id: String,
    pub options: Options,
    pub prompt: String,
    #[serde(rename = "sessionId", alias = "thread")]
    pub thread_id: Option<String>,
    pub trigger: Trigger,
    #[serde(default)]
    pub when_busy: WhenBusy,
    pub artifact_ref: Option<Reference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub purpose: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub precheck: Option<Precheck>,
}
pub struct Dispatch {
    pub routine: String,
    pub org: String,
    pub spec: Definition,
    pub turn: Turn,
}

pub(crate) const LIST: &str = "SELECT r.id,r.definition,r.enabled,r.next_at,(SELECT json_object('state',state,'reason',CASE WHEN detail='target_busy' THEN detail END,'detail',detail,'sessionId',thread_id,'at',due) FROM routine_runs WHERE routine_id=r.id ORDER BY rowid DESC LIMIT 1) FROM routines r WHERE r.org=? ORDER BY json_extract(r.definition,'$.name'),r.id";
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
pub fn next_interval(anchor: i64, minutes: u32, now: i64) -> i64 {
    let step = (minutes.max(5) as i64) * 60;
    if anchor > now {
        anchor
    } else {
        anchor + (((now - anchor) / step) + 1) * step
    }
}
fn parse_cron_num(raw: &str, min: u32, max: u32, wrap_seven: bool) -> Result<u32> {
    let mut n: u32 = raw
        .trim()
        .parse()
        .map_err(|_| format!("Invalid cron number: {raw}"))?;
    if wrap_seven && n == 7 {
        n = 0;
    }
    let effective_min = if wrap_seven { 0 } else { min };
    if n < effective_min || n > max {
        return Err(format!("Cron value {raw} is out of range ({min}..={max})."));
    }
    Ok(n)
}
fn parse_cron_field(
    field: &str,
    min: u32,
    max: u32,
    wrap_seven: bool,
) -> Result<(bool, Vec<bool>)> {
    let trimmed = field.trim();
    if trimmed == "*" {
        return Ok((true, vec![true; max as usize + 1]));
    }
    let mut allowed = vec![false; max as usize + 1];
    for part in trimmed.split(',') {
        let (range_raw, step) = match part.split_once('/') {
            Some((lhs, rhs)) => {
                let s: u32 = rhs
                    .trim()
                    .parse()
                    .map_err(|_| format!("Invalid cron step: {rhs}"))?;
                if s == 0 {
                    return Err("Cron step must be at least 1.".into());
                }
                (lhs.trim(), s)
            }
            None => (part.trim(), 1),
        };
        if range_raw == "*" {
            let start = if wrap_seven { 0 } else { min };
            let end = if wrap_seven { 6 } else { max };
            for v in (start..=end).step_by(step as usize) {
                allowed[v as usize] = true;
            }
        } else if let Some((a_raw, b_raw)) = range_raw.split_once('-') {
            let a = parse_cron_num(a_raw, min, max, wrap_seven)?;
            let b = parse_cron_num(b_raw, min, max, wrap_seven)?;
            let end = if wrap_seven && b == 0 { 6 } else { b };
            if a > end {
                return Err(format!("Invalid cron range: {range_raw}"));
            }
            for v in (a..=end).step_by(step as usize) {
                allowed[v as usize] = true;
            }
        } else {
            let a = parse_cron_num(range_raw, min, max, wrap_seven)?;
            if part.contains('/') {
                let end = if wrap_seven { 6 } else { max };
                for v in (a..=end).step_by(step as usize) {
                    allowed[v as usize] = true;
                }
            } else {
                let idx = if wrap_seven && a == 7 { 0 } else { a };
                allowed[idx as usize] = true;
            }
        }
    }
    if !allowed.iter().any(|&v| v) {
        return Err(format!("Empty cron field: {field}"));
    }
    Ok((false, allowed))
}
pub fn next_cron_after(expr: &str, tz: Option<&str>, now: i64) -> Result<i64> {
    let fields: Vec<&str> = expr.split_whitespace().collect();
    if fields.len() != 5 {
        return Err("Cron expression must have 5 fields (min hour dom month dow).".into());
    }
    let use_utc = match tz.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("local") => false,
        Some("UTC") => true,
        Some(_) => return Err("Cron timezone must be local or UTC.".into()),
    };
    let (_, mins) = parse_cron_field(fields[0], 0, 59, false)?;
    let (_, hours) = parse_cron_field(fields[1], 0, 23, false)?;
    let (dom_wild, doms) = parse_cron_field(fields[2], 1, 31, false)?;
    let (_, months) = parse_cron_field(fields[3], 1, 12, false)?;
    let (dow_wild, dows) = parse_cron_field(fields[4], 0, 7, true)?;

    let mut ts = ((now.div_euclid(60)) + 1) * 60;
    for _ in 0..527_040 {
        let (minute, hour, dom, month, dow) = if use_utc {
            let Some(dt) = Utc.timestamp_opt(ts, 0).single() else {
                ts += 60;
                continue;
            };
            (
                dt.minute() as usize,
                dt.hour() as usize,
                dt.day() as usize,
                dt.month() as usize,
                dt.weekday().num_days_from_sunday() as usize,
            )
        } else {
            let Some(dt) = Local.timestamp_opt(ts, 0).single() else {
                ts += 60;
                continue;
            };
            (
                dt.minute() as usize,
                dt.hour() as usize,
                dt.day() as usize,
                dt.month() as usize,
                dt.weekday().num_days_from_sunday() as usize,
            )
        };
        let day_match = if !dom_wild && !dow_wild {
            doms[dom] || dows[dow]
        } else {
            doms[dom] && dows[dow]
        };
        if mins[minute] && hours[hour] && months[month] && day_match {
            return Ok(ts);
        }
        ts += 60;
    }
    Err("Cron expression does not match any time within 366 days.".into())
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
            params![spec.space_id, org, spec.thread_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !scoped {
        return Err("Choose a project in this organization.".into());
    }
    if let Some(thread) = &spec.thread_id {
        let valid: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM threads WHERE id=? AND space_id=?)",
                params![thread, spec.space_id],
                |r| r.get(0),
            )
            .map_err(err)?;
        if !valid {
            return Err("Choose a conversation in this project.".into());
        }
    }
    if let Some(reference) = &spec.artifact_ref {
        if reference.org != org
            || reference
                .project_id
                .as_deref()
                .is_some_and(|p| p != spec.space_id)
        {
            return Err("Choose an artifact in this routine's scope.".into());
        }
    }
    if let Some(precheck) = &spec.precheck {
        let trimmed = precheck.command.trim();
        if trimmed.is_empty()
            || precheck.command.chars().count() > 1000
            || !(1..=30).contains(&precheck.timeout_secs)
        {
            return Err("Precheck command must be 1..=1000 chars with timeoutSecs 1..=30.".into());
        }
    }
    match &spec.trigger {
        Trigger::Clock { at, .. } => {
            Local
                .timestamp_opt(*at, 0)
                .single()
                .ok_or("Invalid schedule time.")?;
        }
        Trigger::Interval { minutes, anchor } => {
            if !(5..=10_080).contains(minutes) {
                return Err("Interval trigger must be between 5 and 10080 minutes.".into());
            }
            Local
                .timestamp_opt(*anchor, 0)
                .single()
                .ok_or("Invalid interval anchor time.")?;
        }
        Trigger::Cron { expr, tz } => {
            next_cron_after(expr, tz.as_deref(), Local::now().timestamp())?;
        }
        Trigger::After { parent, .. } => {
            let valid: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM routines WHERE id=? AND org=?)",
                    params![parent, org],
                    |r| r.get(0),
                )
                .map_err(err)?;
            let cycle:bool=db.query_row("WITH RECURSIVE chain(id) AS (VALUES(?1) UNION SELECT parent_id FROM routines JOIN chain USING(id) WHERE parent_id IS NOT NULL) SELECT EXISTS(SELECT 1 FROM chain WHERE id=?2)",params![parent,id],|r|r.get(0)).map_err(err)?;
            if !valid || cycle {
                return Err("Choose an existing parent routine without a dependency cycle.".into());
            }
        }
    }
    Ok(())
}
fn resume_time(spec: &Definition) -> Result<Option<i64>> {
    let now = Local::now().timestamp();
    match &spec.trigger {
        Trigger::Clock { at, repeat } => {
            if *at > now {
                return Ok(Some(*at));
            }
            advance(*at, *repeat, now)?
                .map(Some)
                .ok_or_else(|| "Choose a future time to restart this one-time routine.".into())
        }
        Trigger::Interval { minutes, anchor } => Ok(Some(next_interval(*anchor, *minutes, now))),
        Trigger::Cron { expr, tz } => next_cron_after(expr, tz.as_deref(), now).map(Some),
        Trigger::After { .. } => Ok(None),
    }
}

pub fn put(db: &Connection, id: &str, org: &str, spec: &Definition, enabled: bool) -> Result<()> {
    let (at, parent): (Option<i64>, Option<&str>) = match &spec.trigger {
        Trigger::Clock { at, .. } => (Some(*at), None),
        Trigger::Interval { minutes, anchor } => (
            Some(if *anchor > 0 {
                *anchor
            } else {
                Local::now().timestamp() + (*minutes as i64) * 60
            }),
            None,
        ),
        Trigger::Cron { expr, tz } => (
            Some(next_cron_after(
                expr,
                tz.as_deref(),
                Local::now().timestamp(),
            )?),
            None,
        ),
        Trigger::After { parent, .. } => (None, Some(parent.as_str())),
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
    let changed=db.execute("INSERT INTO routines(id,org,definition,enabled,next_at,parent_id) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET definition=excluded.definition,enabled=excluded.enabled,next_at=CASE WHEN routines.enabled=0 AND excluded.enabled=1 THEN excluded.next_at WHEN json_extract(routines.definition,'$.trigger') = json_extract(excluded.definition,'$.trigger') THEN routines.next_at ELSE excluded.next_at END,parent_id=excluded.parent_id WHERE routines.org=excluded.org",params![id,org,serde_json::to_string(spec).map_err(err)?,enabled,at,parent]).map_err(err)?;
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
                    "SELECT json_extract(definition,'$.spaceId') FROM routines WHERE id=? AND org=?",
                    params![id, org],
                    |r| r.get(0),
                )
                .optional()
                .map_err(err)?;
            let Some(project) = existing else {
                return Err("Routine is unavailable.".into());
            };
            if project != spec.space_id {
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
    let busy:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM routines WHERE parent_id=?1) OR EXISTS(SELECT 1 FROM routine_runs WHERE routine_id=?1 AND state='running')",[id],|r|r.get(0)).map_err(err)?;
    if busy {
        return Err("실행 중이거나 연결된 하위 루틴이 있습니다.".into());
    }
    tx.execute("DELETE FROM routine_runs WHERE routine_id=? AND EXISTS(SELECT 1 FROM routines WHERE id=? AND org=?)",params![id,id,org]).map_err(err)?;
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
        tx.execute("UPDATE routine_runs SET state='cancelled',detail='Routine paused before dispatch' WHERE routine_id=? AND state='ready'",[id]).map_err(err)?;
    }
    tx.commit().map_err(err)
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineRow {
    id: String,
    spec: Value,
    enabled: bool,
    next_at: Option<i64>,
    last: Option<RoutineRunStatus>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RoutineRunStatus {
    state: String,
    reason: Option<String>,
    detail: Option<String>,
    #[serde(rename = "sessionId")]
    thread_id: Option<String>,
    at: i64,
}

#[cfg(test)]
pub fn list(db: &Connection, org: &str) -> Result<Value> {
    serde_json::to_value(list_data(db, org)?).map_err(err)
}

pub fn list_data(db: &Connection, org: &str) -> Result<Vec<RoutineRow>> {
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
        out.push(RoutineRow {
            id,
            spec: serde_json::from_str(&spec).map_err(err)?,
            enabled,
            next_at: next,
            last: last
                .map(|value| serde_json::from_str(&value))
                .transpose()
                .map_err(err)?,
        });
    }
    Ok(out)
}
fn enqueue(db: &Connection, id: &str, cause: &str, time: i64) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO routine_runs(id,routine_id,cause,due,state) VALUES(?,?,?,?,'ready')",
        params![Uuid::new_v4().to_string(), id, cause, time],
    )
    .map_err(err)?;
    Ok(())
}
fn folder_busy(db: &Connection, project: &str) -> Result<bool> {
    db.query_row("WITH peers AS (
        SELECT t.id FROM spaces p JOIN spaces s ON s.id=p.id OR (p.path<>'' AND s.path=p.path)
        JOIN threads t ON t.space_id=s.id WHERE p.id=?1
    )
    SELECT EXISTS(SELECT 1 FROM run_jobs WHERE thread_id IN peers AND state IN ('queued','running'))
    OR EXISTS(SELECT 1 FROM deliveries WHERE thread_id IN peers AND state='submitted')
    OR EXISTS(SELECT 1 FROM routine_runs WHERE thread_id IN peers AND state='submitted')
    OR EXISTS(SELECT 1 FROM background_commands WHERE thread_id IN peers AND state IN ('starting','running'))",[project],|r|r.get(0)).map_err(err)
}
pub(crate) fn agent_settled(db: &Connection, thread: &str) -> Result<bool> {
    let busy:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM deliveries WHERE thread_id=?1 AND state='submitted')
        OR EXISTS(SELECT 1 FROM thread_decisions WHERE thread_id=?1 AND state='pending')
        OR EXISTS(SELECT 1 FROM followups WHERE thread_id=?1 AND state IN ('ready','running','sending','held'))
        OR EXISTS(SELECT 1 FROM conversation_mail WHERE target_thread_id=?1 AND state IN ('queued','dispatching'))",[thread],|r|r.get(0)).map_err(err)?;
    if busy {
        return Ok(false);
    }
    for (table, sql) in [
        (
            "run_jobs",
            "SELECT EXISTS(SELECT 1 FROM run_jobs WHERE thread_id=? AND state IN ('queued','running','waiting'))",
        ),
        (
            "tickets",
            "SELECT EXISTS(SELECT 1 FROM tickets WHERE thread_id=? AND state='pending' AND expires>unixepoch())",
        ),
        (
            "routine_runs",
            "SELECT EXISTS(SELECT 1 FROM routine_runs WHERE thread_id=? AND state IN ('submitted','waiting'))",
        ),
    ] {
        let installed: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?) WHERE name='thread_id')",
                [table],
                |r| r.get(0),
            )
            .map_err(err)?;
        if installed
            && db
                .query_row(sql, [thread], |r| r.get::<_, bool>(0))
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

pub(super) const INACTIVE_TARGET: &str = "Routine project or conversation is no longer active.";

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
        match spec.trigger {
            Trigger::Clock { at: anchor, repeat } => {
                enqueue(&tx, &id, &format!("clock:{at}"), at)?;
                let next = advance(anchor, repeat, now)?;
                tx.execute(
                    "UPDATE routines SET next_at=?1,enabled=(?1 IS NOT NULL) WHERE id=?2",
                    params![next, id],
                )
                .map_err(err)?;
            }
            Trigger::Interval { minutes, anchor } => {
                enqueue(&tx, &id, &format!("interval:{at}"), at)?;
                let next = Some(next_interval(anchor, minutes, now.max(at)));
                tx.execute(
                    "UPDATE routines SET next_at=?1,enabled=1 WHERE id=?2",
                    params![next, id],
                )
                .map_err(err)?;
            }
            Trigger::Cron { expr, tz } => {
                enqueue(&tx, &id, &format!("cron:{at}"), at)?;
                let next = Some(next_cron_after(&expr, tz.as_deref(), now.max(at))?);
                tx.execute(
                    "UPDATE routines SET next_at=?1,enabled=1 WHERE id=?2",
                    params![next, id],
                )
                .map_err(err)?;
            }
            Trigger::After { .. } => {}
        }
    }
    let ready = tx
        .prepare(
            "SELECT q.id,q.routine_id,r.org,r.definition,parent.thread_id FROM routine_runs q
        JOIN routines r ON r.id=q.routine_id LEFT JOIN routine_runs parent ON parent.id=q.cause
        WHERE q.state='ready' ORDER BY q.due,q.rowid",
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
        let missing = tx
            .execute(
                "UPDATE routine_runs SET state='failed',detail=?1,thread_id=NULL
             WHERE id=?2 AND ?3 IS NOT NULL AND NOT EXISTS(SELECT 1 FROM threads WHERE id=?3)",
                params![INACTIVE_TARGET, request, spec.thread_id],
            )
            .map_err(err)?;
        if missing != 0 {
            schedule_dependents(&tx, &request, "failure", now)?;
            changed.push(BusyOutcome {
                routine,
                status: "failed",
                reason: "target_missing",
            });
            continue;
        }
        if spec.thread_id.is_none() && folder_busy(&tx, &spec.space_id)? {
            tx.execute(
                "UPDATE routine_runs SET detail='target_busy' WHERE id=?",
                [&request],
            )
            .map_err(err)?;
            continue;
        }
        let settled = |id: &str| agent_settled(&tx, id);
        let parent = parent.filter(|id| Some(id) != spec.thread_id.as_ref());
        if spec.thread_id.as_deref().map(settled).transpose()? == Some(false)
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
                "UPDATE routine_runs SET state=?,detail=?,thread_id=? WHERE id=?",
                params![outcome.status, outcome.reason, spec.thread_id, request],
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
        let thread = if let Some(id) = &spec.thread_id {
            id.clone()
        } else {
            let id = Uuid::new_v4().simple().to_string();
            tx.execute(
                "INSERT INTO threads(id,space_id,title) VALUES(?,?,?)",
                params![id, spec.space_id, spec.name],
            )
            .map_err(err)?;
            id
        };
        tx.execute(
            "UPDATE routine_runs SET state='submitted',detail=NULL,thread_id=? WHERE id=?",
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
    let changed=db.execute("UPDATE routine_runs SET state=?,detail=? WHERE id=? AND state IN ('submitted','waiting')",params![state,detail,request]).map_err(err)?;
    if changed == 0 || !matches!(state, "succeeded" | "failed" | "cancelled") {
        return Ok(());
    }
    let condition = if state == "succeeded" {
        "success"
    } else {
        "failure"
    };
    schedule_dependents(db, request, condition, at)
}

fn schedule_dependents(db: &Connection, request: &str, condition: &str, at: i64) -> Result<()> {
    let mut q=db.prepare("SELECT id FROM routines WHERE parent_id=(SELECT routine_id AS routine FROM routine_runs WHERE id=?) AND enabled=1 AND json_extract(definition,'$.trigger.on') IN (?, 'always')").map_err(err)?;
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
pub fn skip_precheck(db: &mut Connection, request: &str, detail: &str) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute(
        "UPDATE routine_runs SET state='skipped_precheck', detail=?1 WHERE id=?2 AND state IN ('submitted','waiting')",
        params![detail, request],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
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
            SELECT id,id,thread_id FROM routine_runs WHERE state IN ('submitted','waiting')
            UNION SELECT p.root,s.target,p.thread FROM paths p JOIN runner_switches s ON s.source=p.request AND s.thread_id=p.thread
            UNION SELECT p.root,w.job_id,p.thread FROM paths p JOIN wait_roots w ON w.root=p.request
            UNION SELECT p.root,r.target,p.thread FROM paths p JOIN restart_resume_links r ON r.root=p.request AND r.thread_id=p.thread
        ), latest(root,job) AS (
            SELECT p.root,max(j.rowid) FROM paths p LEFT JOIN run_jobs j ON j.id=p.request AND j.thread_id=p.thread GROUP BY p.root
        )
        SELECT l.root,j.state,
           (SELECT f.state FROM paths p JOIN followups f ON f.thread_id=p.thread AND
              (f.request=p.request OR f.id=(SELECT followup_id FROM wait_resumes WHERE job_id=p.request))
             WHERE p.root=l.root AND (f.state<>'failed' OR p.request=j.id OR NOT EXISTS(SELECT 1 FROM run_jobs WHERE id=p.request))
             ORDER BY f.state='failed',f.id DESC LIMIT 1)
          FROM latest l LEFT JOIN run_jobs j ON j.rowid=l.job"
    } else if has_jobs {
        "SELECT q.id,j.state,NULL FROM routine_runs q LEFT JOIN run_jobs j ON j.id=q.id WHERE q.state IN ('submitted','waiting')"
    } else {
        "SELECT id,NULL,NULL FROM routine_runs WHERE state IN ('submitted','waiting')"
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
                tx.execute("UPDATE routine_runs SET state='waiting' WHERE id=?", [id])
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
    db.query_row("SELECT min(at) FROM (SELECT min(next_at) AS at FROM routines WHERE enabled=1 UNION ALL SELECT min(CASE WHEN state='ready' AND coalesce(detail,'')!='target_busy' THEN ?1 ELSE ?1+5 END) FROM routine_runs WHERE state IN ('ready','submitted','waiting'))",[now],|r|r.get(0)).map_err(err)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
pub struct WeeklyMemoryCandidate {
    org_scope: String,
    project: String,
    scope_kind: String,
    kind: String,
    pattern: String,
    example: String,
    state: CandidateState,
    promoted_from_ids: Vec<i64>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum CandidateState {
    Candidate,
}

pub fn promote(
    db: &mut Connection,
    org: &str,
    project: &str,
    now: i64,
) -> Result<Vec<WeeklyMemoryCandidate>> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let allowed:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND org=? AND kind='project' AND connected=1)",params![project,org],|r|r.get(0)).map_err(err)?;
    if !allowed {
        return Err("Choose a project in this organization.".into());
    }
    tx.execute(
        "DELETE FROM weekly_memory_candidates WHERE org_scope=? AND project_id=?",
        params![org, project],
    )
    .map_err(err)?;
    tx.execute("INSERT INTO weekly_memory_candidates(org_scope,project_id,scope_kind,kind,pattern,example,promoted_from_ids)
        SELECT ?1,?2,m.scope_kind,CASE WHEN m.namespace='fact' THEN 'semantic' ELSE 'procedural' END,
            trim(substr(m.body,1,instr(m.body||char(10),char(10))-1)),max(m.body),json_group_array(m.id ORDER BY m.id)
        FROM automatic_run_records a JOIN memories m ON m.id=a.memory_id
        JOIN deliveries d ON d.request=a.request AND d.state='done'
        JOIN threads t ON t.id=d.thread_id AND t.space_id=m.space_id
        WHERE m.space_id=?2 AND coalesce(nullif(m.org,''),?1)=?1 AND m.scope_kind IN ('project','org')
          AND m.category='run' AND m.archived=0 AND m.namespace!='do_not' AND m.certainty='fact'
          AND a.created_at BETWEEN ?3-604800 AND ?3
        GROUP BY 3,4,5 HAVING count(*)>=2 AND length(trim(m.body))>0",params![org,project,now]).map_err(err)?;
    let rows = tx
        .prepare(
            "SELECT scope_kind,kind,pattern,example,promoted_from_ids FROM weekly_memory_candidates
        WHERE org_scope=? AND project_id=? AND pattern!='' ORDER BY scope_kind,kind,pattern",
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
        candidates.push(WeeklyMemoryCandidate {
            org_scope: org.into(),
            project: project.into(),
            scope_kind: scope,
            kind,
            pattern,
            example,
            state: CandidateState::Candidate,
            promoted_from_ids: serde_json::from_str(&ids).map_err(err)?,
        });
    }
    tx.commit().map_err(err)?;
    Ok(candidates)
}

#[cfg(test)]
pub(crate) use crate::workspace::legacy_baseline::jobs::routines as install;
