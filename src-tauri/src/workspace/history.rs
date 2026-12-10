use super::{error, Result};
use rusqlite::{params, Connection, OptionalExtension};

pub const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS thread_checkpoints(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,through INTEGER NOT NULL,summary TEXT NOT NULL);";

pub struct Context {
    pub text: String,
    pub compact_through: Option<i64>,
}

pub fn context(db: &Connection, thread: &str, compact: bool) -> Result<Context> {
    let (after, summary): (i64, String) = db
        .query_row(
            "SELECT through,summary FROM thread_checkpoints WHERE thread=?",
            [thread],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?
        .unwrap_or_default();
    let ascending = if compact { "ASC" } else { "DESC" };
    let sql = format!("SELECT id,json_object('role',role,'text',body) FROM messages WHERE thread=?1 AND id>?2 AND role IN ('user','assistant') ORDER BY id {ascending} LIMIT 100");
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
    db.execute("INSERT INTO thread_checkpoints(thread,through,summary) VALUES(?,?,?) ON CONFLICT(thread) DO UPDATE SET through=excluded.through,summary=excluded.summary WHERE excluded.through>thread_checkpoints.through",params![thread,through,summary]).map_err(error)?;
    Ok(())
}
