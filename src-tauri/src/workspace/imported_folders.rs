use super::{error, required, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::PathBuf;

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
        db.query_row("UPDATE spaces SET path=?3,connected=1 WHERE id=?1 AND org=?2 AND kind='project' AND id IN (SELECT project_id AS project FROM imported_project_folders WHERE approved=0) RETURNING id",params![id,org,path],|r|r.get(0)).optional().map_err(error)?.ok_or("This imported project is unavailable in this organization.")?
    } else {
        db.query_row("INSERT INTO spaces(kind,name,org,path) VALUES('project',?1,?2,?3) ON CONFLICT(path) DO UPDATE SET connected=1 WHERE org=excluded.org RETURNING id",params![name,org,path],|r|r.get(0)).optional().map_err(error)?.ok_or("Folder already belongs to another organization.")?
    };
    db.execute(
        "UPDATE imported_project_folders SET approved=1 WHERE project_id=?",
        [&id],
    )
    .map_err(error)?;
    Ok(json!({"id":id}))
}
