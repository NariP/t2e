use super::{err, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS conversation_context(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,used INTEGER,window INTEGER,cached INTEGER,input INTEGER);";
#[derive(Default, Serialize)]
pub struct Meter {
    pub used: Option<i64>,
    pub window: Option<i64>,
    pub cached: Option<i64>,
    pub input: Option<i64>,
}
impl Meter {
    pub fn save(&self, db: &Connection, id: &str) -> Result<()> {
        let tx = crate::workspace::model::completion_transaction(db, "대화 맥락 사용량을")?;
        tx.execute("INSERT INTO conversation_context VALUES(?,?,?,?,?) ON CONFLICT(thread) DO UPDATE SET used=excluded.used,window=excluded.window,cached=excluded.cached,input=excluded.input",
            params![id,self.used,self.window,self.cached,self.input]).map_err(err)?;
        tx.commit().map_err(err)
    }
}
pub fn get(db: &Connection, id: &str) -> Result<Option<Meter>> {
    db.query_row(
        "SELECT used,window,cached,input FROM conversation_context WHERE thread=?",
        [id],
        |r| {
            Ok(Meter {
                used: r.get(0)?,
                window: r.get(1)?,
                cached: r.get(2)?,
                input: r.get(3)?,
            })
        },
    )
    .optional()
    .map_err(err)
}
