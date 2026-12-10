use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
#[cfg(test)]
#[path = "tools_tests.rs"]
mod tests;
type Result<T> = std::result::Result<T, String>;
pub const AVAILABLE: [&str; 7] = [
    "sessions",
    "conversation_history",
    "session_messages",
    "memory_list",
    "memory_save",
    "wait_for",
    "send_session",
];
pub struct Context<'a> {
    pub db: &'a Connection,
    pub root: &'a std::path::Path,
    pub thread: &'a str,
    pub options: &'a super::Options,
    pub drain: &'a dyn Fn(&str),
}
const TEXT_PAGE: usize = 4000;
const SUMMARY: usize = 200;
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
struct Scope {
    space: String,
    name: String,
    org: String,
    project: bool,
}
fn scope(db: &Connection, thread: &str) -> Result<Scope> {
    db.query_row(
        "SELECT s.id,s.name,s.org,s.kind='project' FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND s.connected=1",
        [thread],
        |r| {
            Ok(Scope {
                space: r.get(0)?,
                name: r.get(1)?,
                org: r.get(2)?,
                project: r.get(3)?,
            })
        },
    )
    .optional()
    .map_err(error)?
    .ok_or_else(|| "This conversation is no longer available.".into())
}
fn number(args: &Value, key: &str, default: i64, max: i64) -> i64 {
    args[key].as_i64().unwrap_or(default).clamp(0, max)
}
fn word(args: &Value, key: &str) -> String {
    args[key].as_str().unwrap_or("").trim().to_lowercase()
}
fn page(offset: i64, shown: usize, total: i64) -> Value {
    let next = offset + shown as i64;
    if next < total {
        json!(next)
    } else {
        Value::Null
    }
}
fn sessions(db: &Connection, scope: &Scope, args: &Value) -> Result<Value> {
    let query = word(args, "query");
    let archived = args["includeArchived"].as_bool().unwrap_or(false);
    let offset = number(args, "offset", 0, i64::MAX);
    let limit = number(args, "limit", 20, 40).max(1);
    let filter = "t.space=?1 AND (?2 OR t.archived=0) AND (?3='' OR instr(lower(t.title),?3)>0)";
    let total: i64 = db
        .query_row(
            &format!("SELECT count(*) FROM threads t WHERE {filter}"),
            params![scope.space, archived, query],
            |r| r.get(0),
        )
        .map_err(error)?;
    let mut stmt = db
        .prepare(&format!(
            "SELECT t.id,t.title,t.archived,
 EXISTS(SELECT 1 FROM deliveries d WHERE d.thread=t.id AND d.state='submitted'),
 coalesce((SELECT substr(m.body,1,{SUMMARY}) FROM messages m WHERE m.thread=t.id AND m.role='assistant' ORDER BY m.id DESC LIMIT 1),''),
 coalesce((SELECT max(m.id) FROM messages m WHERE m.thread=t.id),0) AS latest
 FROM threads t WHERE {filter} ORDER BY latest DESC,t.rowid DESC LIMIT ?4 OFFSET ?5"
        ))
        .map_err(error)?;
    let rows = stmt
        .query_map(params![scope.space, archived, query, limit, offset], |r| {
            let status = if r.get::<_, bool>(2)? {
                "archived"
            } else if r.get::<_, bool>(3)? {
                "running"
            } else {
                "idle"
            };
            Ok(json!({
                "id":r.get::<_,String>(0)?,
                "title":r.get::<_,String>(1)?,
                "projectName":scope.name,
                "tag":scope.org,
                "status":status,
                "lastReply":r.get::<_,String>(4)?,
            }))
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    Ok(json!({"nextOffset":page(offset,rows.len(),total),"sessions":rows,"total":total}))
}
fn history(db: &Connection, scope: &Scope, thread: &str, args: &Value) -> Result<Value> {
    let target = args["sessionId"].as_str().unwrap_or(thread);
    let inside: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM threads WHERE id=? AND space=?)",
            params![target, scope.space],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !inside {
        return Err("That conversation is outside this project.".into());
    }
    let limit = number(args, "limit", 10, 20).max(1);
    let skip = number(args, "textOffset", 0, i64::MAX) as usize;
    let total: i64 = db
        .query_row(
            "SELECT count(*) FROM messages WHERE thread=?",
            [target],
            |r| r.get(0),
        )
        .map_err(error)?;
    let offset = if args["latest"].as_bool().unwrap_or(false) {
        (total - limit).max(0)
    } else {
        number(args, "offset", 0, i64::MAX)
    };
    let mut stmt = db
        .prepare("SELECT id,role,body FROM messages WHERE thread=? ORDER BY id LIMIT ? OFFSET ?")
        .map_err(error)?;
    let rows = stmt
        .query_map(params![target, limit, offset], |r| {
            let body: String = r.get(2)?;
            let length = body.chars().count();
            let text: String = body.chars().skip(skip).take(TEXT_PAGE).collect();
            let next = skip + TEXT_PAGE;
            Ok(json!({
                "id":r.get::<_,i64>(0)?,
                "role":r.get::<_,String>(1)?,
                "text":text,
                "nextTextOffset":if next < length { json!(next) } else { Value::Null },
            }))
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    Ok(
        json!({"messages":rows,"nextOffset":page(offset,rows.len(),total),"sessionId":target,"total":total}),
    )
}
fn memory_list(db: &Connection, scope: &Scope, args: &Value) -> Result<Value> {
    if let Some(id) = args["id"].as_i64() {
        return db
            .query_row(
                "SELECT category,body FROM memories WHERE id=? AND space=?",
                params![id, scope.space],
                |r| Ok(json!({"content":r.get::<_,String>(1)?,"id":id,"kind":r.get::<_,String>(0)?})),
            )
            .optional()
            .map_err(error)?
            .ok_or_else(|| "No such memory in this project.".into());
    }
    let query = word(args, "query");
    let offset = number(args, "offset", 0, i64::MAX);
    let limit = number(args, "limit", 12, 40).max(1);
    let filter = "space=?1 AND (?2='' OR instr(lower(body),?2)>0)";
    let total: i64 = db
        .query_row(
            &format!("SELECT count(*) FROM memories WHERE {filter}"),
            params![scope.space, query],
            |r| r.get(0),
        )
        .map_err(error)?;
    let mut stmt = db
        .prepare(&format!(
            "SELECT id,category,substr(body,1,{SUMMARY}) FROM memories WHERE {filter} ORDER BY id DESC LIMIT ?3 OFFSET ?4"
        ))
        .map_err(error)?;
    let rows = stmt
        .query_map(params![scope.space, query, limit, offset], |r| {
            Ok(json!({"id":r.get::<_,i64>(0)?,"kind":r.get::<_,String>(1)?,"summary":r.get::<_,String>(2)?}))
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    Ok(json!({"memories":rows,"nextOffset":page(offset,rows.len(),total),"total":total}))
}
fn memory_save(db: &Connection, scope: &Scope, args: &Value) -> Result<Value> {
    if !scope.project {
        return Err("Project memory is only kept for project conversations.".into());
    }
    let kind = args["kind"].as_str().unwrap_or("note");
    if !["note", "decision", "observation"].contains(&kind) {
        return Err("kind must be note, decision or observation.".into());
    }
    let title = args["title"].as_str().unwrap_or("").trim();
    let content = args["content"].as_str().unwrap_or("").trim();
    let body = [title, content]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    if body.is_empty() || body.chars().count() > 1600 {
        return Err("A project memory accepts 1 to 1600 characters.".into());
    }
    if let Some(id) = args["id"].as_i64() {
        let changed = db
            .execute(
                "UPDATE memories SET category=?,body=? WHERE id=? AND space=?",
                params![kind, body, id, scope.space],
            )
            .map_err(error)?;
        if changed == 0 {
            return Err("No such memory in this project.".into());
        }
        return Ok(json!({"id":id,"saved":true}));
    }
    let existing: Option<i64> = db
        .query_row(
            "SELECT id FROM memories WHERE space=? AND category=? AND body=?",
            params![scope.space, kind, body],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if let Some(id) = existing {
        return Ok(json!({"id":id,"saved":true}));
    }
    db.execute(
        "INSERT INTO memories(space,category,body) VALUES(?,?,?)",
        params![scope.space, kind, body],
    )
    .map_err(error)?;
    Ok(json!({"id":db.last_insert_rowid(),"saved":true}))
}
fn wait_for(ctx: &Context, args: &Value) -> Result<Value> {
    use crate::jobs::WaitFor;
    let reason = args["reason"].as_str().unwrap_or("").trim();
    if reason.is_empty() || reason.chars().count() > 200 {
        return Err("reason must be 1 to 200 characters.".into());
    }
    let minutes = match args["timeoutMinutes"].as_i64() {
        Some(value) if !(1..=720).contains(&value) => {
            return Err("timeoutMinutes must be between 1 and 720.".into())
        }
        other => other,
    };
    let target = || {
        args["target"]
            .as_str()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
            .ok_or("target is required for this kind.")
    };
    let subject = match args["kind"].as_str() {
        Some("session") => WaitFor::Conversation { id: target()? },
        Some("background") => WaitFor::Background { id: target()? },
        Some("generation") => WaitFor::Generation { id: target()? },
        Some("time") => WaitFor::Timer {
            at: crate::jobs::clock() + minutes.unwrap_or(60) * 60,
        },
        _ => return Err("kind must be session, background, generation or time.".into()),
    };
    crate::jobs::park_conversation(ctx.root, ctx.thread, &subject, minutes, ctx.options)?;
    Ok(json!({
        "instruction":"End your turn now. t2e starts this conversation again with the result.",
        "waiting":true,
    }))
}
fn send_session(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let target = args["targetId"].as_str().unwrap_or("");
    if target == ctx.thread {
        return Err("A conversation cannot send an instruction to itself.".into());
    }
    let open: bool = ctx
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM threads WHERE id=? AND space=? AND archived=0)",
            params![target, scope.space],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !open {
        return Err("That conversation is not an open conversation of this project.".into());
    }
    let instruction = args["instruction"].as_str().unwrap_or("");
    let queued = super::model::followups::add(ctx.db, target, instruction, ctx.options.clone())?;
    (ctx.drain)(target);
    Ok(json!({
        "followUp":queued["id"],
        "queued":true,
        "sessionId":target,
    }))
}
pub fn call(ctx: &Context, action: &str, args: &Value) -> Value {
    let (db, thread) = (ctx.db, ctx.thread);
    let outcome = scope(db, thread).and_then(|scope| match action {
        "sessions" => sessions(db, &scope, args),
        "conversation_history" | "session_messages" => history(db, &scope, thread, args),
        "memory_list" => memory_list(db, &scope, args),
        "memory_save" => memory_save(db, &scope, args),
        "wait_for" => wait_for(ctx, args),
        "send_session" => send_session(ctx, &scope, args),
        _ => Err(format!(
            "{action} is not connected in t2e yet. Actions that work now: {}.",
            AVAILABLE.join(", ")
        )),
    });
    outcome.unwrap_or_else(|message| json!({"error":message}))
}
