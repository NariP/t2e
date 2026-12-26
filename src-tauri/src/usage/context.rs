use super::{err, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Default, Serialize)]
pub struct Meter {
    pub used: Option<i64>,
    pub window: Option<i64>,
    pub cached: Option<i64>,
    pub input: Option<i64>,
}
impl Meter {
    pub fn save(&self, db: &Connection, id: &str) -> Result<()> {
        let tx = crate::workspace::model::completion_transaction(
            db,
            crate::workspace::model::Saving::ContextUsage,
        )?;
        tx.execute("INSERT INTO conversation_context(thread_id,used,window,cached,input) VALUES(?,?,?,?,?) ON CONFLICT(thread_id) DO UPDATE SET used=excluded.used,window=excluded.window,cached=excluded.cached,input=excluded.input",
            params![id,self.used,self.window,self.cached,self.input]).map_err(err)?;
        tx.commit().map_err(err)
    }
}
pub fn get(db: &Connection, id: &str) -> Result<Option<Meter>> {
    db.query_row(
        "SELECT used,window,cached,input FROM conversation_context WHERE thread_id=?",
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
