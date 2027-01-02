use super::{
    clone::{self, BoundProfile},
    git_actions::run_location,
    project_git,
};
use crate::{profile::ProfileRoot, workspace::model};
use rusqlite::params;
use std::{
    ffi::OsString,
    fs,
    io::Write,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use url::Url;
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, String>;
pub type Secret<'a> = &'a dyn Fn(&str) -> Result<Zeroizing<Vec<u8>>>;
pub type Base<'a> = &'a dyn Fn(&str) -> Option<OsString>;

fn profile_notice(language: crate::language::Language) -> &'static str {
    language.text(
        "This organization has no Git profile.",
        "이 조직의 Git 프로필이 없어요",
    )
}

const FOLDER_DEPTH: usize = 2;
const FOLDER_REPOSITORIES: usize = 32;
const TOKEN_VARIABLES: [&str; 4] = [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
];

use crate::err;

pub struct Routing {
    variables: Vec<(String, Option<OsString>)>,
    secret: Option<Zeroizing<Vec<u8>>>,
    _files: Option<tempfile::TempDir>,
}
impl Routing {
    pub fn variables(&self) -> &[(String, Option<OsString>)] {
        &self.variables
    }
    pub fn apply(&self, cmd: &mut Command) {
        for (name, value) in &self.variables {
            match value {
                Some(value) => cmd.env(name, value),
                None => cmd.env_remove(name),
            };
        }
    }
    pub fn masks(&self) -> Vec<Zeroizing<Vec<u8>>> {
        self.secret.iter().cloned().collect()
    }
}

struct Remote {
    raw: String,
    verdict: Result<(Url, Zeroizing<Vec<u8>>)>,
}

fn remotes(cwd: &Path) -> Vec<String> {
    let Ok(raw) = project_git::command(
        cwd,
        &[
            "config",
            "--null",
            "--get-regexp",
            "^remote\\..*\\.(url|pushurl)$",
        ],
        64 * 1024,
    ) else {
        return vec![];
    };
    let mut urls: Vec<String> = raw
        .split(|b| *b == 0)
        .filter_map(|row| std::str::from_utf8(row).ok())
        .filter_map(|row| row.split_once('\n').map(|(_, url)| url.to_owned()))
        .filter(|url| !url.is_empty() && !url.chars().any(char::is_control))
        .collect();
    urls.sort();
    urls.dedup();
    urls
}

fn local_auth(repo: &Path) -> bool {
    let Ok(keys) = project_git::command(
        repo,
        &["config", "--local", "--includes", "--name-only", "--list"],
        256 * 1024,
    ) else {
        return true;
    };
    String::from_utf8_lossy(&keys).lines().any(|key| {
        let name = key.to_ascii_lowercase();
        name.starts_with("credential.")
            || (name.starts_with("http.") && name.ends_with(".extraheader"))
            || name == "core.sshcommand"
    })
}

fn pinned_login(repo: &Path) -> Option<String> {
    let raw = project_git::command(
        repo,
        &[
            "config",
            "--local",
            "--includes",
            "--null",
            "--get-regexp",
            "^credential\\.(.*\\.)?helper$",
        ],
        64 * 1024,
    )
    .ok()?;
    let mut logins: Vec<&str> = raw
        .split(|b| *b == 0)
        .filter_map(|row| std::str::from_utf8(row).ok())
        .filter_map(|row| row.split_once('\n'))
        .filter_map(|(_, helper)| clone::pinned_login(helper))
        .collect();
    logins.dedup();
    match logins.as_slice() {
        [login] => Some((*login).to_owned()),
        _ => None,
    }
}

fn pinned_gh(cwd: &Path, folder: bool) -> Option<String> {
    let repositories = if folder {
        project_git::repositories(cwd, FOLDER_DEPTH, FOLDER_REPOSITORIES)
    } else {
        vec![cwd.to_path_buf()]
    };
    let mut logins: Vec<String> = repositories
        .iter()
        .filter(|repo| local_auth(repo))
        .filter_map(|repo| pinned_login(repo))
        .collect();
    logins.sort();
    logins.dedup();
    match logins.as_slice() {
        [login] => Some(login.clone()),
        _ => None,
    }
}

fn run_folder(root: &Path) -> Result<tempfile::TempDir> {
    let parent = root.join("git-routing");
    fs::create_dir_all(&parent).map_err(err)?;
    fs::set_permissions(&parent, fs::Permissions::from_mode(0o700)).map_err(err)?;
    tempfile::Builder::new()
        .prefix("run-")
        .tempdir_in(&parent)
        .map_err(err)
}

fn gh_settings(dir: &Path, hosts: &[String], key: &[u8]) -> Result<PathBuf> {
    let gh = dir.join("gh");
    fs::create_dir(&gh).map_err(err)?;
    fs::set_permissions(&gh, fs::Permissions::from_mode(0o700)).map_err(err)?;
    private_file(&gh.join("config.yml"), b"version: \"1\"\n", 0o600)?;
    let mut hosts_file = Zeroizing::new(Vec::new());
    for host in hosts {
        hosts_file.extend_from_slice(format!("{host}:\n    oauth_token: ").as_bytes());
        hosts_file.extend_from_slice(key);
        hosts_file.extend_from_slice(b"\n    git_protocol: https\n");
    }
    private_file(&gh.join("hosts.yml"), &hosts_file, 0o600)?;
    Ok(gh)
}

fn with_pinned_gh(root: &Path, login: Option<&str>, mut routing: Routing) -> Routing {
    let Some(login) = login else {
        return routing;
    };
    let added = (|| -> Result<()> {
        let (host, key) =
            super::gh_accounts::host_token(crate::language::Language::read(root), login)?;
        let host = host
            .host_str()
            .ok_or("Unsupported GitHub host.")?
            .to_owned();
        if routing._files.is_none() {
            routing._files = Some(run_folder(root)?);
        }
        let dir = routing._files.as_ref().ok_or("Missing run folder.")?.path();
        let gh = gh_settings(dir, &[host], &key)?;
        routing
            .variables
            .push(("GH_CONFIG_DIR".into(), Some(gh.into_os_string())));
        for name in TOKEN_VARIABLES {
            routing.variables.push((name.into(), None));
        }
        routing.secret = Some(key);
        Ok(())
    })();
    if added.is_err() {
        routing
            .variables
            .retain(|(name, _)| name != "GH_CONFIG_DIR");
    }
    routing
}

fn folder_remotes(folder: &Path) -> Vec<String> {
    let mut urls: Vec<String> =
        project_git::repositories(folder, FOLDER_DEPTH, FOLDER_REPOSITORIES)
            .iter()
            .filter(|repo| !local_auth(repo))
            .flat_map(|repo| remotes(repo))
            .collect();
    urls.sort();
    urls.dedup();
    urls
}

fn address(raw: &str) -> Result<Url> {
    if let Ok((url, _)) = clone::remote(raw) {
        return Ok(url);
    }
    let url = Url::parse(raw).map_err(|_| "Use the repository's HTTPS address for this remote.")?;
    let loopback = match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain(name)) => name == "localhost",
        None => false,
    };
    if url.scheme() == "http"
        && loopback
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
    {
        return Ok(url);
    }
    Err("Use a credential-free HTTPS address for this remote.".into())
}

fn check(
    bound: &BoundProfile,
    org: &str,
    raw: &str,
    secret: Secret,
) -> Result<(Url, Zeroizing<Vec<u8>>)> {
    let url = address(raw)?;
    let key = bound
        .key(org, &url, secret)?
        .ok_or("This profile has no linked account.")?;
    if !key.iter().all(u8::is_ascii_graphic) {
        return Err("The linked account's credential is not a usable token.".into());
    }
    Ok((url, key))
}

fn scopes(url: &Url) -> Vec<String> {
    let full = url.as_str().trim_end_matches('/').to_owned();
    let mut out = vec![full.clone()];
    match full.strip_suffix(".git") {
        Some(bare) => out.push(bare.to_owned()),
        None => out.push(format!("{full}.git")),
    }
    out
}

fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

fn private_file(path: &Path, body: &[u8], mode: u32) -> Result<()> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(path)
        .map_err(err)?;
    file.write_all(body)
        .and_then(|()| file.flush())
        .map_err(err)
}

fn configure(file: &Path, entries: &[(String, String)]) -> Result<()> {
    for (key, value) in entries {
        let _slot = crate::git_pool::acquire();
        let status = crate::git_pool::command()
            .arg("config")
            .arg("--file")
            .arg(file)
            .args(["--add", key, value])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| "Git could not start.")?;
        if !status.success() {
            return Err("Could not prepare the run's Git settings.".into());
        }
    }
    Ok(())
}

fn included(base: Base) -> Vec<PathBuf> {
    if let Some(global) = base("GIT_CONFIG_GLOBAL") {
        return vec![PathBuf::from(global)];
    }
    let home = base("HOME").map(PathBuf::from);
    let xdg = base("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| home.as_ref().map(|h| h.join(".config")))
        .map(|p| p.join("git/config"));
    xdg.into_iter()
        .chain(home.map(|h| h.join(".gitconfig")))
        .collect()
}

pub fn clear_stale(root: &Path) -> std::io::Result<()> {
    let parent = root.join("git-routing");
    let entries = match fs::read_dir(&parent) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    for entry in entries {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with("run-") && entry.file_type()?.is_dir() {
            fs::remove_dir_all(entry.path())?;
        }
    }
    Ok(())
}

fn notify(root: &Path, thread: &str) -> Result<()> {
    use crate::language::Language;
    let db = model::database(root)?;
    let language = Language::read(root).base();
    let other = match language {
        Language::English | Language::Pack(_) => Language::Korean,
        Language::Korean => Language::English,
    };
    db.execute(
        "INSERT INTO messages(thread_id,role,body) SELECT ?1,'system',?2 WHERE NOT EXISTS(SELECT 1 FROM messages WHERE thread_id=?1 AND role='system' AND body IN (?2,?3))",
        params![
            thread,
            profile_notice(language),
            profile_notice(other),
        ],
    )
    .map_err(err)?;
    Ok(())
}

fn denial(reason: &str) -> String {
    format!("t2e: Not run because this repository's Git profile account cannot send to this remote. {reason}")
}

pub fn prepare(root: &Path, thread: &str, secret: Secret, base: Base) -> Result<Option<Routing>> {
    let Ok(loc) = run_location(root, thread) else {
        return Ok(None);
    };
    route(
        root,
        &loc.org,
        &loc.source,
        &loc.cwd,
        Some(thread),
        secret,
        base,
    )
}

pub fn prepare_project(
    root: &Path,
    project: &str,
    secret: Secret,
    base: Base,
) -> Result<Option<Routing>> {
    let db = model::database(root)?;
    let Ok((path, org)) = db.query_row(
        "SELECT path,org FROM spaces WHERE id=?1 AND kind='project' AND connected=1",
        [project],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    ) else {
        return Ok(None);
    };
    let Ok(source) = PathBuf::from(&path).canonicalize() else {
        return Ok(None);
    };
    let cwd = match project_git::line(&source, &["rev-parse", "--show-toplevel"]) {
        Ok(top) => match PathBuf::from(top).canonicalize() {
            Ok(top) => top,
            Err(_) => return Ok(None),
        },
        Err(_) => source.clone(),
    };
    route(root, &org, &source, &cwd, None, secret, base)
}

fn route(
    root: &Path,
    org: &str,
    source: &Path,
    cwd: &Path,
    thread: Option<&str>,
    secret: Secret,
    base: Base,
) -> Result<Option<Routing>> {
    let folder =
        project_git::line(cwd, &["rev-parse", "--is-inside-work-tree"]).as_deref() != Ok("true");
    let pinned = pinned_gh(cwd, folder);
    let bound = match clone::bound_profile(&ProfileRoot(root.to_owned()), org, source) {
        Ok(Some(bound)) => Ok(bound),
        Ok(None) => {
            if let Some(thread) = thread {
                notify(root, thread)?;
            }
            let bare = Routing {
                variables: vec![],
                secret: None,
                _files: None,
            };
            let routed = with_pinned_gh(root, pinned.as_deref(), bare);
            return Ok((!routed.variables.is_empty()).then_some(routed));
        }
        Err(reason) => Err(reason),
    };
    let identity = bound.as_ref().ok().and_then(BoundProfile::identity);
    let mut variables: Vec<(String, Option<OsString>)> = vec![];
    if let Some((name, email)) = identity.filter(|_| !folder) {
        for (key, value) in [
            ("GIT_AUTHOR_NAME", name),
            ("GIT_AUTHOR_EMAIL", email),
            ("GIT_COMMITTER_NAME", name),
            ("GIT_COMMITTER_EMAIL", email),
        ] {
            variables.push((key.into(), Some(value.into())));
        }
    }
    let identity_only = Routing {
        variables: variables.clone(),
        secret: None,
        _files: None,
    };
    let linked = !bound.as_ref().is_ok_and(|b| !b.linked());
    let found = match (linked, folder) {
        (false, _) => vec![],
        (true, true) => folder_remotes(cwd),
        (true, false) => remotes(cwd),
    };
    let checked: Vec<Remote> = found
        .into_iter()
        .map(|raw| {
            let verdict = bound
                .as_ref()
                .map_err(Clone::clone)
                .and_then(|bound| check(bound, org, &raw, secret));
            Remote { raw, verdict }
        })
        .collect();
    let folder_identity = identity.filter(|_| folder);
    if checked.is_empty() && folder_identity.is_none() {
        return Ok(Some(with_pinned_gh(root, pinned.as_deref(), identity_only)));
    }
    let files = run_folder(root)?;
    let dir = files.path();
    let global = dir.join("gitconfig");
    let mut entries: Vec<(String, String)> = included(base)
        .into_iter()
        .filter_map(|p| {
            p.to_str()
                .map(|p| ("include.path".to_owned(), p.to_owned()))
        })
        .collect();
    if let Some((name, email)) = folder_identity {
        entries.push(("user.name".into(), name.into()));
        entries.push(("user.email".into(), email.into()));
    }
    let mut key: Option<Zeroizing<Vec<u8>>> = None;
    let mut hosts: Vec<String> = vec![];
    let mut denied: Vec<String> = vec![];
    let mut overrides = Vec::new();
    for remote in &checked {
        match &remote.verdict {
            Ok((url, value)) => {
                if key.is_none() {
                    key = Some(value.clone());
                }
                let cred = dir.join("credential");
                let helper = format!(
                    "!f() {{ test \"$1\" = get && /bin/cat {}; }}; f",
                    shell_quote(cred.to_str().ok_or("Unsupported profile path.")?)
                );
                for scope in scopes(url) {
                    if bound.as_ref().is_ok_and(|b| b.explicit) {
                        overrides.push((format!("http.{scope}.extraHeader"), String::new()));
                        overrides.push((format!("credential.{scope}.helper"), String::new()));
                        overrides.push((format!("credential.{scope}.helper"), helper.clone()));
                        continue;
                    }
                    entries.push((format!("credential.{scope}.helper"), String::new()));
                    entries.push((format!("credential.{scope}.helper"), helper.clone()));
                }
                if let Some(host) = url.host_str().map(str::to_owned) {
                    if !hosts.contains(&host) {
                        hosts.push(host);
                    }
                }
            }
            Err(reason) => {
                entries.push((
                    format!("url.t2e-denied::{}.insteadOf", denied.len()),
                    remote.raw.clone(),
                ));
                denied.push(denial(reason));
            }
        }
    }
    if !overrides.is_empty() {
        variables.push((
            "GIT_CONFIG_COUNT".into(),
            Some(overrides.len().to_string().into()),
        ));
        for (i, (key, value)) in overrides.into_iter().enumerate() {
            variables.push((format!("GIT_CONFIG_KEY_{i}"), Some(key.into())));
            variables.push((format!("GIT_CONFIG_VALUE_{i}"), Some(value.into())));
        }
    }
    configure(&global, &entries)?;
    variables.push(("GIT_CONFIG_GLOBAL".into(), Some(global.into_os_string())));
    if let Some(key) = &key {
        let mut body = Zeroizing::new(b"username=x-access-token\npassword=".to_vec());
        body.extend_from_slice(key);
        body.push(b'\n');
        private_file(&dir.join("credential"), &body, 0o600)?;
        let gh = gh_settings(dir, &hosts, key)?;
        variables.push(("GH_CONFIG_DIR".into(), Some(gh.into_os_string())));
    }
    if !denied.is_empty() {
        let bin = dir.join("bin");
        fs::create_dir(&bin).map_err(err)?;
        let mut helper = "#!/bin/sh\ncase \"$2\" in\n".to_owned();
        for (index, reason) in denied.iter().enumerate() {
            helper.push_str(&format!(
                "{index}) printf '%s\\n' {} >&2 ;;\n",
                shell_quote(reason)
            ));
        }
        helper.push_str("esac\nexit 128\n");
        private_file(&bin.join("git-remote-t2e-denied"), helper.as_bytes(), 0o700)?;
        if key.is_none() {
            private_file(
                &bin.join("gh"),
                format!(
                    "#!/bin/sh\nprintf '%s\\n' {} >&2\nexit 1\n",
                    shell_quote(&denied[0])
                )
                .as_bytes(),
                0o700,
            )?;
        }
        let path = base("PATH").unwrap_or_default();
        let joined = std::env::join_paths(std::iter::once(bin).chain(std::env::split_paths(&path)))
            .map_err(err)?;
        variables.push(("PATH".into(), Some(joined)));
    }
    if key.is_some() || !denied.is_empty() {
        for name in TOKEN_VARIABLES {
            variables.push((name.into(), None));
        }
        if key.is_none() {
            let empty = dir.join("gh-none");
            fs::create_dir(&empty).map_err(err)?;
            variables.push(("GH_CONFIG_DIR".into(), Some(empty.into_os_string())));
        }
    }
    let untouched_gh = key.is_none() && denied.is_empty();
    let routing = Routing {
        variables,
        secret: key,
        _files: Some(files),
    };
    Ok(Some(if untouched_gh {
        with_pinned_gh(root, pinned.as_deref(), routing)
    } else {
        routing
    }))
}

#[cfg(test)]
#[path = "git_routing_tests.rs"]
mod tests;
