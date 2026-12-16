use super::{
    isolated, lock,
    outputs::{self, Output},
    Maintenance, ProfileRoot, Result,
};
use rusqlite::OptionalExtension;
use std::{
    path::{Path, PathBuf},
    process::Command,
};
use tauri::State;
pub(super) struct Confirmed {
    ticket: String,
    project: String,
    item: Output,
}
pub(crate) fn project_folder(root: &Path, id: &str) -> Result<PathBuf> {
    let db = crate::workspace::model::database(root)?;
    let s: String = db
        .query_row(
            "SELECT path FROM spaces WHERE kind='project' AND connected=1 AND id=?",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or("Project is not connected")?;
    Ok(s.into())
}
#[tauri::command(async)]
pub fn output_list(root: State<ProfileRoot>, project: String) -> Result<Vec<Output>> {
    outputs::outputs(&project_folder(&root.0, &project)?)
}
#[tauri::command(async)]
pub fn output_chunk(
    root: State<ProfileRoot>,
    project: String,
    item: Output,
    index: u64,
) -> Result<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(outputs::read_chunk(
        &project_folder(&root.0, &project)?,
        &item,
        index,
    )?))
}
#[tauri::command(async)]
pub fn output_reveal(root: State<ProfileRoot>, project: String, item: Output) -> Result<()> {
    let path = outputs::checked_path(&project_folder(&root.0, &project)?, &item)?;
    if isolated() {
        return Err("Finder is disabled in isolated profiles".into());
    }
    let success = Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
        .status()
        .map_err(|e| e.to_string())?
        .success();
    if !success {
        return Err("Could not reveal result in Finder".into());
    }
    Ok(())
}
#[tauri::command(async)]
pub fn output_review(
    root: State<ProfileRoot>,
    state: State<Maintenance>,
    project: String,
    item: Output,
) -> Result<String> {
    outputs::checked_path(&project_folder(&root.0, &project)?, &item)?;
    let ticket = uuid::Uuid::new_v4().to_string();
    *lock(&state.output)? = Some(Confirmed {
        ticket: ticket.clone(),
        project,
        item,
    });
    Ok(ticket)
}
#[tauri::command(async)]
pub fn output_trash(
    root: State<ProfileRoot>,
    state: State<Maintenance>,
    ticket: String,
) -> Result<()> {
    let mut guard = lock(&state.output)?;
    if guard.as_ref().is_none_or(|v| v.ticket != ticket) {
        return Err("Review the result again".into());
    }
    let request = guard.take().ok_or("Missing confirmation")?;
    let path = outputs::checked_path(&project_folder(&root.0, &request.project)?, &request.item)?;
    if isolated() {
        return Err("Finder Trash is disabled in isolated profiles".into());
    }
    trash::delete(path).map_err(|e| e.to_string())
}
