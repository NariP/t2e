use super::{error, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS journal_captures(entry INTEGER PRIMARY KEY REFERENCES journal(id) ON DELETE CASCADE,kind TEXT NOT NULL CHECK(kind IN ('idea','reminder')),due INTEGER,delivered INTEGER);
CREATE INDEX IF NOT EXISTS journal_due ON journal_captures(due) WHERE due IS NOT NULL AND delivered IS NULL;
CREATE TABLE IF NOT EXISTS journal_destinations(space TEXT PRIMARY KEY REFERENCES spaces(id),thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE);";

pub fn save(db: &Connection, id: i64, kind: &str, due: Option<i64>, now: i64) -> Result<()> {
    if kind == "reminder" {
        let due = due.ok_or("Choose the reminder time")?;
        let unchanged = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM journal_captures WHERE entry=? AND due=?)",
                params![id, due],
                |r| r.get::<_, bool>(0),
            )
            .map_err(error)?;
        if !unchanged && (due <= now || due > now + 10 * 366 * 86400) {
            return Err("Choose a future reminder time within ten years.".into());
        }
        db.execute("INSERT INTO journal_captures(entry,kind,due) VALUES(?,'reminder',?) ON CONFLICT(entry) DO UPDATE SET kind='reminder',due=excluded.due,delivered=CASE WHEN excluded.due IS journal_captures.due THEN journal_captures.delivered END",params![id,due]).map_err(error)?;
    } else if kind == "idea" {
        db.execute("INSERT INTO journal_captures(entry,kind) VALUES(?,'idea') ON CONFLICT(entry) DO UPDATE SET kind='idea',due=NULL,delivered=NULL",[id]).map_err(error)?;
    } else {
        db.execute("DELETE FROM journal_captures WHERE entry=?", [id])
            .map_err(error)?;
    }
    Ok(())
}
pub fn tick(db: &mut Connection, now: i64) -> Result<Option<i64>> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let mut stmt=tx.prepare("SELECT j.id,j.org,j.project,j.title,m.thread FROM journal_captures c JOIN journal j ON c.entry=j.id LEFT JOIN messages m ON j.source=m.id WHERE c.kind='reminder' AND c.delivered IS NULL AND c.due<=? ORDER BY c.due,j.id LIMIT 32").map_err(error)?;
    let due = stmt
        .query_map([now], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    drop(stmt);
    for (id, org, project, title, original) in due {
        let thread = match original {
            Some(thread) => thread,
            None => {
                let space = if let Some(p) = project {
                    p
                } else {
                    let id = format!("today:{org}");
                    tx.execute("INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES(?,'today','Today',?)",params![id,org]).map_err(error)?;
                    id
                };
                let previous=tx.query_row("SELECT d.thread FROM journal_destinations d JOIN threads t ON d.thread=t.id WHERE d.space=? AND t.archived=0",[&space],|r|r.get::<_,String>(0)).optional().map_err(error)?;
                match previous {
                    Some(s) => s,
                    None => {
                        let thread:String=tx.query_row("INSERT INTO threads(space,title) VALUES(?,'Reminders') RETURNING id",[&space],|r|r.get(0)).map_err(error)?;
                        tx.execute("INSERT INTO journal_destinations(space,thread) VALUES(?,?) ON CONFLICT(space) DO UPDATE SET thread=excluded.thread",params![space,thread]).map_err(error)?;
                        thread
                    }
                }
            }
        };
        tx.execute(
            "INSERT INTO messages(thread,role,body) VALUES(?,'assistant',?)",
            params![thread, format!("⏰ {title}")],
        )
        .map_err(error)?;
        tx.execute(
            "UPDATE journal_captures SET delivered=? WHERE entry=?",
            params![now, id],
        )
        .map_err(error)?;
    }
    let next = tx
        .query_row(
            "SELECT min(due) FROM journal_captures WHERE delivered IS NULL",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(next)
}
