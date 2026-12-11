use super::{error, followups, required, rows, Result};
use crate::workspace::Options;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

pub const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS conversation_mail(request TEXT PRIMARY KEY,source TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,target TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,action TEXT NOT NULL,instruction TEXT NOT NULL,queue_request TEXT NOT NULL UNIQUE,state TEXT NOT NULL DEFAULT 'queued');CREATE INDEX IF NOT EXISTS mail_by_source ON conversation_mail(source);";
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Letter {
    source: String,
    target: String,
    action: Action,
    instruction: String,
    request: String,
    options: Options,
}
#[derive(Deserialize, Copy, Clone)]
#[serde(rename_all = "lowercase")]
enum Action {
    Forward,
    Ask,
    Notify,
}
impl Action {
    fn name(self) -> &'static str {
        match self {
            Self::Forward => "forward",
            Self::Ask => "ask",
            Self::Notify => "notify",
        }
    }
}
pub fn targets(db: &Connection, id: &str) -> Result<Value> {
    rows(db,"SELECT json_object('id',t.id,'title',t.title,'space',s.id,'spaceName',s.name,'org',s.org,'bot',CASE WHEN s.kind='bot' THEN s.id ELSE NULL END) FROM threads origin JOIN spaces source ON source.id=origin.space JOIN spaces s ON source.org=s.org JOIN threads t ON t.space=s.id WHERE origin.id=? AND t.id<>origin.id AND t.archived=0 AND origin.archived=0 AND s.connected=1 AND source.connected=1 ORDER BY s.name,t.title,t.id",[id])
}
pub fn receipts(db: &Connection, id: &str) -> Result<Value> {
    rows(db,"SELECT json_object('request',m.request,'target',m.target,'title',t.title,'action',m.action,'instruction',m.instruction,'state',CASE WHEN f.id IS NOT NULL AND m.state IN ('queued','failed') THEN f.state ELSE m.state END) FROM conversation_mail m JOIN threads t ON t.id=m.target LEFT JOIN followups f ON f.request=m.queue_request WHERE m.source=? ORDER BY m.rowid DESC LIMIT 50",[id])
}
pub fn send(db: &Connection, letter: Letter) -> Result<Value> {
    let Letter {
        source,
        target,
        instruction,
        action,
        request,
        options,
    } = letter;
    let instruction = required(&instruction, 10000)?;
    let key = required(&request, 128)?;
    let available:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM threads a JOIN spaces x ON x.id=a.space JOIN threads b ON b.id=?2 JOIN spaces y ON y.id=b.space WHERE a.id=?1 AND a.id<>b.id AND x.org=y.org AND x.connected=1 AND y.connected=1 AND a.archived=0 AND b.archived=0)",params![source,target],|r|r.get(0)).map_err(error)?;
    if !available {
        return Err("Choose another active conversation in the same organization.".into());
    }
    let prior:Option<bool>=db.query_row("SELECT source=?2 AND target=?3 AND action=?4 AND instruction=?5 FROM conversation_mail WHERE request=?1",params![key,source,target,action.name(),instruction],|r|r.get(0)).optional().map_err(error)?;
    match prior {
        Some(true) => return Ok(json!({"target":target})),
        Some(false) => {
            return Err("This delivery identifier belongs to a different request.".into())
        }
        None => {}
    }
    let prompt = match action {
        Action::Forward => {
            let (title,body):(String,String)=db.query_row("SELECT t.title,m.body FROM messages m JOIN threads t ON t.id=m.thread WHERE m.thread=? AND m.role='assistant' ORDER BY m.id DESC LIMIT 1",[&source],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(error)?.ok_or("The source conversation has no reply to forward.")?;
            format!("Reference material from another conversation (JSON): {}\nUser instruction: {instruction}",json!({"title":title,"text":body.chars().take(20000).collect::<String>()}))
        }
        Action::Ask => instruction.to_owned(),
        Action::Notify => instruction.to_owned(),
    };
    let ticket = uuid::Uuid::new_v4().to_string();
    if matches!(action, Action::Notify) {
        db.execute(
            "INSERT INTO messages(thread,role,body) VALUES(?,'user',?)",
            params![target, prompt],
        )
        .map_err(error)?;
    } else {
        let row = followups::add(db, &target, &prompt, options)?;
        db.execute(
            "UPDATE followups SET request=? WHERE id=?",
            params![ticket, row["id"].as_i64()],
        )
        .map_err(error)?;
    }
    db.execute("INSERT INTO conversation_mail(request,source,target,action,instruction,queue_request,state) VALUES(?,?,?,?,?,?,?)",params![key,source,target,action.name(),instruction,ticket,if matches!(action,Action::Notify){"done"}else{"queued"}]).map_err(error)?;
    Ok(json!({"target":target}))
}
pub(crate) fn send_action(
    db: &Connection,
    source: &str,
    target: &str,
    action: &str,
    instruction: &str,
    request: &str,
    options: Options,
) -> Result<Value> {
    let action = match action {
        "forward" => Action::Forward,
        "ask" => Action::Ask,
        "notify" => Action::Notify,
        _ => return Err("Choose ask or notify.".into()),
    };
    send(
        db,
        Letter {
            source: source.to_owned(),
            target: target.to_owned(),
            action,
            instruction: instruction.to_owned(),
            request: request.to_owned(),
            options,
        },
    )
}
pub fn cancel(db: &Connection, source: &str, request: &str) -> Result<Value> {
    let key = required(request, 128)?;
    let row: Option<(String, String)> = db
        .query_row(
            "SELECT queue_request,state FROM conversation_mail WHERE request=? AND source=?",
            params![key, source],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    let Some((queue_request, state)) = row else {
        return Err("Unknown inquiry.".into());
    };
    if state != "queued" {
        return Err("Only a waiting inquiry can be cancelled.".into());
    }
    let removed = db
        .execute(
            "DELETE FROM followups WHERE request=? AND state IN ('ready','held')",
            [&queue_request],
        )
        .map_err(error)?;
    if removed == 0 {
        return Err("That inquiry is already running and cannot be cancelled.".into());
    }
    db.execute(
        "UPDATE conversation_mail SET state='cancelled' WHERE request=? AND source=?",
        params![key, source],
    )
    .map_err(error)?;
    Ok(json!({"id":key,"state":"cancelled"}))
}
pub fn report(
    db: &Connection,
    thread: &str,
    request: &str,
    result: &str,
    state: &str,
) -> Result<()> {
    let entry:Option<(String,String)>=db.query_row("UPDATE conversation_mail SET state=? WHERE queue_request=? AND target=? AND state NOT IN ('done','cancelled') RETURNING source,action",params![state,request,thread],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(error)?;
    if let Some((source, action)) = entry {
        if action == "ask" || state == "failed" {
            db.execute(
                "INSERT INTO messages(thread,role,body) VALUES(?,?,?)",
                params![
                    source,
                    if state == "done" {
                        "assistant"
                    } else {
                        "error"
                    },
                    result
                ],
            )
            .map_err(error)?;
        }
    }
    Ok(())
}
