pub mod background;
pub mod clone;
pub mod connector;
pub mod env_import;
pub mod gh_accounts;
pub mod gh_login;
pub mod git_routing;
pub mod github_cli;
pub mod process;
pub mod project_git;
pub mod renderer_git;
pub mod run_records;
pub mod terminal_keys;
pub mod vault;
pub mod vault_transfer;

#[tauri::command]
pub async fn store_key(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    id: String,
    value: String,
) -> Result<(), String> {
    let secret = zeroize::Zeroizing::new(value);
    let root = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        vault::write_secret(&root, &vault::Keychain, &id, secret.as_bytes())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub mod git;
pub mod git_actions;
use std::{
    path::PathBuf,
    sync::{Mutex, OnceLock},
};

fn git_folder() -> &'static Mutex<Option<PathBuf>> {
    static FOLDER: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
    FOLDER.get_or_init(Mutex::default)
}

#[tauri::command]
pub async fn choose_git_repository() -> Result<Option<PathBuf>, String> {
    let file = rfd::AsyncFileDialog::new()
        .set_title("Choose a Git repository")
        .pick_folder()
        .await;
    let selected = file
        .map(|f| f.path().canonicalize())
        .transpose()
        .map_err(|e| e.to_string())?;
    *git_folder()
        .lock()
        .map_err(|_| "Could not select a repository.")? = selected.clone();
    Ok(selected)
}

#[tauri::command]
pub async fn apply_git_profile(
    repository: PathBuf,
    name: String,
    email: String,
) -> Result<(), String> {
    if git_folder()
        .lock()
        .map_err(|_| "Could not access the selected repository.")?
        .as_ref()
        != Some(&repository)
    {
        return Err("Choose the repository before applying its Git profile.".into());
    }
    tauri::async_runtime::spawn_blocking(move || git::write_identity(&repository, &name, &email))
        .await
        .map_err(|e| e.to_string())?
}
