use rusqlite::{params, Connection};
use serde_json::Value;
use std::path::Path;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS automatic_run_records(memory INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,origin TEXT NOT NULL CHECK(origin='automatic'),request TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS automatic_run_date ON automatic_run_records(created_at);CREATE TABLE IF NOT EXISTS automatic_prune(id INTEGER PRIMARY KEY CHECK(id=1),day INTEGER NOT NULL);";
fn days(value: Option<&Value>) -> i64 {
    value
        .and_then(|v| v["runHistoryDays"].as_i64())
        .filter(|n| (0..=3650).contains(n))
        .unwrap_or(30)
}
pub fn prune(db: &Connection, days: i64) -> Result<()> {
    if days > 0 {
        db.execute("DELETE FROM memories WHERE id IN(SELECT memory FROM automatic_run_records WHERE created_at < unixepoch()-?*86400)",[days]).map_err(err)?;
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
        db.execute("INSERT INTO automatic_prune VALUES(1,unixepoch()/86400) ON CONFLICT(id) DO UPDATE SET day=excluded.day",[]).map_err(err)?;
    }
    Ok(())
}
pub fn policy_change(root: &Path, new: &Value) -> Result<()> {
    let path = root.join("workspace.sqlite3");
    if !path.is_file() {
        return Ok(());
    }
    let db = Connection::open(path).map_err(err)?;
    db.busy_timeout(std::time::Duration::from_secs(4))
        .map_err(err)?;
    crate::workspace::model::configure_connection(&db)?;
    let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='automatic_run_records')",[],|r|r.get(0)).map_err(err)?;
    if exists {
        prune(&db, days(Some(new)))?
    }
    Ok(())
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
    let space:Option<String>=rusqlite::OptionalExtension::optional(db.query_row("SELECT s.id FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=?1 AND s.kind='project' AND s.connected=1 AND t.archived=0 AND NOT EXISTS(SELECT 1 FROM automatic_run_records WHERE request=?2)",params![thread,request],|r|r.get(0))).map_err(err)?;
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
    db.execute(
        "INSERT INTO memories(space,category,body) VALUES(?,'run',?)",
        params![space, summary],
    )
    .map_err(err)?;
    db.execute("INSERT INTO automatic_run_records(memory,origin,request,created_at)VALUES(?,'automatic',?,unixepoch())",params![db.last_insert_rowid(),request]).map_err(err)?;
    Ok(())
}
