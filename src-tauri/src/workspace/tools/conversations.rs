use super::{error, number, page, word, Context, Effect, Result, Scope, SUMMARY, TEXT_PAGE};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
pub(super) fn sessions(db: &Connection, scope: &Scope, args: &Value) -> Result<Value> {
    let query = word(args, "query");
    let archived = args["includeArchived"].as_bool().unwrap_or(false);
    let offset = number(args, "offset", 0, i64::MAX);
    let limit = number(args, "limit", 20, 40).max(1);
    let filter = "t.space_id=?1 AND (?2 OR t.archived=0) AND (?3='' OR instr(lower(t.title),?3)>0)";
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
 EXISTS(SELECT 1 FROM deliveries d WHERE d.thread_id=t.id AND d.state='submitted'),
 coalesce((SELECT substr(m.body,1,{SUMMARY}) FROM messages m WHERE m.thread_id=t.id AND m.internal=0 AND m.role='assistant' ORDER BY m.id DESC LIMIT 1),''),
 coalesce((SELECT max(m.id) FROM messages m WHERE m.thread_id=t.id AND m.internal=0),0) AS latest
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
pub(super) fn history(db: &Connection, scope: &Scope, thread: &str, args: &Value) -> Result<Value> {
    let target = args["sessionId"].as_str().unwrap_or(thread);
    let inside: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM threads WHERE id=? AND space_id=?)",
            params![target, scope.space],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !inside {
        return Err("That conversation is outside this project.".into());
    }
    let limit = number(args, "limit", 10, 20).max(1);
    let skip = number(args, "textOffset", 0, i64::MAX) as usize;
    if let Some(id) = args.get("reportMessage") {
        let id = id.as_i64().ok_or("Expected a report message id")?;
        let index = number(args, "reportIndex", 0, i64::MAX);
        let body: String = db
            .query_row(
                "SELECT json_extract(i.value,'$.body') FROM messages m
          JOIN bot_report_batches b ON b.message_id=m.id JOIN json_each(b.items) i
          WHERE m.id=? AND m.thread_id=? AND m.internal=0 AND i.key=?",
                params![id, target, index],
                |r| r.get(0),
            )
            .map_err(|_| "Unknown task result")?;
        let next = skip + TEXT_PAGE;
        return Ok(
            json!({"text":body.chars().skip(skip).take(TEXT_PAGE).collect::<String>(),"nextTextOffset":(next<body.chars().count()).then_some(next)}),
        );
    }
    let total: i64 = db
        .query_row(
            "SELECT count(*) FROM messages WHERE internal=0 AND thread_id=?",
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
        .prepare("SELECT id,role,body,(SELECT json_array_length(items) FROM bot_report_batches WHERE message_id=messages.id) FROM messages WHERE internal=0 AND thread_id=? ORDER BY id LIMIT ? OFFSET ?")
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
                "reportCount":r.get::<_,Option<i64>>(3)?,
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
pub(super) fn send_session(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err(
            "This conversation is read-only; it cannot send instructions to another conversation."
                .into(),
        );
    }
    let target = args["targetId"].as_str().unwrap_or("");
    if target == ctx.thread {
        return Err("A conversation cannot send an instruction to itself.".into());
    }
    let open: bool = ctx
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM threads WHERE id=? AND space_id=? AND archived=0)",
            params![target, scope.space],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !open {
        return Err("That conversation is not an open conversation of this project.".into());
    }
    let instruction = args["instruction"].as_str().unwrap_or("");
    let queued =
        crate::workspace::model::followups::add(ctx.db, target, instruction, ctx.options.clone())?;
    (ctx.notify)(Effect::Drain(target));
    Ok(json!({
        "followUp":queued["id"],
        "queued":true,
        "sessionId":target,
    }))
}
