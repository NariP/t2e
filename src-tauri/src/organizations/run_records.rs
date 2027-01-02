use rusqlite::{params, Connection};
use serde_json::Value;
use std::path::Path;
type Result<T> = std::result::Result<T, String>;
use crate::err;
fn days(value: Option<&Value>) -> i64 {
    value
        .and_then(|v| v["runHistoryDays"].as_i64())
        .filter(|n| (0..=3650).contains(n))
        .unwrap_or(30)
}
pub fn prune(db: &Connection, days: i64) -> Result<()> {
    if days > 0 {
        db.execute("DELETE FROM memories WHERE id IN(SELECT memory_id AS memory FROM automatic_run_records WHERE created_at < unixepoch()-?*86400)",[days]).map_err(err)?;
    }
    Ok(())
}
pub(crate) fn pending_retention(db: &Connection) -> Result<Option<i64>> {
    let Some(root) = db.path().and_then(|path| Path::new(path).parent()) else {
        return Ok(None);
    };
    let due: bool = db
        .query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM automatic_prune WHERE id=1 AND day=unixepoch()/86400)",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    if due {
        let pref = crate::profile::ProfileRoot(root.to_owned())
            .read("preferences")
            .map_err(err)?;
        return Ok(Some(days(pref.as_ref())));
    }
    Ok(None)
}
pub(crate) fn prune_due(db: &Connection, retention: Option<i64>) -> Result<()> {
    if let Some(days) = retention {
        prune(db, days)?;
        db.execute("INSERT INTO automatic_prune(id,day) VALUES(1,unixepoch()/86400) ON CONFLICT(id) DO UPDATE SET day=excluded.day",[]).map_err(err)?;
    }
    Ok(())
}
pub fn policy_change(root: &Path, new: &Value) -> Result<()> {
    if !root.join("workspace.sqlite3").is_file() {
        return Ok(());
    }
    prune(&crate::workspace::model::database(root)?, days(Some(new)))
}
pub fn record(
    db: &Connection,
    thread: &str,
    request: &str,
    input: &str,
    answer: &str,
    retention: Option<i64>,
) -> Result<()> {
    prune_due(db, retention)?;
    let space:Option<String>=rusqlite::OptionalExtension::optional(db.query_row("SELECT s.id FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=?1 AND s.kind='project' AND s.connected=1 AND t.archived=0 AND NOT EXISTS(SELECT 1 FROM automatic_run_records WHERE request=?2)",params![thread,request],|r|r.get(0))).map_err(err)?;
    let Some(space) = space else { return Ok(()) };
    let compact = |s: &str, n: usize| {
        s.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(n)
            .collect::<String>()
    };
    let summary = format!("{}\n{}", compact(input, 150), compact(answer, 420));
    let memory = crate::workspace::model::memory_tools::add(db, &space, "run", &summary)?;
    db.execute("INSERT INTO automatic_run_records(memory_id,origin,request,created_at)VALUES(?,'automatic',?,unixepoch())",params![memory,request]).map_err(err)?;
    Ok(())
}
