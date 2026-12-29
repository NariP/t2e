use super::memory::Search;
use super::{error, number, page, word, Context, Effect, Result, Scope, SUMMARY, TEXT_PAGE};
use rusqlite::params;
use rusqlite::params_from_iter;
use serde_json::{json, Value};

const VISIBLE: &str = "s.connected=1 AND s.id!='overlay' AND (?1 IS NULL OR s.org=?1)
AND (?2 IS NULL OR s.id=?2)
AND s.org NOT IN (SELECT value FROM json_each(?3))
AND s.id NOT IN (SELECT value FROM json_each(?4))
AND (?5 IS NULL OR t.id=?5)";

fn visibility(ctx: &Context, scope: &Scope, args: &Value) -> Result<Vec<rusqlite::types::Value>> {
    let today = scope.space == "today" && scope.org.is_empty();
    let requested = args["org"]
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let project = args["projectId"]
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let session = args["sessionId"]
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let org = if today {
        if let Some(tag) = requested {
            super::validate_org(ctx.root, tag)?;
        }
        requested
    } else {
        if scope.org.is_empty() || requested.is_some_and(|tag| tag != scope.org) {
            return Err("This conversation is scoped to its own organization.".into());
        }
        Some(scope.org.as_str())
    };
    if scope.project && project.is_some_and(|id| id != scope.space) {
        return Err("That project is outside this conversation.".into());
    }
    let prefs = crate::profile::ProfileRoot(ctx.root.to_owned())
        .read("preferences")
        .map_err(error)?
        .unwrap_or_default();
    let hidden = crate::profile::hidden_ids(&prefs, "organizations");
    let mut bots = crate::today::dialogue::privacy_preferences(&prefs, &scope.org)?;
    let caller_hidden_bot = !today && !scope.project && bots.contains(&scope.space);
    if caller_hidden_bot && project.is_some_and(|id| id != scope.space) {
        return Err("Choose a visible workspace.".into());
    }
    if !today {
        bots.retain(|id| id != &scope.space);
    }
    let space = if scope.project || caller_hidden_bot {
        Some(scope.space.as_str())
    } else {
        project
    };
    let values = vec![
        org.map(String::from).into(),
        space.map(String::from).into(),
        json!(hidden).to_string().into(),
        json!(bots).to_string().into(),
        session.map(String::from).into(),
    ];
    if session.is_some() {
        let inside:bool=ctx.db.query_row(&format!("SELECT EXISTS(SELECT 1 FROM threads t JOIN spaces s ON s.id=t.space_id WHERE {VISIBLE})"),params_from_iter(&values),|r|r.get(0)).map_err(error)?;
        if !inside {
            return Err("That conversation is outside this project.".into());
        }
    }
    Ok(values)
}

fn snippet(body: &str, terms: &[String]) -> String {
    let lower = body.to_lowercase();
    let pos = terms
        .iter()
        .filter_map(|term| lower.find(term))
        .min()
        .unwrap_or(0);
    let center = lower[..pos].chars().count();
    let start = center
        .saturating_sub(100)
        .min(body.chars().count().saturating_sub(200));
    body.chars().skip(start).take(200).collect()
}

pub(super) fn message_search(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let search = Search::parse(args)?;
    if search.terms.is_empty() {
        return Err("Provide a search phrase.".into());
    }
    let mut values = visibility(ctx, scope, args)?;
    values.push(args["includeArchived"].as_bool().unwrap_or(false).into());
    values.extend(
        search
            .patterns
            .iter()
            .cloned()
            .map(rusqlite::types::Value::from),
    );
    const MESSAGE_FROM: &str = "FROM messages_fts JOIN messages msg ON msg.id=messages_fts.rowid
JOIN threads t ON t.id=msg.thread_id JOIN spaces s ON s.id=t.space_id";
    const MESSAGE_FILTER: &str = "AND (?6 OR t.archived=0) AND msg.internal=0";
    const MESSAGE_COLUMNS: &str = "t.id,t.title,s.id,s.name,s.org,t.archived,
EXISTS(SELECT 1 FROM deliveries d WHERE d.thread_id=t.id AND d.state='submitted'),
msg.id,msg.role,msg.created_at,msg.body";
    const LIKE_BODY: &str = r"(messages_fts.body LIKE ?7 ESCAPE '\' OR messages_fts.body LIKE ?8 ESCAPE '\' OR messages_fts.body LIKE ?9 ESCAPE '\')";
    let count = if search.short() {
        format!("SELECT count(*) {MESSAGE_FROM} WHERE {VISIBLE} {MESSAGE_FILTER} AND {LIKE_BODY}")
    } else {
        format!("SELECT count(*) {MESSAGE_FROM} WHERE {VISIBLE} {MESSAGE_FILTER} AND messages_fts MATCH ?7")
    };
    let db = ctx.db;
    let total: i64 = db
        .query_row(&count, params_from_iter(&values), |r| r.get(0))
        .map_err(error)?;
    let offset = number(args, "offset", 0, i64::MAX);
    let limit = number(args, "limit", 20, 20).max(1);
    values.extend([limit.into(), offset.into()]);
    let sql = if search.short() {
        format!("SELECT {MESSAGE_COLUMNS} {MESSAGE_FROM} WHERE {VISIBLE} {MESSAGE_FILTER} AND {LIKE_BODY} ORDER BY msg.id DESC LIMIT ?10 OFFSET ?11")
    } else {
        format!("SELECT {MESSAGE_COLUMNS} {MESSAGE_FROM} WHERE {VISIBLE} {MESSAGE_FILTER} AND messages_fts MATCH ?7 ORDER BY messages_fts.rank,msg.id DESC LIMIT ?8 OFFSET ?9")
    };
    let mut stmt = db.prepare(&sql).map_err(error)?;
    let rows = stmt
        .query_map(params_from_iter(&values), |r| {
            let body: String = r.get(10)?;
            Ok(json!({
            "sessionId":r.get::<_,String>(0)?,
            "title":r.get::<_,String>(1)?,
            "spaceId":r.get::<_,String>(2)?,
            "spaceName":r.get::<_,String>(3)?,
            "org":r.get::<_,String>(4)?,
            "status":status(r.get(5)?,r.get(6)?),
            "messageId":r.get::<_,i64>(7)?,
            "role":r.get::<_,String>(8)?,
            "createdAt":r.get::<_,Option<i64>>(9)?,
            "snippet":snippet(&body,&search.terms)
            }))
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    Ok(json!({"total":total,"nextOffset":page(offset,rows.len(),total),"matches":rows}))
}

fn status(archived: bool, running: bool) -> &'static str {
    if archived {
        "archived"
    } else if running {
        "running"
    } else {
        "idle"
    }
}

pub(super) fn sessions(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let db = ctx.db;
    let mut values = visibility(ctx, scope, args)?;
    let query = word(args, "query");
    let archived = args["includeArchived"].as_bool().unwrap_or(false);
    let offset = number(args, "offset", 0, i64::MAX);
    let limit = number(args, "limit", 20, 40).max(1);
    values.extend([archived.into(), query.into()]);
    let filter=format!("JOIN spaces s ON s.id=t.space_id WHERE {VISIBLE} AND (?6 OR t.archived=0) AND (?7='' OR instr(lower(t.title),?7)>0)");
    let total: i64 = db
        .query_row(
            &format!("SELECT count(*) FROM threads t {filter}"),
            params_from_iter(&values),
            |r| r.get(0),
        )
        .map_err(error)?;
    let mut stmt = db
        .prepare(&format!(
            "SELECT t.id,t.title,t.archived,
 EXISTS(SELECT 1 FROM deliveries d WHERE d.thread_id=t.id AND d.state='submitted'),
 coalesce((SELECT substr(m.body,1,{SUMMARY}) FROM messages m WHERE m.thread_id=t.id AND m.internal=0 AND m.role='assistant' ORDER BY m.id DESC LIMIT 1),''),
 coalesce((SELECT max(m.id) FROM messages m WHERE m.thread_id=t.id AND m.internal=0),0) AS latest,s.name,s.org
 FROM threads t {filter} ORDER BY latest DESC,t.rowid DESC LIMIT ?8 OFFSET ?9"
        ))
        .map_err(error)?;
    values.extend([limit.into(), offset.into()]);
    let rows = stmt
        .query_map(params_from_iter(&values), |r| {
            let status = status(r.get(2)?, r.get(3)?);
            Ok(json!({
                "id":r.get::<_,String>(0)?,
                "title":r.get::<_,String>(1)?,
                "projectName":r.get::<_,String>(6)?,
                "tag":r.get::<_,String>(7)?,
                "status":status,
                "lastReply":r.get::<_,String>(4)?,
            }))
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    Ok(json!({"nextOffset":page(offset,rows.len(),total),"sessions":rows,"total":total}))
}
pub(super) fn history(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let db = ctx.db;
    let target = args["sessionId"]
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(ctx.thread);
    let mut request = args.clone();
    request["sessionId"] = json!(target);
    visibility(ctx, scope, &request)?;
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
