use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::Arc,
};

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RunnerId {
    Claude,
    Codex,
    Gemini,
}

pub mod auth;
pub mod engines;
pub mod login;
mod node;
pub mod profiles;

pub(crate) fn find_program(executable: &str, bundles: &[&str]) -> Result<PathBuf, String> {
    let found = if executable == "node" {
        node::selected().map(|choice| choice.path)
    } else {
        candidates(executable, bundles).next()
    };
    found.ok_or_else(|| format!("Install the {} CLI, then try again.", executable))
}

fn candidates(executable: &str, bundles: &[&str]) -> impl Iterator<Item = PathBuf> + 'static {
    let mut paths: Vec<PathBuf> = std::env::var_os("PATH")
        .as_deref()
        .map(std::env::split_paths)
        .into_iter()
        .flatten()
        .filter(|path| path.is_absolute())
        .map(|path| path.join(executable))
        .collect();
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        paths.push(home.join(".local/bin").join(executable));
        if let Ok(versions) = fs::read_dir(home.join(".nvm/versions/node")) {
            let mut versions: Vec<_> = versions
                .flatten()
                .filter_map(|entry| {
                    let name = entry.file_name();
                    let version =
                        semver::Version::parse(name.to_str()?.trim_start_matches('v')).ok()?;
                    Some((version, entry.path()))
                })
                .collect();
            versions.sort_by(|a, b| b.0.cmp(&a.0));
            paths.extend(
                versions
                    .into_iter()
                    .map(|(_, path)| path.join("bin").join(executable)),
            );
        }
    }
    paths.extend(
        ["/opt/homebrew/bin", "/usr/local/bin"]
            .iter()
            .map(|path| Path::new(path).join(executable)),
    );
    paths.extend(bundles.iter().map(PathBuf::from));
    paths.into_iter().filter(|path| {
        fs::metadata(path)
            .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
    })
}
impl RunnerId {
    pub(crate) fn executable(self) -> Result<PathBuf, String> {
        if cfg!(test) {
            return Err("Unit tests do not look up installed runner CLIs.".into());
        }
        auth::auth_adapter(self).locate()
    }
}

fn personal() -> Result<(), String> {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("This isolated profile does not launch a personal CLI.".into());
    }
    Ok(())
}

fn publisher(app: tauri::AppHandle, root: PathBuf) -> login::Publish {
    use tauri::Emitter;
    Arc::new(move |event: &login::LoginEvent| {
        if event.state == login::LoginState::Succeeded {
            if let (Some(profile_id), Some(hint)) = (&event.profile_id, &event.account_hint) {
                let _ = profiles::set_account_hint(&root, profile_id, hint);
            }
            let _ = app.emit(profiles::EVENT, ());
        }
        let _ = app.emit(login::EVENT, event);
    })
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn onboarding_connect(
    app: tauri::AppHandle,
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    runner: RunnerId,
    profile_id: Option<String>,
) -> Result<(), String> {
    personal()?;
    let root_path = root.0.clone();
    blocking(move || {
        let adapter = auth::auth_adapter(runner);
        let profile = profiles::resolve_profile(&root_path, runner, profile_id.as_deref())?;
        let real_home = profiles::personal_home();
        adapter.prepare_profile_dir(&profile.dir, real_home.as_deref())?;
        login::Logins::shared().connect_in(
            adapter,
            &adapter.locate()?,
            login::ProfileScope {
                id: &profile.id,
                dir: &profile.dir,
                real_home: real_home.as_deref(),
            },
            publisher(app.clone(), root_path.clone()),
            login::LOGIN_TIMEOUT,
        )?;
        let check =
            adapter.check_subscription_in(&adapter.locate()?, &profile.dir, real_home.as_deref());
        if let Some(hint) = check.account_hint {
            let _ = profiles::set_account_hint(&root_path, &profile.id, &hint);
        }
        use tauri::Emitter;
        let _ = app.emit(profiles::EVENT, ());
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn onboarding_login_start(
    app: tauri::AppHandle,
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    runner: RunnerId,
    profile_id: Option<String>,
) -> Result<login::LoginStart, String> {
    personal()?;
    let root_path = root.0.clone();
    blocking(move || {
        let adapter = auth::auth_adapter(runner);
        let profile = profiles::resolve_profile(&root_path, runner, profile_id.as_deref())?;
        let real_home = profiles::personal_home();
        adapter.prepare_profile_dir(&profile.dir, real_home.as_deref())?;
        let started = login::Logins::shared().start_in(
            adapter,
            &adapter.locate()?,
            login::ProfileScope {
                id: &profile.id,
                dir: &profile.dir,
                real_home: real_home.as_deref(),
            },
            publisher(app.clone(), root_path.clone()),
            login::LOGIN_TIMEOUT,
        )?;
        if started.state == login::LoginState::Succeeded {
            let check = adapter.check_subscription_in(
                &adapter.locate()?,
                &profile.dir,
                real_home.as_deref(),
            );
            if let Some(hint) = check.account_hint {
                let _ = profiles::set_account_hint(&root_path, &profile.id, &hint);
            }
            use tauri::Emitter;
            let _ = app.emit(profiles::EVENT, ());
        }
        Ok(started)
    })
    .await
}

#[tauri::command]
pub async fn onboarding_login_cancel(id: String) -> Result<(), String> {
    blocking(move || login::Logins::shared().cancel(&id)).await
}

#[tauri::command]
pub async fn onboarding_login_submit_code(id: String, code: String) -> Result<(), String> {
    blocking(move || login::Logins::shared().submit_code(&id, &code)).await
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct ChromeProfile {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    account: Option<String>,
}

#[derive(Deserialize)]
struct ChromeState {
    profile: Option<ChromeDirectory>,
}

#[derive(Deserialize)]
struct ChromeDirectory {
    #[serde(default)]
    info_cache: BTreeMap<String, ChromeName>,
}

#[derive(Deserialize)]
struct ChromeName {
    name: Option<String>,
    user_name: Option<String>,
}

fn masked_account(email: &str) -> Option<String> {
    let (local, domain) = email.trim().split_once('@')?;
    let first = local.chars().next()?;
    if domain.is_empty() {
        return None;
    }
    Some(format!("{first}•••@{domain}"))
}

fn list_profiles(directory: &Path) -> Result<Vec<ChromeProfile>, String> {
    let state = match fs::File::open(directory.join("Local State")) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let data: ChromeState = serde_json::from_reader(std::io::BufReader::new(state))
        .map_err(|_| "Could not read Chrome profile names.".to_owned())?;
    Ok(data
        .profile
        .into_iter()
        .flat_map(|p| p.info_cache)
        .filter_map(|(id, profile)| {
            let name = profile.name.unwrap_or_default();
            if id.is_empty()
                || id.contains(['/', '\\'])
                || id == "."
                || id == ".."
                || name.trim().is_empty()
            {
                return None;
            }
            let account = profile.user_name.as_deref().and_then(masked_account);
            Some(ChromeProfile { id, name, account })
        })
        .collect())
}

#[tauri::command]
pub async fn onboarding_candidates() -> Result<Vec<ChromeProfile>, String> {
    let root = match std::env::var_os("T2E_PROFILE_ROOT") {
        Some(isolated) => PathBuf::from(isolated).join("chrome"),
        None => {
            PathBuf::from(std::env::var_os("HOME").ok_or("Cannot locate the user home directory")?)
                .join("Library/Application Support/Google/Chrome")
        }
    };
    tauri::async_runtime::spawn_blocking(move || list_profiles(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chrome_discovery_returns_profile_ids_names_and_masked_accounts_from_chosen_directory() {
        let dir = tempfile::tempdir().unwrap();
        assert!(list_profiles(dir.path()).unwrap().is_empty());
        fs::write(dir.path().join("Local State"),r#"{"profile":{"info_cache":{"Profile 1":{"name":"Work","user_name":"omitted@example.test"},"Default":{"name":"Personal"},"../profile":{"name":"Wrong"},"System Profile":{}}}}"#).unwrap();
        assert_eq!(
            serde_json::to_value(list_profiles(dir.path()).unwrap()).unwrap(),
            serde_json::json!([{"id":"Default","name":"Personal"},{"id":"Profile 1","name":"Work","account":"o•••@example.test"}])
        );
        fs::write(dir.path().join("Local State"), "{").unwrap();
        assert!(list_profiles(dir.path()).is_err());
    }
}
