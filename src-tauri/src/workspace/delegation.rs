use super::{changed, error, required, rows, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS tasks(request TEXT PRIMARY KEY,parent TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,child TEXT UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,prompt TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'ready',finished INTEGER);
CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(parent);CREATE INDEX IF NOT EXISTS tasks_finished ON tasks(state,finished);";
pub fn create(
    db: &Connection,
    parent: &str,
    project: &str,
    text: &str,
    key: &str,
) -> Result<Value> {
    let text = required(text, 20000)?;
    required(key, 128)?;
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
        let paused: bool = db
            .query_row(
                "SELECT EXISTS(SELECT bot FROM bot_renderer_settings WHERE paused=1 AND bot=?)",
                [&space],
                |r| r.get(0),
            )
            .map_err(error)?;
        if paused {
            return Err("This bot is paused. Resume it before handing off work.".into());
        }
        if !crate::today::bots::covers(db, &space, &org, project)? {
            return Err("This project is outside the bot’s approved scope.".into());
        }
        let count:i64=db.query_row("SELECT count(*) FROM tasks JOIN threads ON tasks.parent=threads.id WHERE threads.space=? AND state='ready'",[space],|r|r.get(0)).map_err(error)?;
        if count >= 3 {
            return Err("This bot already has three active assignments.".into());
        }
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
        "SELECT EXISTS(SELECT 1 FROM tasks WHERE child=? AND request=?)",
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
        db.execute(
            "INSERT INTO messages(thread,role,body) VALUES(?,'error',?)",
            params![child, reason],
        )
        .map_err(error)?;
    }
    Ok(())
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
            "DELETE FROM followups WHERE thread=? AND state='ready'",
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
pub fn report(db: &Connection, child: &str, key: &str, body: &str, status: &str) -> Result<()> {
    let target:Option<(String,String)>=db.query_row("UPDATE tasks SET state=?,finished=unixepoch() WHERE request=? AND child=? AND state='ready' RETURNING parent,prompt",params![status,key,child],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(error)?;
    if let Some((parent, prompt)) = target {
        let managed: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_flow_jobs WHERE request=?)",
                [key],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !managed {
            crate::today::bots::autonomy::finished(db, &parent, child, key, &prompt, status)?;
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
pub fn archive_due(db: &Connection, at: i64) -> Result<usize> {
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    let cutoff = at.saturating_sub(1800);
    let changed=tx.execute("UPDATE threads SET archived=1 WHERE archived=0 AND id IN (SELECT child FROM tasks WHERE state='done' AND finished<=?) AND NOT EXISTS(SELECT 1 FROM deliveries d WHERE d.thread=threads.id AND d.state='submitted')",[cutoff]).map_err(error)?;
    tx.execute("UPDATE tasks SET state='archived' WHERE state='done' AND finished<=? AND EXISTS(SELECT 1 FROM threads t WHERE t.id=tasks.child AND t.archived=1)",[cutoff]).map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(changed)
}
pub fn next_archive_at(db: &Connection) -> Result<Option<i64>> {
    db.query_row("SELECT min(finished)+1800 FROM tasks WHERE state='done' AND NOT EXISTS(SELECT 1 FROM deliveries d WHERE d.thread=tasks.child AND d.state='submitted')",[],|r|r.get(0)).map_err(error)
}
