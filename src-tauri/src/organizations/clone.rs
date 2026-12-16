use base64::{engine::general_purpose::STANDARD, Engine};
use rustix::fs::{renameat_with, RenameFlags, CWD};
use serde::Deserialize;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use url::Url;
use zeroize::Zeroizing;

#[derive(Deserialize)]
struct Settings {
    accounts: Vec<Account>,
    git: Profiles,
}
#[derive(Deserialize)]
struct Profiles {
    profiles: Vec<Profile>,
}
#[derive(Deserialize)]
struct Profile {
    id: String,
    org: String,
    name: String,
    email: String,
    account: Option<String>,
}
#[derive(Deserialize)]
struct Account {
    id: String,
    #[serde(default, rename = "secretRef")]
    secret_ref: Option<String>,
    service: String,
    scope: Vec<String>,
    #[serde(default)]
    archived: bool,
    #[serde(default, rename = "needsReconnect")]
    needs_reconnect: bool,
}

pub(super) fn remote(url: &str) -> Result<(Url, String), String> {
    let url = Url::parse(url).map_err(|_| "Enter the repository HTTPS URL.")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Use a credential-free HTTPS repository URL.".into());
    }
    let name = url
        .path()
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .trim_end_matches(".git");
    if name.is_empty()
        || name.starts_with('.')
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err("The repository URL must include its folder name.".into());
    }
    let name = name.to_owned();
    Ok((url, name))
}

fn credential(
    settings: &Settings,
    org: &str,
    id: &str,
    url: &Url,
    secret: impl FnOnce(&str) -> Result<Zeroizing<Vec<u8>>, String>,
) -> Result<Zeroizing<Vec<u8>>, String> {
    let account = settings
        .accounts
        .iter()
        .find(|a| {
            !a.archived && !a.needs_reconnect && a.id == id && a.scope.iter().any(|s| s == org)
        })
        .ok_or("The Git account is outside this organization’s scope.")?;
    let origin = url.origin().ascii_serialization();
    if origin != account.service {
        return Err("The repository origin does not match the account service.".into());
    }
    let key = secret(account.secret_ref.as_deref().unwrap_or(id))?;
    if key.is_empty() {
        return Err("This account has no Git credential.".into());
    }
    Ok(key)
}
fn http_header(key: &[u8]) -> Zeroizing<String> {
    let mut credentials = Zeroizing::new(b"x-access-token:".to_vec());
    credentials.extend_from_slice(key);
    let mut header = Zeroizing::new("Authorization: Basic ".to_owned());
    STANDARD.encode_string(&credentials, &mut header);
    header
}
pub(super) struct BoundProfile {
    settings: Settings,
    profile: usize,
}
impl BoundProfile {
    pub(super) fn identity(&self) -> (&str, &str) {
        let profile = &self.settings.git.profiles[self.profile];
        (&profile.name, &profile.email)
    }
    pub(super) fn linked(&self) -> bool {
        self.settings.git.profiles[self.profile].account.is_some()
    }
    pub(super) fn key(
        &self,
        org: &str,
        url: &Url,
        secret: impl FnOnce(&str) -> Result<Zeroizing<Vec<u8>>, String>,
    ) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
        self.settings.git.profiles[self.profile]
            .account
            .as_deref()
            .map(|id| credential(&self.settings, org, id, url, secret))
            .transpose()
    }
}
pub(super) fn bound_profile(
    root: &crate::profile::ProfileRoot,
    org: &str,
    path: &Path,
) -> Result<Option<BoundProfile>, String> {
    let Some(raw) = root.read("organizations").map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let Some(rows) = raw["git"]["bindings"].as_array() else {
        return Ok(None);
    };
    let matches = |row: &&Value| row["org"] == org;
    let repository_root = super::project_git::line(path, &["rev-parse", "--show-toplevel"]).ok();
    let binding = rows
        .iter()
        .filter(matches)
        .find(|row| row["repository"].as_str() == path.to_str())
        .or_else(|| {
            repository_root.as_ref().and_then(|top| {
                rows.iter()
                    .filter(matches)
                    .find(|r| r["repository"].as_str() == Some(top.as_str()))
            })
        })
        .or_else(|| {
            rows.iter()
                .filter(matches)
                .find(|row| row["repository"].is_null())
        });
    let Some(binding) = binding else {
        return Ok(None);
    };
    let settings: Settings =
        serde_json::from_value(raw.clone()).map_err(|_| "Invalid Git settings.")?;
    let profile = settings
        .git
        .profiles
        .iter()
        .position(|p| p.org == org && binding["profile"] == p.id)
        .ok_or("The selected Git profile is unavailable.")?;
    Ok(Some(BoundProfile { settings, profile }))
}
pub(super) fn bound_key(
    root: &crate::profile::ProfileRoot,
    org: &str,
    path: &Path,
    url: &Url,
    secret: impl FnOnce(&str) -> Result<Zeroizing<Vec<u8>>, String>,
) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
    match bound_profile(root, org, path)? {
        Some(bound) => bound.key(org, url, secret),
        None => Ok(None),
    }
}
pub(super) fn bound_header(
    root: &crate::profile::ProfileRoot,
    org: &str,
    path: &Path,
    url: &Url,
) -> Result<Option<Zeroizing<String>>, String> {
    bound_header_with(root, org, path, url, |id| {
        super::vault::read_secret(&root.0, &super::vault::Keychain, id)
    })
}
pub fn bound_header_with(
    root: &crate::profile::ProfileRoot,
    org: &str,
    path: &Path,
    url: &Url,
    secret: impl FnOnce(&str) -> Result<Zeroizing<Vec<u8>>, String>,
) -> Result<Option<Zeroizing<String>>, String> {
    bound_key(root, org, path, url, secret).map(|key| key.map(|k| http_header(&k)))
}
pub fn clone_with(
    root: &Path,
    settings: &Value,
    org: &str,
    profile_id: &str,
    remote_url: &str,
    secret: impl FnOnce(&str) -> Result<Zeroizing<Vec<u8>>, String>,
    run: impl FnOnce(&mut Command, &Path) -> Result<(), String>,
) -> Result<PathBuf, String> {
    let (url, leaf) = remote(remote_url)?;
    let settings: Settings =
        serde_json::from_value(settings.clone()).map_err(|_| "No Git profiles are configured.")?;
    let profile = settings
        .git
        .profiles
        .iter()
        .find(|p| p.id == profile_id && p.org == org)
        .ok_or("Choose a Git profile in this organization.")?;
    let id = profile
        .account
        .as_deref()
        .ok_or("Link an HTTPS service account to the Git profile.")?;
    let origin = url.origin().ascii_serialization();
    let dest = root.join(leaf);
    if dest.try_exists().map_err(|e| e.to_string())? {
        return Err("The destination folder already exists.".into());
    }
    let stage = tempfile::Builder::new()
        .prefix(".t2e-clone-")
        .tempdir_in(root)
        .map_err(|e| e.to_string())?;
    let work = stage.path().join("repo");
    let empty = stage.path().join("template");
    std::fs::create_dir(&empty).map_err(|e| e.to_string())?;
    let header = http_header(&credential(&settings, org, id, &url, secret)?);
    let mut cmd = Command::new("/usr/bin/git");
    cmd.env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", stage.path())
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_ALLOW_PROTOCOL", "https")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_COUNT", "1")
        .env("GIT_CONFIG_KEY_0", format!("http.{origin}/.extraHeader"))
        .env("GIT_CONFIG_VALUE_0", header.as_str())
        .env("GIT_TEMPLATE_DIR", &empty)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .args([
            "-c",
            "http.followRedirects=false",
            "-c",
            "credential.helper=",
            "-c",
            "core.hooksPath=/dev/null",
            "clone",
            "--no-recurse-submodules",
            "--",
            url.as_str(),
        ])
        .arg(&work);
    run(&mut cmd, &work)?;
    super::git::write_identity(&work, &profile.name, &profile.email)?;
    renameat_with(CWD, &work, CWD, &dest, RenameFlags::NOREPLACE)
        .map_err(|_| "Could not install the clone. The destination may already exist.")?;
    Ok(dest)
}

#[tauri::command]
pub async fn clone_git_repository(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    organization: String,
    profile: String,
    url: String,
) -> Result<Option<PathBuf>, String> {
    let root = root.0.clone();
    let Some(parent) = rfd::AsyncFileDialog::new()
        .set_title("Choose the parent folder for the cloned repository")
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move||{
        let settings=crate::profile::ProfileRoot(root.clone()).read("organizations").map_err(|e|e.to_string())?.ok_or("No Git profiles.")?;
        clone_with(parent.path(),&settings,&organization,&profile,&url,|id|super::vault::read_secret(&root,&super::vault::Keychain,id),|cmd,_|{
            let _slot = crate::git_pool::acquire();
            if cmd.status().map_err(|_|"Could not start Git.")?.success(){Ok(())}else{Err("Clone failed. Check the repository address and the selected account’s access.".into())}
        }).map(Some)
    }).await.map_err(|e|e.to_string())?
}
