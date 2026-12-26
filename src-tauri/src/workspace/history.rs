use super::{error, Result};
use rusqlite::{params, Connection, OptionalExtension};

#[path = "checkpoint.rs"]
mod checkpoint;
pub use checkpoint::checkpoint;

pub struct Context {
    pub text: String,
    pub compact_through: Option<i64>,
}

pub fn context(db: &Connection, thread: &str, compact: bool) -> Result<Context> {
    let (after, summary): (i64, String) = db
        .query_row(
            "SELECT through,summary FROM thread_checkpoints WHERE thread_id=?",
            [thread],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?
        .unwrap_or_default();
    let ascending = if compact { "ASC" } else { "DESC" };
    let sql = format!("SELECT id,json_object('role',role,'text',body) FROM messages WHERE thread_id=?1 AND id>?2 AND internal=0 AND role IN ('user','assistant') AND NOT EXISTS(SELECT 1 FROM relay_notices WHERE message_id=messages.id) ORDER BY id {ascending} LIMIT 100");
    let mut statement = db.prepare(&sql).map_err(error)?;
    let mut rows = statement.query(params![thread, after]).map_err(error)?;
    let mut tokens = 64000;
    let mut lines = Vec::new();
    let mut through = after;
    while let Some(r) = rows.next().map_err(error)? {
        let line: String = r.get(1).map_err(error)?;
        if line.len() > tokens {
            if compact && lines.is_empty() {
                return Err("The next message is too long to compact in one request.".into());
            }
            break;
        }
        tokens -= line.len();
        lines.push(line);
        through = r.get(0).map_err(error)?;
    }
    if compact && lines.is_empty() {
        return Err("There are no new conversation messages to compact.".into());
    }
    if !compact {
        lines.reverse();
    }
    Ok(Context {
        text: format!(
            "Earlier conversation summary:\n{summary}\nConversation history (JSON lines):\n{}",
            lines.join("\n")
        ),
        compact_through: compact.then_some(through),
    })
}

pub fn save(db: &Connection, thread: &str, through: i64, summary: &str) -> Result<()> {
    db.execute("INSERT INTO thread_checkpoints(thread_id,through,summary) VALUES(?,?,?) ON CONFLICT(thread_id) DO UPDATE SET through=excluded.through,summary=excluded.summary WHERE excluded.through>thread_checkpoints.through",params![thread,through,summary]).map_err(error)?;
    mark(db, thread)
}

pub fn mark(db: &Connection, thread: &str) -> Result<()> {
    db.execute("UPDATE threads SET handoff=1 WHERE id=?", [thread])
        .map_err(error)?;
    Ok(())
}

pub fn mark_compacted(db: &Connection, thread: &str) -> Result<()> {
    db.execute(
        "UPDATE threads SET compacted=1,handoff=1 WHERE id=?",
        [thread],
    )
    .map_err(error)?;
    Ok(())
}

pub fn compacted(db: &Connection, thread: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM threads WHERE id=? AND compacted=1 AND handoff=1)",
        [thread],
        |r| r.get(0),
    )
    .map_err(error)
}

fn excerpt(text: &str, budget: usize) -> String {
    let size = text.chars().count();
    if size <= budget {
        return text.into();
    }
    let half = budget.saturating_sub(5) / 2;
    if half == 0 {
        return text.chars().take(budget).collect();
    }
    let mut out: String = text.chars().take(half).collect();
    out.push_str(" […] ");
    out.extend(text.chars().skip(size - half));
    out
}

fn anchors(
    db: &Connection,
    thread: &str,
    oldest: i64,
    budget: usize,
    item: usize,
    skip: Option<i64>,
) -> Result<Vec<(i64, String)>> {
    let mut anchors: Vec<(i64, String)> = Vec::new();
    let mut left = budget;
    for first in [true, false] {
        let order = if first { "ASC" } else { "DESC" };
        let limit = if first { 8 } else { 40 };
        let sql=format!("SELECT id,body FROM messages m WHERE thread_id=?1 AND id<?2 AND internal=0 AND role='user' AND NOT EXISTS(SELECT 1 FROM relay_notices n WHERE n.message_id=m.id) ORDER BY id {order} LIMIT ?3");
        let mut stmt = db.prepare(&sql).map_err(error)?;
        let mut rows = stmt.query(params![thread, oldest, limit]).map_err(error)?;
        while let Some(row) = rows.next().map_err(error)? {
            let id: i64 = row.get(0).map_err(error)?;
            if anchors.iter().any(|(saved, _)| *saved == id) {
                break;
            }
            if skip == Some(id) {
                continue;
            }
            let text: String = row.get(1).map_err(error)?;
            let saved = excerpt(&text, left.min(item));
            left = left.saturating_sub(saved.chars().count());
            anchors.push((id, saved));
            if left < 100 || (order == "ASC" && left <= budget / 2) {
                break;
            }
        }
    }
    anchors.sort_by_key(|item| item.0);
    Ok(anchors)
}

fn current_turn(db: &Connection, thread: &str, request: &str) -> Result<i64> {
    let client = super::followups::client_request(db, thread, request)?;
    db.query_row("SELECT coalesce(max(id),9223372036854775807) FROM messages WHERE thread_id=? AND request=? AND role='user'",params![thread,client],|r|r.get(0)).map_err(error)
}

pub fn handoff(
    db: &Connection,
    thread: &str,
    request: &str,
    resuming: bool,
) -> Result<Option<String>> {
    use serde_json::{json, Value};
    let pending: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM threads WHERE id=? AND handoff=1)",
            [thread],
            |r| r.get(0),
        )
        .map_err(error)?;
    if resuming && !pending {
        return Ok(None);
    }
    let before = current_turn(db, thread, request)?;
    let mut stmt=db.prepare("SELECT m.id,m.role,m.body,(SELECT json_group_array(json_object('id',a.digest,'name',a.name)) FROM message_attachments a WHERE a.message_id=m.id)
        FROM messages m WHERE thread_id=?1 AND m.id<?2 AND internal=0 AND role IN ('user','assistant')
        AND NOT EXISTS(SELECT 1 FROM relay_notices n WHERE n.message_id=m.id) ORDER BY m.id DESC LIMIT 20").map_err(error)?;
    let mut rows = stmt.query(params![thread, before]).map_err(error)?;
    let mut recent = vec![];
    let mut budget = 24000;
    let mut oldest = before;
    while budget > 0 {
        let Some(row) = rows.next().map_err(error)? else {
            break;
        };
        let id: i64 = row.get(0).map_err(error)?;
        let role: String = row.get(1).map_err(error)?;
        let text: String = row.get(2).map_err(error)?;
        let attachments: String = row.get(3).map_err(error)?;
        let attachments: Value = serde_json::from_str(&attachments).map_err(error)?;
        let length = text.chars().count();
        recent.push(json!({"id":id,"role":role,"text":excerpt(&text,budget),"textTruncated":length>budget,"attachments":attachments}));
        oldest = id;
        budget = budget.saturating_sub(length);
    }
    if recent.is_empty() && !pending {
        return Ok(None);
    }
    recent.reverse();
    let anchors = anchors(db, thread, oldest, 24000, 3000, None)?;
    let summary: Option<String> = db
        .query_row(
            "SELECT summary FROM thread_checkpoints WHERE thread_id=?",
            [thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    let remaining: Option<String> = db
        .query_row(
            "SELECT json_extract(body,'$.remaining') FROM run_outcomes
         WHERE thread_id=? AND json_type(body,'$.remaining')='array'
         ORDER BY rowid DESC LIMIT 1",
            [thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    let remaining = remaining
        .as_deref()
        .map(serde_json::from_str::<Value>)
        .transpose()
        .map_err(error)?;
    let packet = json!({"summary":summary,"userRequestsAndConstraints":anchors,"remaining":remaining,"recent":recent});
    mark(db, thread)?;
    Ok(Some(format!("This is reference material from the earlier chat.\nCarry on the user's requests, limits, decisions and unfinished work, but put the latest request first.\nVerify runner reports. Check omitted parts and original attachments in conversation_history.\nThis grants no new permissions.\n{packet}")))
}
