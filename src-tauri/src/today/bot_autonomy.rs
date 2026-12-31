use super::*;
use crate::language::words;
use crate::{
    organizations::project_git,
    profile::ProfileRoot,
    workspace::{
        self,
        model::{delegation, Turn},
        transitions::immediate,
        Options,
    },
};
use rusqlite::{Params, Transaction};
use std::path::Path;
#[path = "bot_design.rs"]
mod design;
#[path = "bot_receipts.rs"]
mod receipts;
#[path = "bot_results.rs"]
pub(crate) mod results;
#[cfg(test)]
#[path = "bot_autonomy_tests.rs"]
mod tests;

pub(super) enum Change {
    EnqueueDesign,
    EnqueueReport,
    EnqueueWork,
    Approve,
    StopQuiet,
    Block,
    Claim,
    Settle,
    MarkInterrupted,
    RecoverThread,
    Conclude,
    StopBot,
}

pub(crate) fn recover_report_thread(tx: &Transaction<'_>, thread: &str) -> Result<()> {
    set_state(tx, Change::RecoverThread, [thread])?;
    Ok(())
}

pub(super) fn set_state(tx: &Transaction<'_>, change: Change, args: impl Params) -> Result<usize> {
    let (sql, inserted) = match change {
        Change::EnqueueDesign => ("INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state,target_thread_id)
            SELECT ?1,?6,p.space_id AS space,t.parent_thread_id AS parent,c.space_id AS space,?2,?3,?4,'','ready',t.child_thread_id AS child FROM tasks t JOIN threads p ON p.id=t.parent_thread_id JOIN threads c ON c.id=t.child_thread_id WHERE t.child_thread_id=?5", true),
        Change::EnqueueReport => ("INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state,target_thread_id)
            VALUES(?1,?1,?2,?3,?4,?5,?6,?7,'','ready',?3)", true),
        Change::EnqueueWork => ("INSERT OR IGNORE INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state) VALUES(?,?,?,?,?,'work',?,?,?,?)", true),
        Change::Approve => ("UPDATE bot_auto SET state=?1 WHERE id=?2 AND bot_id=?3 AND state='gated'
            AND (?1='stopped' OR EXISTS(SELECT 1 FROM bot_config c LEFT JOIN bot_renderer_settings x ON x.bot_id=c.bot_id
                WHERE c.bot_id=?3 AND c.autonomous=1 AND coalesce(x.paused,0)=0))
            AND EXISTS(SELECT 1 FROM spaces s WHERE s.id=bot_auto.project_id AND s.org=?4 AND s.connected=1)
            AND (json_array_length(?5)=0 OR project_id IN (SELECT value FROM json_each(?5))) RETURNING id,parent_thread_id,state", false),
        Change::StopQuiet => ("UPDATE bot_auto SET state='stopped' WHERE state='ready' AND kind IN ('review','report')
            AND EXISTS(SELECT 1 FROM bot_renderer_settings WHERE bot_id=bot_auto.bot_id AND (paused=1 OR json_extract(meta,'$.autonomy')='quiet')) RETURNING id,parent_thread_id,state", false),
        Change::Block => ("UPDATE bot_auto SET state='blocked' WHERE id=? RETURNING id,parent_thread_id,state", false),
        Change::Claim => ("UPDATE bot_auto SET state='running',target_thread_id=? WHERE id=? RETURNING id,parent_thread_id,state", false),
        Change::Settle => ("UPDATE bot_auto SET state=? WHERE id=? AND state IN ('running','waiting') RETURNING id,parent_thread_id,state", false),
        Change::MarkInterrupted => ("UPDATE bot_auto SET state='uncertain' WHERE state='running' RETURNING id,parent_thread_id,state", false),
        Change::RecoverThread => ("UPDATE bot_auto SET state='uncertain' WHERE parent_thread_id=?1 AND state='running' AND id IN (
            SELECT d.request FROM deliveries d JOIN bot_report_batches b ON b.request_id=d.request
            WHERE d.thread_id=?1 AND d.state='submitted') RETURNING id,parent_thread_id,state", false),
        Change::Conclude => ("UPDATE bot_auto SET state=? WHERE id=? AND state='running' RETURNING id,parent_thread_id,state", false),
        Change::StopBot => ("UPDATE bot_auto SET state='stopped' WHERE bot_id=? AND state IN ('ready','gated') RETURNING id,parent_thread_id,state", false),
    };
    if inserted {
        return tx.execute(sql, args).map_err(err);
    }
    let rows = {
        let mut stmt = tx.prepare(sql).map_err(err)?;
        let rows = stmt
            .query_map(args, |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
    };
    for (id, parent, state) in &rows {
        if matches!(state.as_str(), "blocked" | "stopped" | "uncertain") {
            fallback_receipt(tx, id, parent)?;
        }
    }
    Ok(rows.len())
}

fn fallback_receipt(tx: &Transaction<'_>, id: &str, parent: &str) -> Result<()> {
    let items: Option<String> = tx
        .query_row(
            "SELECT items FROM bot_report_batches WHERE request_id=? AND message_id IS NULL",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let Some(items) = items else { return Ok(()) };
    let bodies = {
        let mut stmt = tx
            .prepare("SELECT cast(json_extract(value,'$.body') AS text) FROM json_each(?)")
            .map_err(err)?;
        let rows = stmt
            .query_map([items], |r| r.get::<_, Option<String>>(0))
            .map_err(err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
    };
    let bodies: Vec<_> = bodies.into_iter().flatten().collect();
    let body = (!bodies.is_empty()).then(|| bodies.join("\n\n"));
    let message = crate::workspace::messages::append_with(
        tx,
        parent,
        "system",
        body.as_deref(),
        Default::default(),
    )
    .map_err(err)?;
    tx.execute(
        "UPDATE bot_report_batches SET message_id=? WHERE request_id=?",
        params![message, id],
    )
    .map_err(err)?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn finished(
    db: &Transaction<'_>,
    parent: &str,
    child: &str,
    key: &str,
    prompt: &str,
    body: &str,
    status: &str,
    ended: Option<crate::workspace::cancel::RunEnd>,
) -> Result<bool> {
    if design::advance(db, parent, child, key, body, status, ended)? {
        return Ok(true);
    }
    let ctx:Option<(String,String,String,Option<String>)>=db.query_row("SELECT b.id,b.org,p.id,coalesce(a.phase,json_extract(r.settings,'$.tier'))
        FROM threads t JOIN spaces b ON b.id=t.space_id JOIN threads c ON c.id=?1 JOIN spaces p ON p.id=c.space_id
        LEFT JOIN thread_run_settings r ON r.thread_id=c.id LEFT JOIN bot_auto a ON a.id=?2
        WHERE t.id=?3 AND t.archived=0 AND b.kind='bot' AND b.connected=1 AND p.org=b.org AND p.connected=1
        AND NOT EXISTS(SELECT 1 FROM bot_flow_jobs WHERE request=?2)",params![child,key,parent],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(err)?;
    let Some((bot, org, project, tier)) = ctx else {
        return Ok(false);
    };
    if !covers(db, &bot, &org, &project)? || !delegation::is_task(db, child, key)? {
        return Ok(false);
    }
    if status == "done"
        && !db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_renderer_settings WHERE bot_id=? AND paused=1)",
                [&bot],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?
        && tier.as_deref() == Some("design")
        && !db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_design_reviews WHERE design_thread_id=?1 OR review_thread_id=?1)",
                [child],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?
    {
        design::start(db, parent, child, &project, prompt, body)?;
        return Ok(true);
    }
    let phase = tier.as_deref().unwrap_or_else(|| {
        let lower = prompt.to_lowercase();
        if words("design_requests")
            .iter()
            .any(|word| lower.contains(word))
        {
            "design"
        } else {
            "review"
        }
    });
    receipts::record(db, parent, child, key, status, phase, body)?;
    Ok(true)
}
pub fn provide(
    db: &Connection,
    thread: &str,
    request: &str,
    next: &Value,
) -> Result<Option<String>> {
    let record:Option<(String,String,String,String)>=db.query_row("SELECT a.bot_id AS bot,a.project_id AS project,a.phase,s.org FROM bot_auto a JOIN bot_config c ON c.bot_id=a.bot_id JOIN spaces s ON s.id=a.bot_id WHERE a.id=? AND a.parent_thread_id=? AND a.kind='review' AND a.state IN ('running','waiting') AND c.autonomous=1",params![request,thread],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(err)?;
    let Some((bot, prior_project, prior_phase, org)) = record else {
        return Ok(None);
    };
    let project = next["project"].as_str().unwrap_or(&prior_project);
    let phase = next["phase"].as_str().unwrap_or_default();
    let text = next["text"].as_str().unwrap_or_default().trim();
    let recommendation = next["recommendation"].as_str().unwrap_or_default().trim();
    let risk = next["risk"].as_str().unwrap_or_default();
    if !matches!(phase, "design" | "review" | "build")
        || !matches!(
            risk,
            "read" | "publish" | "merge" | "send" | "delete-outside"
        )
        || text.is_empty()
        || text.chars().count() > 16000
        || recommendation.is_empty()
        || recommendation.chars().count() > 1500
    {
        return Err("Review the proposed action, risk and recommendation.".into());
    }
    let project_ok:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND org=? AND kind='project' AND connected=1)",params![project,org],|r|r.get(0)).map_err(err)?;
    if !project_ok || !covers(db, &bot, &org, project)? {
        return Err("The proposed project is outside this bot's scope.".into());
    }
    let changes = project_git::named_changes(&next["changes"])?;
    if let Some(names) = &changes {
        project_git::check_changes(db, project, names)?;
    }
    let choose = phase == "build"
        && match &changes {
            Some(items) => !items.is_empty(),
            None => project_git::has_repository(db, project)?,
        };
    let selected = project_git::selection(db, project, thread, &next["feature"], choose)?;
    if selected["chooseFeature"] == true {
        return Err(selected.to_string());
    }
    let changes = if selected.is_null() {
        changes
            .map(|names| serde_json::to_string(&names))
            .transpose()
            .map_err(err)?
    } else {
        Some(serde_json::json!({"changes":changes,"selection":selected}).to_string())
    };
    let is_auto: bool = db
        .query_row(
            "SELECT coalesce(json_extract(x.meta,'$.autonomy'),CASE WHEN c.autonomous=1 THEN 'auto' ELSE 'suggest' END)='auto'
             FROM bot_config c LEFT JOIN bot_renderer_settings x ON x.bot_id=c.bot_id WHERE c.bot_id=?1",
            [&bot],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .unwrap_or(false);
    let risk_allowed = risk == "read" || may_skip_ask(db, thread, risk)?;
    let approval = (prior_phase == "design" && phase == "build" && !is_auto) || !risk_allowed;
    let state = if approval { "gated" } else { "ready" };
    let key = uuid::Uuid::new_v4().to_string();
    immediate(db, |tx| {
        set_state(
            tx,
            Change::EnqueueWork,
            params![
                key,
                format!("review:{request}"),
                bot,
                thread,
                project,
                phase,
                text,
                recommendation,
                state
            ],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO bot_auto_risk(job_id,category,design,changes) SELECT id,?,?,? FROM bot_auto WHERE origin=?",
            params![
                risk,
                prior_phase == "design" && phase == "build",
                changes,
                format!("review:{request}")
            ],
        )
        .map_err(err)?;
        Ok(())
    })?;
    let prefix = if approval {
        "Review this recommendation before proceeding"
    } else {
        "Continuing with this recommendation"
    };
    Ok(Some(format!("{prefix}: {recommendation}")))
}
pub fn gates(db: &Connection, org: &str, bot: &str) -> Result<Value> {
    let projects = definition(db, org, bot)?.projects;
    let mut q=db.prepare("SELECT a.id,a.phase,a.text,a.recommendation,coalesce(r.category,'unknown'),coalesce(r.design,0),s.name
        FROM bot_auto a JOIN spaces s ON s.id=a.project_id AND s.org=?2 AND s.connected=1
        LEFT JOIN bot_auto_risk r ON r.job_id=a.id WHERE a.bot_id=?1 AND a.state='gated'
        AND (json_array_length(?3)=0 OR a.project_id IN (SELECT value FROM json_each(?3))) ORDER BY a.rowid").map_err(err)?;
    let rows = q
        .query_map(params![bot, org, json!(projects).to_string()], |r| {
            Ok(json!({
                "id":r.get::<_,String>(0)?,
                "phase":r.get::<_,String>(1)?,
                "text":r.get::<_,String>(2)?,
                "recommendation":r.get::<_,String>(3)?,
                "risk":r.get::<_,String>(4)?,
                "design":r.get::<_,bool>(5)?,
                "project":r.get::<_,String>(6)?
            }))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    Ok(json!(rows))
}
pub fn approve(db: &Transaction<'_>, org: &str, bot: &str, id: &str, yes: bool) -> Result<()> {
    let projects = definition(db, org, bot)?.projects;
    let state = if yes { "ready" } else { "stopped" };
    let n = set_state(
        db,
        Change::Approve,
        params![state, id, bot, org, json!(projects).to_string()],
    )?;
    if n != 1 {
        return Err("The bot no longer has that recommendation pending.".into());
    }
    Ok(())
}
pub struct Job {
    pub kind: String,
    pub phase: String,
    pub turn: Turn,
    bot: String,
    org: String,
}
type Claimed = (
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
);
#[cfg(test)]
pub fn claim(db: &mut Connection) -> Result<Option<Job>> {
    claim_at(db, chrono::Utc::now().timestamp() + 5)
}
fn claim_at(db: &mut Connection, now: i64) -> Result<Option<Job>> {
    let preferences = Path::new(db.path().unwrap_or_default())
        .parent()
        .ok_or_else(|| "Missing local profile.".to_owned())
        .and_then(|root| {
            ProfileRoot(root.to_owned())
                .read("preferences")
                .map_err(err)
        })
        .map(|value| value.unwrap_or(Value::Null));
    let branches = receipts::ready_branches(db, now)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    set_state(&tx, Change::StopQuiet, [])?;
    receipts::flush(&tx, now, &preferences, &branches)?;
    let row:Option<Claimed>=tx.query_row("SELECT a.id,a.bot_id,a.parent_thread_id,a.project_id,a.text,a.kind,s.org,a.phase FROM bot_auto a LEFT JOIN bot_config c ON c.bot_id=a.bot_id JOIN spaces s ON s.id=a.bot_id JOIN spaces p ON p.id=a.project_id
        LEFT JOIN bot_renderer_settings x ON x.bot_id=a.bot_id
        WHERE a.state='ready' AND s.connected=1 AND p.connected=1 AND p.org=s.org AND coalesce(x.paused,0)=0
        AND (a.kind IN ('check','fix','report') OR c.autonomous=1)
        AND (a.kind NOT IN ('check','fix') OR EXISTS(SELECT 1 FROM tasks WHERE child_thread_id=a.target_thread_id AND state='ready'))
        AND (a.kind NOT IN ('report','review') OR coalesce(json_extract(x.meta,'$.autonomy'),'suggest')<>'quiet')
        AND (a.kind<>'work' OR (SELECT count(*) FROM tasks t JOIN threads p ON p.id=t.parent_thread_id WHERE p.space_id=a.bot_id AND t.state='ready')<3) ORDER BY a.rowid LIMIT 1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?))).optional().map_err(err)?;
    let Some((id, bot, parent, project, text, kind, org, phase)) = row else {
        tx.commit().map_err(err)?;
        return Ok(None);
    };
    if !covers(&tx, &bot, &org, &project)?
        || crate::today::dialogue::privacy_preferences(
            preferences.as_ref().map_err(Clone::clone)?,
            &org,
        )?
        .contains(&bot)
    {
        set_state(&tx, Change::Block, [&id])?;
        if matches!(kind.as_str(), "check" | "fix") {
            let child: String = tx
                .query_row(
                    "SELECT target_thread_id AS target FROM bot_auto WHERE id=?",
                    [&id],
                    |r| r.get(0),
                )
                .map_err(err)?;
            delegation::report_in_tx(
                &tx,
                &child,
                &id,
                "The project is outside this bot's scope.",
                "failed",
                None,
            )?;
        }
        tx.commit().map_err(err)?;
        return Ok(None);
    }
    let target = if kind != "work" {
        tx.query_row(
            "SELECT coalesce(target_thread_id,parent_thread_id) FROM bot_auto WHERE id=?",
            [&id],
            |r| r.get::<_, String>(0),
        )
        .map_err(err)?
    } else {
        match delegation::create_in_tx(&tx, &parent, &project, &text, &id) {
            Ok(created) => created["id"]
                .as_str()
                .ok_or("Missing delegated conversation")?
                .to_owned(),
            Err(e) => {
                set_state(&tx, Change::Block, [&id])?;
                crate::workspace::messages::append_error(&tx, &parent, &e).map_err(err)?;
                tx.commit().map_err(err)?;
                return Ok(None);
            }
        }
    };
    set_state(&tx, Change::Claim, params![target, id])?;
    tx.commit().map_err(err)?;
    Ok(Some(Job {
        bot,
        org,
        kind,
        phase,
        turn: Turn {
            id: target,
            text,
            request: id,
        },
    }))
}
pub fn settle(db: &Transaction<'_>, root: &str, status: &str, waiting: bool) -> Result<()> {
    let state = if waiting {
        "waiting"
    } else if status == "done" {
        "done"
    } else {
        "blocked"
    };
    set_state(db, Change::Settle, params![state, root])?;
    Ok(())
}
pub fn advance(
    app: &tauri::AppHandle,
    root: &Path,
    db: &mut Connection,
    first: bool,
) -> Result<Option<i64>> {
    use tauri::Emitter;
    let Some(start) = begin_at(root, db, first, chrono::Utc::now().timestamp())? else {
        return receipts::next(db);
    };
    let app = app.clone();
    let root = root.to_owned();
    let _ = app.emit("t2e:jobs", ());
    std::thread::spawn(move || {
        let Start { job, options } = start;
        let outcome = options.and_then(|o| {
            workspace::run_locally(
                &app,
                &root,
                &job.turn,
                o,
                matches!(job.kind.as_str(), "work" | "check" | "fix"),
            )
        });
        if let Ok(db) = workspace::model::database(&root) {
            let _ = conclude(&db, &job, outcome);
        }
        let _ = app.emit("t2e:jobs", ());
        crate::routines::start(&app, &root);
    });
    Ok(Some(chrono::Utc::now().timestamp()))
}
pub struct Start {
    pub job: Job,
    pub options: Result<Options>,
}
pub fn dispatch(
    root: &Path,
    db: &mut Connection,
    first: bool,
    run: impl FnOnce(&Turn, Options, bool) -> Result<()>,
) -> Result<Option<i64>> {
    let Some(Start { job, options }) = begin(root, db, first)? else {
        return Ok(None);
    };
    let outcome = options.and_then(|o| {
        run(
            &job.turn,
            o,
            matches!(job.kind.as_str(), "work" | "check" | "fix"),
        )
    });
    conclude(db, &job, outcome)?;
    Ok(Some(chrono::Utc::now().timestamp()))
}
fn begin(root: &Path, db: &mut Connection, first: bool) -> Result<Option<Start>> {
    begin_at(root, db, first, chrono::Utc::now().timestamp() + 5)
}
fn begin_at(root: &Path, db: &mut Connection, first: bool, now: i64) -> Result<Option<Start>> {
    if first {
        immediate(db, |tx| set_state(tx, Change::MarkInterrupted, []))?;
    }
    let Some(mut job) = claim_at(db, now)? else {
        return Ok(None);
    };
    let options = (|| -> Result<Options> {
        let tier = if matches!(job.kind.as_str(), "review" | "report") {
            "lead"
        } else if ["design", "review", "build"].contains(&job.phase.as_str()) {
            job.phase.as_str()
        } else {
            "build"
        };
        if job.kind == "work" && tier == "build" {
            let named: Option<String> = db
                .query_row(
                    "SELECT changes FROM bot_auto_risk WHERE job_id=?1",
                    [&job.turn.request],
                    |r| r.get(0),
                )
                .optional()
                .map_err(err)?
                .flatten();
            let raw: Value = named
                .map(|s| serde_json::from_str(&s))
                .transpose()
                .map_err(err)?
                .unwrap_or_default();
            let list = if raw.is_object() {
                &raw["changes"]
            } else {
                &raw
            };
            let named = project_git::named_changes(list)?;
            project_git::bind_feature(
                root,
                db,
                &job.turn.id,
                &raw["selection"],
                named.as_ref().is_none_or(|v| !v.is_empty()),
            )?;
            if let Some(info) =
                project_git::apply_changes(root, db, &job.turn.id, named.as_deref())?
            {
                let merge_allowed = allowed_actions(db, &job.turn.id)
                    .map(|actions| actions.iter().any(|kind| kind == "merge"))
                    .unwrap_or(false);
                job.turn.text = format!(
                    "{}\n\n{}",
                    job.turn.text,
                    project_git::worktree_instruction_with_merge(&info, merge_allowed)
                );
            }
        }
        bot_options(root, db, &job.org, &job.bot, tier)
    })();
    Ok(Some(Start { job, options }))
}
pub(crate) fn bot_options(
    root: &Path,
    db: &Connection,
    org: &str,
    bot: &str,
    tier: &str,
) -> Result<Options> {
    let d = definition(db, org, bot)?;
    let runner = d
        .runner
        .map(|r| json!(r))
        .or_else(|| {
            ProfileRoot(root.to_owned())
                .read("onboarding")
                .ok()
                .flatten()
                .and_then(|v| v.get("runner").cloned())
        })
        .ok_or("Connect an AI before starting the next bot task.")?;
    serde_json::from_value::<Options>(json!({"runner":runner,"model":"","effort":null}))
        .map(|options| options.in_preset_of(root, bot).with_tier(root, tier))
        .map_err(err)
}

pub(crate) fn review_reply_options(db: &Connection, parent: &str) -> Result<Options> {
    let missing = crate::language::Language::for_database(db).text(
        "Choose a runner in the chat first.",
        "먼저 대화에서 실행기를 선택해 주세요.",
    );
    let (bot, org) = calls::this_bot(db, parent)?.ok_or(missing)?;
    let choosing: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks t JOIN bot_design_reviews r ON r.design_thread_id=t.child_thread_id
        WHERE t.parent_thread_id=? AND r.state IN ('unclear','decide'))",
            [parent],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !choosing {
        return Err(missing.into());
    }
    let root = db
        .path()
        .and_then(|p| Path::new(p).parent())
        .ok_or(missing)?;
    bot_options(root, db, &org, &bot, "lead")
}

pub fn conclude(db: &Connection, job: &Job, outcome: Result<()>) -> Result<()> {
    let ended = crate::workspace::cancel::take_end();
    let tx = workspace::model::completion_transaction(db, workspace::model::Saving::BotResult)?;
    let db = &tx;
    let delivered: Option<String> = db
        .query_row(
            "SELECT state FROM deliveries WHERE request=?",
            [&job.turn.request],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let state = if delivered.as_deref() == Some("done") {
        "done"
    } else if outcome.is_err() {
        "blocked"
    } else {
        "waiting"
    };
    set_state(db, Change::Conclude, params![state, job.turn.request])?;
    if let Some(e) = outcome
        .err()
        .filter(|_| delivered.is_none() && !matches!(job.kind.as_str(), "report" | "review"))
    {
        crate::workspace::messages::append_error(db, &job.turn.id, &e).map_err(err)?;
        delegation::report_ended_in_tx(
            db,
            &job.turn.id,
            &job.turn.request,
            &e,
            "failed",
            None,
            ended,
        )?;
    }
    tx.commit().map_err(err)
}

#[cfg(test)]
pub(crate) use crate::workspace::legacy_baseline::today::autonomy as install;
