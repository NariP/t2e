use super::*;
use crate::{
    organizations::project_git,
    profile::ProfileRoot,
    workspace::{
        self,
        model::{delegation, Turn},
        Options,
    },
};
use std::path::Path;
#[cfg(test)]
#[path = "bot_autonomy_tests.rs"]
mod tests;
pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS bot_auto(id TEXT PRIMARY KEY,origin TEXT UNIQUE NOT NULL,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,parent TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,project TEXT NOT NULL REFERENCES spaces(id),kind TEXT NOT NULL,phase TEXT NOT NULL,text TEXT NOT NULL,recommendation TEXT NOT NULL,state TEXT NOT NULL,target TEXT REFERENCES threads(id) ON DELETE CASCADE);CREATE INDEX IF NOT EXISTS bot_auto_due ON bot_auto(state);CREATE TABLE IF NOT EXISTS bot_auto_risk(job TEXT PRIMARY KEY REFERENCES bot_auto(id) ON DELETE CASCADE,category TEXT NOT NULL,design INTEGER NOT NULL);";
pub fn finished(
    db: &Connection,
    parent: &str,
    child: &str,
    key: &str,
    prompt: &str,
    status: &str,
) -> Result<()> {
    if status != "done" {
        return Ok(());
    }
    let ctx:Option<(String,String)>=db.query_row("SELECT s.id,t.space FROM threads b JOIN spaces s ON s.id=b.space JOIN bot_config c ON c.bot=s.id JOIN threads t ON t.id=? JOIN spaces p ON p.id=t.space WHERE b.id=? AND s.kind='bot' AND c.autonomous=1 AND p.org=s.org AND p.connected=1",params![child,parent],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(err)?;
    let Some((bot, project)) = ctx else {
        return Ok(());
    };
    let prior: Option<String> = db
        .query_row("SELECT phase FROM bot_auto WHERE id=?", [key], |r| r.get(0))
        .optional()
        .map_err(err)?;
    let lower = prompt.to_lowercase();
    let phase = prior.unwrap_or_else(|| {
        if lower.contains("design") || prompt.contains("설계") {
            "design".into()
        } else {
            "review".into()
        }
    });
    db.execute("INSERT OR IGNORE INTO bot_auto(id,origin,bot,parent,project,kind,phase,text,recommendation,state,target)VALUES(?,?,?,?,?,'review',?,'Choose the next useful step for this completed task. Use the latest completion report. Call the bot_next tool with phase=design/review/build, text, recommendation and risk=read/publish/merge/send/delete-outside. Pick your recommendation when safe. If no further work is needed, report completion in plain text.','','ready',?)",params![uuid::Uuid::new_v4().to_string(),format!("completed:{key}"),bot,parent,project,phase,parent]).map_err(err)?;
    Ok(())
}
pub fn provide(
    db: &Connection,
    thread: &str,
    request: &str,
    next: &Value,
) -> Result<Option<String>> {
    let record:Option<(String,String,String,String)>=db.query_row("SELECT a.bot,a.project,a.phase,s.org FROM bot_auto a JOIN bot_config c ON c.bot=a.bot JOIN spaces s ON s.id=a.bot WHERE a.id=? AND a.parent=? AND a.kind='review' AND a.state IN ('running','waiting') AND c.autonomous=1",params![request,thread],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(err)?;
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
    let approval = prior_phase == "design" && phase == "build" || risk != "read";
    let state = if approval { "gated" } else { "ready" };
    let key = uuid::Uuid::new_v4().to_string();
    db.execute("INSERT OR IGNORE INTO bot_auto(id,origin,bot,parent,project,kind,phase,text,recommendation,state) VALUES(?,?,?,?,?,'work',?,?,?,?)",params![key,format!("review:{request}"),bot,thread,project,phase,text,recommendation,state]).map_err(err)?;
    db.execute(
        "INSERT OR IGNORE INTO bot_auto_risk SELECT id,?,? FROM bot_auto WHERE origin=?",
        params![
            risk,
            prior_phase == "design" && phase == "build",
            format!("review:{request}")
        ],
    )
    .map_err(err)?;
    let prefix = if approval {
        "Review this recommendation before proceeding"
    } else {
        "Continuing with this recommendation"
    };
    Ok(Some(format!("{prefix}: {recommendation}")))
}
pub fn gates(db: &Connection, org: &str, bot: &str) -> Result<Value> {
    basic(db, org, bot)?;
    let mut q=db.prepare("SELECT a.id,a.phase,a.text,a.recommendation,coalesce(r.category,'unknown'),coalesce(r.design,0) FROM bot_auto a LEFT JOIN bot_auto_risk r ON r.job=a.id WHERE a.bot=? AND a.state='gated' ORDER BY a.rowid").map_err(err)?;
    let rows=q.query_map([bot],|r|Ok(json!({"id":r.get::<_,String>(0)?,"phase":r.get::<_,String>(1)?,"text":r.get::<_,String>(2)?,"recommendation":r.get::<_,String>(3)?,"risk":r.get::<_,String>(4)?,"design":r.get::<_,bool>(5)?}))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    Ok(json!(rows))
}
pub fn approve(db: &Connection, org: &str, bot: &str, id: &str, yes: bool) -> Result<()> {
    basic(db, org, bot)?;
    let n=db.execute("UPDATE bot_auto SET state=? WHERE id=? AND bot=? AND state='gated' AND EXISTS(SELECT 1 FROM bot_config WHERE bot=? AND autonomous=1)",params![if yes{"ready"}else{"stopped"},id,bot,bot]).map_err(err)?;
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
pub fn claim(db: &mut Connection) -> Result<Option<Job>> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let row:Option<Claimed>=tx.query_row("SELECT a.id,a.bot,a.parent,a.project,a.text,a.kind,s.org,a.phase FROM bot_auto a JOIN bot_config c ON c.bot=a.bot JOIN spaces s ON s.id=a.bot WHERE a.state='ready' AND c.autonomous=1 AND (a.kind='review' OR (SELECT count(*) FROM tasks t JOIN threads p ON p.id=t.parent WHERE p.space=a.bot AND t.state='ready')<3) ORDER BY a.rowid LIMIT 1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?))).optional().map_err(err)?;
    let Some((id, bot, parent, project, text, kind, org, phase)) = row else {
        return Ok(None);
    };
    let target = if kind == "review" {
        parent
    } else {
        match delegation::create(&tx, &parent, &project, &text, &id) {
            Ok(created) => created["id"]
                .as_str()
                .ok_or("Missing delegated conversation")?
                .to_owned(),
            Err(e) => {
                tx.execute("UPDATE bot_auto SET state='blocked' WHERE id=?", [&id])
                    .map_err(err)?;
                tx.execute(
                    "INSERT INTO messages(thread,role,body) VALUES(?,'error',?)",
                    params![parent, e],
                )
                .map_err(err)?;
                tx.commit().map_err(err)?;
                return Ok(None);
            }
        }
    };
    tx.execute(
        "UPDATE bot_auto SET state='running',target=? WHERE id=?",
        params![target, id],
    )
    .map_err(err)?;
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
pub fn settle(db: &Connection, root: &str, status: &str, waiting: bool) -> Result<()> {
    let state = if waiting {
        "waiting"
    } else if status == "done" {
        "done"
    } else {
        "blocked"
    };
    db.execute(
        "UPDATE bot_auto SET state=? WHERE id=? AND state IN ('running','waiting')",
        params![state, root],
    )
    .map_err(err)?;
    Ok(())
}
pub fn advance(
    app: &tauri::AppHandle,
    root: &Path,
    db: &mut Connection,
    first: bool,
) -> Result<Option<i64>> {
    use tauri::Emitter;
    let Some(start) = begin(root, db, first)? else {
        return Ok(None);
    };
    let app = app.clone();
    let root = root.to_owned();
    let _ = app.emit("t2e:jobs", ());
    std::thread::spawn(move || {
        let Start { job, options } = start;
        let outcome = options
            .and_then(|o| workspace::run_locally(&app, &root, &job.turn, o, job.kind == "work"));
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
    let outcome = options.and_then(|o| run(&job.turn, o, job.kind == "work"));
    conclude(db, &job, outcome)?;
    Ok(Some(chrono::Utc::now().timestamp()))
}
pub fn begin(root: &Path, db: &mut Connection, first: bool) -> Result<Option<Start>> {
    if first {
        db.execute(
            "UPDATE bot_auto SET state='uncertain' WHERE state='running'",
            [],
        )
        .map_err(err)?;
    }
    let Some(mut job) = claim(db)? else {
        return Ok(None);
    };
    let options = (|| -> Result<Options> {
        let tier = if job.kind == "review" {
            "lead"
        } else if ["design", "review", "build"].contains(&job.phase.as_str()) {
            job.phase.as_str()
        } else {
            "build"
        };
        if job.kind == "work" && tier == "build" {
            if let Some(info) = project_git::isolate_for_task(root, db, &job.turn.id)? {
                job.turn.text = format!(
                    "{}\n\n{}",
                    job.turn.text,
                    project_git::worktree_instruction(&info)
                );
            }
        }
        let d = definition(db, &job.org, &job.bot)?;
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
            .map(|options| options.with_tier(root, tier))
            .map_err(err)
    })();
    Ok(Some(Start { job, options }))
}
pub fn conclude(db: &Connection, job: &Job, outcome: Result<()>) -> Result<()> {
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
    db.execute(
        "UPDATE bot_auto SET state=? WHERE id=? AND state='running'",
        params![state, job.turn.request],
    )
    .map_err(err)?;
    if let Some(e) = outcome.err().filter(|_| delivered.is_none()) {
        db.execute(
            "INSERT INTO messages(thread,role,body)VALUES(?,'error',?)",
            params![job.turn.id, e],
        )
        .map_err(err)?;
        db.execute(
            "UPDATE tasks SET state='failed',finished=unixepoch() WHERE request=? AND state='ready'",
            [&job.turn.request],
        )
        .map_err(err)?;
    }
    Ok(())
}
