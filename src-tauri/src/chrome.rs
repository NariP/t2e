pub mod engine;
pub mod links;
#[cfg(test)]
mod tests;
use crate::profile::ProfileRoot;
use serde::Serialize;
use serde_json::json;
use std::{
    env, io,
    path::{Path, PathBuf},
};
use t2e_chrome_host as host;
use tauri::{AppHandle, Manager, State};

fn home() -> Result<PathBuf, String> {
    env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or("Home directory is unavailable".into())
}
fn root_for_native() -> Result<PathBuf, String> {
    if let Some(root) = env::var_os("T2E_PROFILE_ROOT") {
        return Ok(root.into());
    }
    Ok(home()?
        .join("Library/Application Support")
        .join(crate::dev::bundle_identifier()))
}
pub fn run_native_host_if_requested() -> bool {
    let Some(origin) = env::args().nth(1) else {
        return false;
    };
    if !origin.starts_with("chrome-extension://") {
        return false;
    }
    let mut output = io::stdout();
    let result = root_for_native()
        .and_then(|root| host::forward_native(&root, &origin, io::stdin(), &mut output));
    if let Err(error) = result {
        let _ = host::write_frame(&mut output, &json!({"ok":false,"error":error}));
    }
    true
}
pub fn resume_if_registered(root: &Path) -> Result<(), String> {
    if root.join("chrome/pairings.json").is_file() {
        host::start_listener(root)?;
    }
    Ok(())
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairCode {
    code: String,
    expires_in_seconds: u32,
    package_path: PathBuf,
}
fn extension_package_path(app: &AppHandle) -> Result<PathBuf, String> {
    let packaged = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("chrome/t2e-chrome-extension.zip");
    if cfg!(debug_assertions) && !packaged.is_file() {
        let cwd = env::current_dir().map_err(|e| e.to_string())?;
        let base = if cwd.ends_with("src-tauri") {
            cwd.parent().unwrap_or(&cwd)
        } else {
            &cwd
        };
        Ok(base.join(".out/chrome-extension"))
    } else {
        Ok(packaged)
    }
}
fn reveal_extension_with(
    path: &Path,
    isolated: bool,
    open: impl FnOnce(&Path) -> Result<bool, String>,
) -> Result<(), String> {
    if isolated {
        return Err("Finder is disabled in isolated profiles".into());
    }
    if !path.exists() {
        return Err("Chrome extension package is unavailable".into());
    }
    if !open(path)? {
        return Err("Could not reveal the Chrome extension in Finder".into());
    }
    Ok(())
}
#[tauri::command(async)]
pub fn chrome_reveal_extension(app: AppHandle) -> Result<(), String> {
    let path = extension_package_path(&app)?;
    let isolated = crate::dev::isolated() || env::var_os("T2E_PROFILE_ROOT").is_some();
    reveal_extension_with(&path, isolated, |target| {
        std::process::Command::new("/usr/bin/open")
            .arg("-R")
            .arg(target)
            .status()
            .map(|status| status.success())
            .map_err(|e| e.to_string())
    })
}
#[tauri::command(async)]
pub fn chrome_pair_start(
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    organization_id: String,
    profile_id: String,
) -> Result<PairCode, String> {
    let package_path = extension_package_path(&app)?;
    pair_start(&root, &organization_id, &profile_id, package_path)
}
pub fn pair_start(
    root: &ProfileRoot,
    organization_id: &str,
    profile_id: &str,
    package_path: PathBuf,
) -> Result<PairCode, String> {
    let registry = if env::var_os("T2E_PROFILE_ROOT").is_some() {
        root.0.join("chrome/NativeMessagingHosts")
    } else {
        home()?.join("Library/Application Support/Google/Chrome/NativeMessagingHosts")
    };
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    host::start_listener(&root.0)?;
    let code = host::issue(&root.0, organization_id, profile_id, host::now())?;
    host::register(&registry, &exe)?;
    Ok(PairCode {
        code,
        expires_in_seconds: 300,
        package_path,
    })
}
#[tauri::command(async)]
pub fn chrome_pair_status(
    root: State<'_, ProfileRoot>,
    organization_id: String,
    profile_id: String,
) -> Result<String, String> {
    host::status(&root.0, &organization_id, &profile_id, host::now())
}
#[tauri::command(async)]
pub fn chrome_pair_revoke(
    root: State<'_, ProfileRoot>,
    organization_id: String,
    profile_id: String,
) -> Result<(), String> {
    host::revoke(&root.0, &organization_id, &profile_id)
}

pub(crate) fn conversation_group(
    root: &Path,
    org: &str,
    thread: &str,
) -> Result<(String, String), String> {
    crate::workspace::tools::validate_org(root, org)?;
    let hidden = crate::today::dialogue::privacy(root, org)?;
    let db = crate::workspace::model::database(root)?;
    let (space,title):(String,String)=db.query_row(
        "SELECT s.id,substr(t.title,1,60) FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=? AND (s.org=? OR (s.kind='today' AND s.id='today' AND s.org='')) AND t.archived=0 AND s.connected=1",
        rusqlite::params![thread,org],
        |r|Ok((r.get(0)?,r.get(1)?)),
    ).map_err(|_|"Choose a conversation in this organization")?;
    if hidden.contains(&space) {
        return Err("Choose a visible conversation.".into());
    }
    let key = crate::sha256_hex(serde_json::to_vec(&(org, thread)).map_err(|e| e.to_string())?);
    Ok((key, title))
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct ChromeReceipt {
    origin: String,
    step: String,
    state: String,
    at: u64,
}

#[tauri::command(async)]
pub fn chrome_review_receipts(
    root: State<ProfileRoot>,
    organization_id: String,
    thread_id: String,
) -> Result<Vec<ChromeReceipt>, String> {
    let (key, _) = conversation_group(&root.0, &organization_id, &thread_id)?;
    host::review_receipts(&root.0, &organization_id, &key, host::now())?
        .into_iter()
        .map(|v| serde_json::from_value(v).map_err(crate::err))
        .collect()
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChromeOpened {
    opened: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    org: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    profile_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    notice: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize)]
pub struct ChromeProfilePrompt {
    code: &'static str,
    message: &'static str,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum ChromeOpenError {
    Profile(ChromeProfilePrompt),
    Message(String),
}

fn open_error(root: &Path, error: String) -> ChromeOpenError {
    match links::guidance(&error, crate::language::Language::read(root)) {
        Some(message) => ChromeOpenError::Profile(ChromeProfilePrompt {
            code: "chrome_profile_required",
            message,
        }),
        None => ChromeOpenError::Message(error),
    }
}

#[tauri::command]
pub async fn chrome_open_url(
    root: State<'_, ProfileRoot>,
    organization_id: Option<String>,
    profile_id: Option<String>,
    thread_id: Option<String>,
    url: String,
) -> Result<ChromeOpened, ChromeOpenError> {
    let root = root.0.clone();
    let root_for_error = root.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let org = organization_id.as_deref().filter(|id| !id.is_empty());
        let Some(thread) = thread_id else {
            return links::open(&root, org, profile_id.as_deref(), &[url]);
        };
        let org = org.ok_or("Choose the conversation organization")?;
        let (key, title) = conversation_group(&root, org, &thread)?;
        host::open_in_group(
            &root,
            org,
            profile_id.as_deref(),
            &url,
            Some((&key, &title)),
            std::time::Duration::from_secs(6),
        )?;
        Ok(json!({"opened":1}))
    })
    .await
    .map_err(|e| ChromeOpenError::Message(e.to_string()))?
    .map_err(|error| open_error(&root_for_error, error))?;
    serde_json::from_value(result).map_err(|e| ChromeOpenError::Message(e.to_string()))
}
