use super::{error, required, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::PathBuf;

pub(super) fn setup(db: &mut Connection) -> Result<()> {
    let has = |db: &Connection| {
        db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='imported_project_folders')", [], |r| r.get::<_, bool>(0)).map_err(error)
    };
    if has(db)? {
        return Ok(());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    if !has(&tx)? {
        tx.execute_batch("CREATE TABLE IF NOT EXISTS migration_ids(kind TEXT NOT NULL,source TEXT NOT NULL,target TEXT NOT NULL,digest BLOB NOT NULL,PRIMARY KEY(kind,source));
          CREATE TABLE imported_project_folders(project TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE, approved INTEGER NOT NULL DEFAULT 0);
          INSERT INTO imported_project_folders(project) SELECT DISTINCT s.id FROM migration_ids m JOIN spaces s ON m.target=s.id WHERE m.kind='project' AND s.kind='project';
          UPDATE spaces SET connected=0 WHERE id IN (SELECT project FROM imported_project_folders);").map_err(error)?;
    }
    tx.commit().map_err(error)
}

pub(crate) fn connect(
    db: &Connection,
    org: &str,
    path: &str,
    imported: Option<&str>,
) -> Result<Value> {
    let folder = validate_folder(path)?;
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(error)?;
    let connected = connect_folder(&tx, org, &folder, imported)?;
    tx.commit().map_err(error)?;
    Ok(connected)
}

pub(super) fn validate_folder(path: &str) -> Result<PathBuf> {
    let folder = PathBuf::from(path.trim())
        .canonicalize()
        .map_err(|_| "Choose an existing folder.")?;
    if !folder.is_dir() {
        return Err("Choose a folder.".into());
    }
    Ok(folder)
}

pub(crate) fn connect_folder(
    db: &Connection,
    org: &str,
    folder: &std::path::Path,
    imported: Option<&str>,
) -> Result<Value> {
    let org = required(org, 256)?;
    let name = folder
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("Choose a named project folder.")?;
    let path = folder.to_str().ok_or("Unsupported folder name.")?;
    let id: String = if let Some(id) = imported {
        db.query_row("UPDATE spaces SET path=?3,connected=1 WHERE id=?1 AND org=?2 AND kind='project' AND id IN (SELECT project FROM imported_project_folders WHERE approved=0) RETURNING id",params![id,org,path],|r|r.get(0)).optional().map_err(error)?.ok_or("This imported project is unavailable in this organization.")?
    } else {
        db.query_row("INSERT INTO spaces(kind,name,org,path) VALUES('project',?1,?2,?3) ON CONFLICT(path) DO UPDATE SET connected=1 WHERE org=excluded.org RETURNING id",params![name,org,path],|r|r.get(0)).optional().map_err(error)?.ok_or("Folder already belongs to another organization.")?
    };
    db.execute(
        "UPDATE imported_project_folders SET approved=1 WHERE project=?",
        [&id],
    )
    .map_err(error)?;
    Ok(json!({"id":id}))
}
