use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
pub struct IdPage {
    pub rows: Vec<(String, String)>,
    pub next: Option<String>,
}

pub(super) fn database(profile: &Path, table: &str) -> Result<Option<Connection>, String> {
    let path = profile.join("workspace.sqlite3");
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)",
            [table],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(exists.then_some(db))
}

pub(super) fn last(profile: &Path) -> Result<Option<serde_json::Value>, String> {
    let Some(db) = database(profile, "migration_last_report")? else {
        return Ok(None);
    };
    let raw: String = db
        .query_row(
            "SELECT report FROM migration_last_report WHERE singleton=1",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&raw)
        .map(Some)
        .map_err(|e| e.to_string())
}

pub(super) fn page(
    db: &Connection,
    kind: &str,
    after: Option<&str>,
    size: usize,
) -> Result<IdPage, String> {
    let query_limit = i64::try_from(size + 1).map_err(|e| e.to_string())?;
    let mut query = db.prepare(
        "SELECT source, CASE kind WHEN 'generated' THEN target || '/' || CAST(digest AS TEXT) ELSE target END
         FROM migration_ids WHERE kind=? AND source>? ORDER BY source LIMIT ?",
    ).map_err(|e|e.to_string())?;
    let mut rows = query
        .query_map(params![kind, after.unwrap_or_default(), query_limit], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    let next = if rows.len() > size {
        rows.pop();
        rows.last().map(|row| row.0.clone())
    } else {
        None
    };
    Ok(IdPage { rows, next })
}
