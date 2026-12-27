use super::{error, required, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::PathBuf;

pub(crate) fn connect(db: &Connection, org: &str, path: &str) -> Result<Value> {
    let folder = validate_folder(path)?;
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(error)?;
    let connected = connect_folder(&tx, org, &folder)?;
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
) -> Result<Value> {
    let org = required(org, 256)?;
    let name = folder
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("Choose a named project folder.")?;
    let path = folder.to_str().ok_or("Unsupported folder name.")?;
    let id: String = db.query_row("INSERT INTO spaces(kind,name,org,path) VALUES('project',?1,?2,?3) ON CONFLICT(path) DO UPDATE SET connected=1 WHERE org=excluded.org RETURNING id",params![name,org,path],|r|r.get(0)).optional().map_err(error)?.ok_or("Folder already belongs to another organization.")?;
    Ok(json!({"id":id}))
}
