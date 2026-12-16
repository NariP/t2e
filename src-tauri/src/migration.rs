use crate::profile::ProfileRoot;
use std::{collections::BTreeMap, sync::Mutex};
use tauri::State;

mod accounts;
mod attachments;
mod bots;
mod generated;
mod preferences;
pub(crate) mod report;
#[cfg(test)]
mod tests;
mod workspace;

pub use workspace::Preview;

static SELECTION: Mutex<Option<workspace::Staged>> = Mutex::new(None);

#[tauri::command]
pub async fn migration_preview(
    root: State<'_, ProfileRoot>,
) -> Result<Option<workspace::Preview>, String> {
    let Some(folder) = rfd::AsyncFileDialog::new()
        .set_title("Choose a closed backup folder")
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    let path = folder.path().to_path_buf();
    let target = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || preview_selected(&target, &path).map(Some))
        .await
        .map_err(|e| e.to_string())?
}
pub fn preview_selected(
    target: &std::path::Path,
    selected: &std::path::Path,
) -> Result<workspace::Preview, String> {
    let path = selected.canonicalize().map_err(|e| e.to_string())?;
    if path.starts_with(target) || target.starts_with(&path) {
        return Err("Choose a separate backup folder.".into());
    }
    let staged = workspace::prepare(&path)?;
    let report = staged.preview.clone();
    *SELECTION
        .lock()
        .map_err(|_| "Could not hold the selected backup.")? = Some(staged);
    Ok(report)
}

pub fn apply_selected(
    target: &std::path::Path,
    ticket: &str,
    organizations: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, u64>, String> {
    let mut selection = SELECTION
        .lock()
        .map_err(|_| "Could not open the selected backup.")?;
    let staged = selection
        .as_ref()
        .filter(|s| s.preview.ticket == ticket)
        .ok_or("Preview the backup again.")?;
    let directory = ProfileRoot(target.to_path_buf())
        .read("organizations")
        .map_err(|e| e.to_string())?;
    let known = directory
        .as_ref()
        .and_then(|v| v["organizations"].as_array());
    for org in organizations.values() {
        let exists = known.map_or(org == "personal", |rows| {
            rows.iter().any(|row| row["id"].as_str() == Some(org))
        });
        if !exists {
            return Err("Choose an organization registered in this profile.".into());
        }
    }
    let mut db = crate::workspace::model::database(target)?;
    let added = workspace::apply(staged, &mut db, organizations)?;
    *selection = None;
    Ok(added)
}

#[tauri::command]
pub async fn migration_apply(
    root: State<'_, ProfileRoot>,
    ticket: String,
    organizations: BTreeMap<String, String>,
) -> Result<BTreeMap<String, u64>, String> {
    let target = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || apply_selected(&target, &ticket, &organizations))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
pub fn migration_cancel(ticket: String) -> Result<(), String> {
    let mut selection = SELECTION
        .lock()
        .map_err(|_| "Could not release the selected backup.")?;
    if selection
        .as_ref()
        .is_some_and(|s| s.preview.ticket == ticket)
    {
        *selection = None;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn migration_last_report(
    root: State<ProfileRoot>,
) -> Result<Option<serde_json::Value>, String> {
    report::last(&root.0)
}

#[tauri::command(async)]
pub fn migration_id_page(
    root: State<ProfileRoot>,
    kind: String,
    after: Option<String>,
) -> Result<report::IdPage, String> {
    let db = report::database(&root.0, "migration_ids")?
        .ok_or("No ID history has been recorded in this profile.")?;
    report::page(&db, &kind, after.as_deref(), 50)
}
