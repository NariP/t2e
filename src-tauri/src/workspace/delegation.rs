use super::{changed, error, required, rows, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS tasks(request TEXT PRIMARY KEY,parent TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,child TEXT UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,prompt TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'ready',finished INTEGER);
CREATE TABLE IF NOT EXISTS task_continuations(request TEXT PRIMARY KEY,child TEXT NOT NULL REFERENCES tasks(child) ON DELETE CASCADE,prompt TEXT NOT NULL,delivery TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS task_envelopes(child TEXT PRIMARY KEY REFERENCES tasks(child) ON DELETE CASCADE,grants TEXT NOT NULL DEFAULT '[]',refs TEXT NOT NULL DEFAULT '[]',updated INTEGER NOT NULL DEFAULT (unixepoch()));
CREATE INDEX IF NOT EXISTS task_continuations_child ON task_continuations(child);
CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(parent);CREATE INDEX IF NOT EXISTS tasks_finished ON tasks(state,finished);";
const ENDED: &str = "
CREATE TRIGGER IF NOT EXISTS task_ended AFTER UPDATE OF state ON tasks
WHEN NEW.state IN ('failed','cancelled') AND OLD.state<>NEW.state BEGIN
 UPDATE thread_decisions SET state='cancelled' WHERE thread=NEW.child AND state='pending';
 DELETE FROM bot_receipts WHERE child=NEW.child AND status='waiting';
END;
CREATE TRIGGER IF NOT EXISTS task_put_away AFTER UPDATE OF archived ON threads
WHEN NEW.archived=1 AND OLD.archived=0 AND EXISTS(SELECT 1 FROM tasks WHERE child=NEW.id) BEGIN
 UPDATE thread_decisions SET state='cancelled' WHERE thread=NEW.id AND state='pending';
 DELETE FROM bot_receipts WHERE child=NEW.id AND status='waiting';
END;
CREATE TRIGGER IF NOT EXISTS task_restarted AFTER UPDATE OF state ON tasks
WHEN NEW.state='ready' AND NEW.interrupted=1 BEGIN
 UPDATE tasks SET interrupted=0 WHERE request=NEW.request;
END;";
pub(super) fn install(db: &Connection) -> Result<()> {
    db.execute_batch(SCHEMA).map_err(error)?;
    super::add_column(
        db,
        "tasks",
        "interrupted",
        "ALTER TABLE tasks ADD COLUMN interrupted INTEGER NOT NULL DEFAULT 0",
    )?;
    db.execute_batch(ENDED).map_err(error)
}
pub(super) fn close_left_decisions(db: &Connection) -> Result<()> {
    db.execute_batch(
        "UPDATE thread_decisions SET state='denied',answer='expired' WHERE state='pending' AND id IN (SELECT decision FROM live_decisions) AND thread IN (SELECT child FROM tasks);
        DELETE FROM live_decisions WHERE thread IN (SELECT child FROM tasks);
        UPDATE thread_decisions SET state='cancelled' WHERE state='pending' AND EXISTS(
            SELECT 1 FROM tasks k JOIN threads t ON t.id=k.child WHERE k.child=thread_decisions.thread AND (t.archived=1
            OR (k.state IN ('failed','cancelled') AND (thread_decisions.root=k.request
                OR EXISTS(SELECT 1 FROM task_continuations c WHERE c.child=k.child AND c.delivery=thread_decisions.root)))));
        DELETE FROM bot_receipts WHERE status='waiting' AND child IN (
            SELECT k.child FROM tasks k JOIN threads t ON t.id=k.child WHERE t.archived=1 OR k.state IN ('failed','cancelled'));",
    )
    .map_err(error)
}
pub fn create(
    db: &Connection,
    parent: &str,
    project: &str,
    text: &str,
    key: &str,
) -> Result<Value> {
    let text = required(text, 20000)?;
    required(key, 128)?;
    if db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM task_continuations WHERE request=?)",
            [key],
            |r| r.get::<_, bool>(0),
        )
        .map_err(error)?
    {
        return Err("Task identifier was already used.".into());
    }
    let existing:Option<(String,String,String,String)>=db.query_row("SELECT child,parent,space,prompt FROM tasks JOIN threads ON threads.id=tasks.child WHERE request=?",[key],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(error)?;
    if let Some((id, from, target, prompt)) = existing {
        if from != parent || target != project || prompt != text {
            return Err("Task identifier was already used.".into());
        }
        return Ok(json!({"id":id}));
    }
    let (space,kind,org):(String,String,String)=db.query_row("SELECT s.id,s.kind,s.org FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND t.archived=0 AND s.connected=1",[parent],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(error)?;
    let allowed:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM spaces WHERE kind='project' AND id=?1 AND connected=1 AND (org=?2 OR ?3='today'))",params![project,org,space],|r|r.get(0)).map_err(error)?;
    if !allowed {
        return Err("Choose a project in the active scope.".into());
    }
    if kind == "bot" {
        check_bot(db, &space, &org, project, "")?;
    }
    let title: String = text
        .lines()
        .next()
        .unwrap_or(text)
        .chars()
        .take(100)
        .collect();
    let id: String = db
        .query_row(
            "INSERT INTO threads(space,title,draft) VALUES(?,?,?) RETURNING id",
            params![project, title, text],
            |r| r.get(0),
        )
        .map_err(error)?;
    db.execute(
        "INSERT INTO tasks(request,parent,child,prompt) VALUES(?,?,?,?)",
        params![key, parent, id, text],
    )
    .map_err(error)?;
    Ok(json!({"id":id}))
}
pub(crate) const BOT_AT_CAPACITY: &str = "This bot already has three active assignments.";
fn check_bot(db: &Connection, space: &str, org: &str, project: &str, except: &str) -> Result<()> {
    let paused: bool = db
        .query_row(
            "SELECT EXISTS(SELECT bot FROM bot_renderer_settings WHERE paused=1 AND bot=?)",
            [space],
            |r| r.get(0),
        )
        .map_err(error)?;
    if paused {
        return Err("This bot is paused. Resume it before handing off work.".into());
    }
    if !crate::today::bots::covers(db, space, org, project)? {
        return Err("This project is outside the bot’s approved scope.".into());
    }
    let count:i64=db.query_row("SELECT count(*) FROM tasks JOIN threads ON tasks.parent=threads.id WHERE threads.space=? AND state='ready' AND child<>?",params![space,except],|r|r.get(0)).map_err(error)?;
    if count >= 3 {
        return Err(BOT_AT_CAPACITY.into());
    }
    Ok(())
}
pub(super) fn retry_revision(db: &Connection, child: &str, old: &str, new: &str) -> Result<()> {
    let target: Option<(String, String, String)> = db
        .query_row(
            "SELECT b.id,b.org,s.id FROM task_continuations k JOIN tasks a ON a.child=k.child
        JOIN threads p ON p.id=a.parent JOIN spaces b ON b.id=p.space
        JOIN threads c ON c.id=k.child JOIN spaces s ON s.id=c.space
        WHERE k.delivery=? AND k.child=? AND b.connected=1 AND s.connected=1 AND b.org=s.org",
            params![old, child],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(error)?;
    if let Some((bot, org, project)) = target {
        check_bot(db, &bot, &org, &project, child)?;
        db.execute(
            "UPDATE task_continuations SET delivery=? WHERE delivery=?",
            params![new, old],
        )
        .map_err(error)?;
        db.execute(
            "UPDATE tasks SET state='ready',finished=NULL WHERE child=?",
            [child],
        )
        .map_err(error)?;
    }
    Ok(())
}
pub(super) fn close_revision(db: &Connection, key: &str, state: &str) -> Result<()> {
    db.execute("UPDATE tasks SET state=?2,finished=unixepoch() WHERE state='ready'
        AND child=(SELECT child FROM task_continuations WHERE delivery=?1)
        AND NOT EXISTS(SELECT 1 FROM deliveries d WHERE d.thread=tasks.child AND d.state='submitted')
        AND NOT EXISTS(SELECT 1 FROM task_continuations k JOIN followups f ON f.request=k.delivery
            WHERE k.child=tasks.child AND f.state IN ('ready','sending','held','running'))",params![key,state]).map_err(error)?;
    Ok(())
}
pub(crate) fn resume(
    db: &Connection,
    bot: &str,
    project: &str,
    child: &str,
    text: &str,
    key: &str,
) -> Result<Value> {
    let text = required(text, 20000)?;
    required(key, 128)?;
    let org:String=db.query_row("SELECT b.org FROM tasks k JOIN threads p ON p.id=k.parent
        JOIN spaces b ON b.id=p.space JOIN threads c ON c.id=k.child JOIN spaces s ON s.id=c.space
        WHERE b.kind='bot' AND b.id=? AND b.connected=1 AND s.id=? AND s.kind='project'
        AND s.connected=1 AND s.org=b.org AND k.child=? AND NOT EXISTS(SELECT 1 FROM peer_reviews WHERE thread=c.id)",
        params![bot,project,child],|r|r.get(0)).optional().map_err(error)?.ok_or("Choose a task belonging to this bot and project.")?;
    let root = std::path::Path::new(db.path().unwrap_or_default())
        .parent()
        .ok_or("Missing local profile.")?;
    if crate::today::dialogue::privacy(root, &org)?
        .iter()
        .any(|id| id == bot)
    {
        return Err("Choose a visible bot.".into());
    }
    check_bot(db, bot, &org, project, child)?;
    let prior: Option<bool> = db
        .query_row(
            "SELECT child=?2 AND prompt=?3 FROM task_continuations WHERE request=?1
        UNION ALL SELECT child=?2 AND prompt=?3 FROM tasks WHERE request=?1",
            params![key, child, text],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if let Some(same) = prior {
        if !same {
            return Err("Task identifier was already used.".into());
        }
        return Ok(json!({"sessionId":child,"started":false}));
    }
    let settings:Option<String>=db.query_row("SELECT json_remove(settings,'$.request','$.attachments') FROM thread_run_settings WHERE thread=?",[child],|r|r.get(0)).optional().map_err(error)?;
    db.execute("UPDATE threads SET archived=0 WHERE id=?", [child])
        .map_err(error)?;
    db.execute(
        "UPDATE tasks SET state='ready',finished=NULL WHERE child=?",
        [child],
    )
    .map_err(error)?;
    let queue = if let Some(settings) = settings {
        let row = super::followups::add(
            db,
            child,
            text,
            serde_json::from_str(&settings).map_err(error)?,
        )?;
        row["id"].as_i64().ok_or("Missing queued revision.")?
    } else {
        db.query_row("INSERT INTO followups(thread,text,options,rank,state)
            VALUES(?1,?2,'{}',coalesce((SELECT max(rank)+1 FROM followups WHERE thread=?1),0),'awaiting_start') RETURNING id",
            params![child,text],|r|r.get(0)).map_err(error)?
    };
    db.execute("INSERT INTO task_continuations(request,child,prompt,delivery) SELECT ?,thread,?,request FROM followups WHERE id=?",params![key,text,queue]).map_err(error)?;
    let pending_ahead: i64 = db
        .query_row(
            "SELECT count(*) FROM followups WHERE thread=?1 AND id<?2 AND state IN ('ready','sending','running','awaiting_start')",
            params![child, queue],
            |r| r.get(0),
        )
        .map_err(error)?;
    Ok(json!({"sessionId":child,"started":true,"followupId":queue,"pendingAhead":pending_ahead}))
}
pub fn relations(db: &Connection, id: &str) -> Result<Value> {
    rows(db,"SELECT json_object('request',a.request,'parent',a.parent,'child',a.child,'parentSpace',p.space,'childSpace',c.space,'parentTitle',p.title,'childTitle',c.title,'state',a.state) FROM tasks a JOIN threads p ON p.id=a.parent JOIN threads c ON c.id=a.child WHERE a.parent=?1 OR a.child=?1 ORDER BY a.rowid",[id])
}
pub fn bot_tasks(db: &Connection, id: &str, org: &str, project: Option<&str>) -> Result<Value> {
    rows(
        db,
        "SELECT json_object('id', c.id, 'name', c.title, 'detail', a.state)
         FROM spaces b JOIN threads p ON p.space=b.id JOIN tasks a ON p.id=a.parent
         JOIN threads c ON c.id=a.child JOIN spaces s ON s.id=c.space
         WHERE b.kind='bot' AND b.id=?1 AND b.org=?2 AND s.org=?2
           AND s.connected=1 AND (?3 IS NULL OR s.id=?3)
         ORDER BY a.rowid DESC LIMIT 100",
        params![id, org, project],
    )
}
pub fn is_task(db: &Connection, child: &str, key: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM tasks WHERE child=?1 AND request=?2 UNION ALL SELECT 1 FROM task_continuations WHERE child=?1 AND delivery=?2)",
        params![child, key],
        |r| r.get(0),
    )
    .map_err(error)
}
pub fn abandon(db: &Connection, child: &str, key: &str, reason: &str) -> Result<()> {
    let closed = db
        .execute(
            "UPDATE tasks SET state='failed',finished=unixepoch() WHERE child=? AND request=? AND state='ready' AND NOT EXISTS(SELECT 1 FROM deliveries WHERE deliveries.request=tasks.request)",
            params![child, key],
        )
        .map_err(error)?;
    if closed > 0 {
        let (parent, prompt): (String, String) = db
            .query_row(
                "SELECT parent,prompt FROM tasks WHERE request=?",
                [key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(error)?;
        crate::today::bots::autonomy::finished(db, &parent, child, key, &prompt, reason, "failed")?;
        db.execute(
            "DELETE FROM followups WHERE thread=? AND state='awaiting_start'",
            [child],
        )
        .map_err(error)?;
        db.execute(
            "INSERT INTO messages(thread,role,body) VALUES(?,'error',?)",
            params![child, reason],
        )
        .map_err(error)?;
    }
    Ok(())
}
pub fn put_away(db: &Connection, parent: &str, child: &str) -> Result<bool> {
    db.execute(
        "UPDATE threads SET archived=1 WHERE id=?2 AND archived=0
         AND EXISTS(SELECT 1 FROM tasks WHERE parent=?1 AND child=?2 AND state IN ('failed','cancelled'))
         AND NOT EXISTS(SELECT 1 FROM deliveries WHERE thread=?2 AND state='submitted')",
        params![parent, child],
    )
    .map(|changed| changed > 0)
    .map_err(error)
}
pub fn stop(db: &Connection, parent: &str, child: &str) -> Result<i64> {
    let key: String = db
        .query_row(
            "SELECT request FROM tasks WHERE parent=? AND child=? AND state='ready'",
            params![parent, child],
            |r| r.get(0),
        )
        .map_err(|_| "No running task of this conversation has that sessionId.".to_owned())?;
    let dropped = db
        .execute(
            "DELETE FROM followups WHERE thread=? AND state IN ('ready','awaiting_start')",
            [child],
        )
        .map_err(error)?;
    db.execute(
        "UPDATE tasks SET state='cancelled',finished=unixepoch() WHERE request=? AND state='ready'",
        [&key],
    )
    .map_err(error)?;
    Ok(dropped as i64)
}
pub fn cancel(db: &Connection, parent: &str, key: &str) -> Result<Value> {
    changed(db.execute("UPDATE tasks SET state='cancelled',finished=unixepoch() WHERE parent=? AND request=? AND state='ready' AND NOT EXISTS(SELECT 1 FROM deliveries WHERE deliveries.request=tasks.request)",params![parent,key]).map_err(error)?)
}
pub fn answer(db: &Connection, child: &str, outcome: &Value) -> Result<()> {
    if outcome["status"] != "partial" || !crate::workspace::bridge::run_report::valid(outcome) {
        return Ok(());
    }
    let task: Option<(String, String)> = db
        .query_row(
            "SELECT k.parent,t.title FROM tasks k JOIN threads t ON t.id=k.child WHERE k.child=? AND k.state='ready'",
            [child],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    let Some((parent, title)) = task else {
        return Ok(());
    };
    let clean = |s: &str| {
        s.trim()
            .replace(" — ", " - ")
            .replace('—', "-")
            .replace(" -- ", " - ")
            .replace("--", "-")
    };
    let confidence = match outcome["evidenceKind"].as_str() {
        Some("direct") => "직접 확인",
        Some("inferred") => "추정",
        _ => return Ok(()),
    };
    let task_title = clean(&title);
    let lead = clean(
        outcome["lead"]
            .as_str()
            .or_else(|| outcome["answer"].as_str())
            .unwrap_or_default(),
    );
    let items: Vec<Value> = outcome["items"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|item| {
                    let label = clean(item["label"].as_str()?);
                    let detail = clean(item["detail"].as_str()?);
                    if label.is_empty() || detail.is_empty() {
                        return None;
                    }
                    Some(serde_json::json!({"label": label, "detail": detail}))
                })
                .collect()
        })
        .unwrap_or_default();
    let basis = clean(outcome["basis"].as_str().unwrap_or_default());
    let mut payload = serde_json::json!({
        "task": task_title,
        "lead": lead,
        "items": items,
        "confidence": confidence,
        "basis": basis,
    });
    if let Some(map) = payload.as_object_mut() {
        if let Some(plan) = outcome["plan"]
            .as_str()
            .map(clean)
            .filter(|s| !s.is_empty())
        {
            map.insert("plan".into(), Value::String(plan));
            map.insert("planKind".into(), Value::String("plan".into()));
        } else {
            let remaining: Vec<String> = outcome["remaining"]
                .as_array()
                .map(|list| {
                    list.iter()
                        .filter_map(|v| v.as_str().map(clean).filter(|s| !s.is_empty()))
                        .collect()
                })
                .unwrap_or_default();
            if !remaining.is_empty() {
                map.insert("plan".into(), Value::String(remaining.join(" · ")));
                map.insert("planKind".into(), Value::String("remaining".into()));
            }
        }
        let caveats: Vec<String> = outcome["caveats"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|v| v.as_str().map(clean).filter(|s| !s.is_empty()))
                    .collect()
            })
            .unwrap_or_default();
        if !caveats.is_empty() {
            map.insert("caveats".into(), serde_json::json!(caveats));
        }
    }
    let encoded = serde_json::to_string(&payload).map_err(error)?;
    let body = format!("먼저 답 · {task_title}\n```t2e-early-answer\n{encoded}\n```");
    db.execute(
        "INSERT INTO messages(thread,role,body) SELECT ?1,'assistant',?2
        WHERE NOT EXISTS(SELECT 1 FROM messages WHERE thread=?1 AND body=?2)",
        params![parent, body],
    )
    .map_err(error)?;
    Ok(())
}
fn with_evidence(db: &Connection, child: &str, body: &str) -> Result<String> {
    let outcome: Option<String> = db
        .query_row(
            "SELECT body FROM run_outcomes WHERE thread=? ORDER BY rowid DESC LIMIT 1",
            [child],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    Ok(
        match outcome
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|o| crate::workspace::bridge::run_report::evidence_line(&o))
        {
            Some(line) => format!("{body}\n{line}"),
            None => body.to_owned(),
        },
    )
}
pub fn report(db: &Connection, child: &str, key: &str, body: &str, status: &str) -> Result<()> {
    let target:Option<(String,String)>=db.query_row("UPDATE tasks SET state=CASE WHEN requeued THEN 'ready' ELSE ?1 END,finished=CASE WHEN requeued THEN NULL ELSE unixepoch() END
        FROM (SELECT EXISTS(SELECT 1 FROM task_continuations k JOIN followups f ON f.request=k.delivery
            WHERE k.child=?3 AND f.state IN ('ready','sending','held')) AS requeued)
        WHERE child=?3 AND state='ready' AND NOT EXISTS(
            SELECT 1 FROM bot_design_reviews WHERE (design=?3 OR review=?3)
            AND state IN ('checking','fixing') AND active<>?2)
        AND (request=?2 OR EXISTS(SELECT 1 FROM task_continuations WHERE child=?3 AND delivery=?2))
        RETURNING parent,coalesce((SELECT prompt FROM task_continuations WHERE child=?3 AND delivery=?2),prompt)",params![status,key,child],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(error)?;
    if let Some((parent, prompt)) = target {
        let labelled = with_evidence(db, child, body)?;
        let body = labelled.as_str();
        if super::super::tools::workflows::state::owns(db, &parent, child)? {
            return Ok(());
        }
        let managed: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_flow_jobs WHERE request=?)",
                [key],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !managed
            && crate::today::bots::autonomy::finished(
                db, &parent, child, key, &prompt, body, status,
            )?
        {
            return Ok(());
        }
        let mut text = format!("{status}\n{prompt}\n{body}");
        if status == "done" {
            if let Some(branch) = crate::organizations::project_git::active_branch(db, child)
                .ok()
                .flatten()
            {
                text.push_str(&format!(
                    "\nWorktree branch: {branch} (ready for review and user-approved merge)"
                ));
            }
        }
        db.execute(
            "INSERT INTO messages(thread,role,body) VALUES(?,?,?)",
            params![
                parent,
                if status == "done" {
                    "assistant"
                } else {
                    "error"
                },
                text
            ],
        )
        .map_err(error)?;
    }
    Ok(())
}
pub(crate) fn interrupt(db: &Connection, child: &str, key: &str, body: &str) -> Result<()> {
    let open: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE child=? AND state='ready')",
            [child],
            |r| r.get(0),
        )
        .map_err(error)?;
    report(db, child, key, body, "failed")?;
    if open {
        db.execute(
            "UPDATE tasks SET interrupted=1 WHERE child=? AND state='failed'",
            [child],
        )
        .map_err(error)?;
    }
    Ok(())
}
const RESTING: &str = "EXISTS(SELECT 1 FROM deliveries d WHERE d.thread=tasks.child AND d.state='submitted')
    OR EXISTS(SELECT 1 FROM run_jobs j WHERE j.thread=tasks.child AND j.subject IS NOT NULL AND json_extract(j.record,'$.state')='waiting')
    OR EXISTS(SELECT 1 FROM followups f WHERE f.thread=tasks.child AND f.state IN ('ready','running','sending','held','awaiting_start'))";
pub(super) fn close_orphans(db: &mut Connection, reason: &str) -> Result<()> {
    let orphans: Vec<(String, String, String)> = {
        let mut stmt = db
            .prepare(&format!(
                "SELECT child,request,coalesce((SELECT active FROM bot_design_reviews WHERE (design=child OR review=child) AND state IN ('checking','fixing')),request)
                 FROM tasks WHERE state='ready' AND NOT({RESTING})
                 AND NOT EXISTS(SELECT 1 FROM thread_decisions q WHERE q.thread=tasks.child AND q.state='pending')
                 AND NOT EXISTS(SELECT 1 FROM run_jobs j WHERE j.thread=tasks.child AND json_extract(j.record,'$.state') IN ('queued','running'))
                 AND coalesce((SELECT d.state FROM deliveries d WHERE d.thread=tasks.child ORDER BY d.rowid DESC LIMIT 1),
                     (SELECT json_extract(j.record,'$.state') FROM run_jobs j WHERE j.id=tasks.request))='uncertain'"
            ))
            .map_err(error)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(error)?;
        rows
    };
    for (child, request, key) in orphans {
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(error)?;
        if interrupt(&tx, &child, &key, reason).is_ok() {
            tx.commit().map_err(error)?;
        } else {
            drop(tx);
            db.execute(
                "UPDATE tasks SET state='failed',interrupted=1,finished=unixepoch() WHERE request=?",
                [request],
            )
            .map_err(error)?;
        }
    }
    Ok(())
}
const RUN_BROKEN: &str =
    "실행이 끊겨 작업이 중단됐어요. 끝난 부분을 확인한 뒤 필요하면 다시 맡겨 주세요.";
pub fn close_broken(db: &mut Connection) -> Result<()> {
    close_orphans(db, RUN_BROKEN)
}
pub fn archive_due(db: &Connection, at: i64) -> Result<usize> {
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    let cutoff = at.saturating_sub(1800);
    let changed=tx.execute(&format!("UPDATE threads SET archived=1 WHERE archived=0 AND id IN (SELECT child FROM tasks WHERE state='done' AND finished<=? AND NOT({RESTING}))"),[cutoff]).map_err(error)?;
    tx.execute("UPDATE tasks SET state='archived' WHERE state='done' AND finished<=? AND EXISTS(SELECT 1 FROM threads t WHERE t.id=tasks.child AND t.archived=1)",[cutoff]).map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(changed)
}
pub fn next_archive_at(db: &Connection) -> Result<Option<i64>> {
    db.query_row(
        &format!("SELECT min(finished)+1800 FROM tasks WHERE state='done' AND NOT({RESTING})"),
        [],
        |r| r.get(0),
    )
    .map_err(error)
}

pub(crate) fn save_envelope(
    db: &Connection,
    child: &str,
    grants: &[String],
    refs: &[String],
) -> Result<()> {
    let grants_json = serde_json::to_string(grants).map_err(error)?;
    let refs_json = serde_json::to_string(refs).map_err(error)?;
    db.execute(
        "INSERT INTO task_envelopes(child,grants,refs,updated) VALUES(?1,?2,?3,unixepoch())
         ON CONFLICT(child) DO UPDATE SET grants=excluded.grants,refs=excluded.refs,updated=excluded.updated",
        params![child, grants_json, refs_json],
    )
    .map_err(error)?;
    Ok(())
}

pub(crate) struct TaskEnvelope {
    pub grants: Vec<String>,
    pub refs: Vec<String>,
}

pub(crate) fn read_envelope(
    db: &Connection,
    child: &str,
) -> std::result::Result<Option<TaskEnvelope>, String> {
    let row: Option<(String, String)> = db
        .query_row(
            "SELECT grants,refs FROM task_envelopes WHERE child=?",
            [child],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((grants_raw, refs_raw)) = row else {
        return Ok(None);
    };
    let grants: Vec<String> = serde_json::from_str(&grants_raw).unwrap_or_default();
    let refs: Vec<String> = serde_json::from_str(&refs_raw).unwrap_or_default();
    if grants.is_empty() && refs.is_empty() {
        return Ok(None);
    }
    Ok(Some(TaskEnvelope { grants, refs }))
}
