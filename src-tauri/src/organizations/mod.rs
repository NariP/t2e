pub mod background;
pub mod clone;
mod code_folder;
pub mod connector;
pub mod env_import;
pub mod gh_accounts;
pub mod gh_login;
pub mod git_routing;
pub mod github_cli;
pub mod pages;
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
