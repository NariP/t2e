use crate::language::Language;
use std::{ffi::OsStr, path::PathBuf, process::Command};
use zeroize::Zeroizing;

const HOST: &str = "github.com";

fn failure(language: Language) -> &'static str {
    language.text(
        "Reconnect the selected GitHub account to verify its credentials.",
        "선택한 GitHub 계정의 인증을 확인할 수 없어요. 계정을 다시 연결해 주세요.",
    )
}
pub(crate) fn valid_login(login: &str) -> bool {
    !login.is_empty()
        && login.len() <= 39
        && !login.starts_with('-')
        && !login.ends_with('-')
        && login
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

#[cfg(test)]
thread_local! {
 pub(super) static FAKE: std::cell::RefCell<Option<(PathBuf,String)>>=const{std::cell::RefCell::new(None)};
}

fn command(language: Language) -> Result<(Command, String), String> {
    #[cfg(test)]
    if let Some((path, origin)) = FAKE.with_borrow(Clone::clone) {
        let mut fake = Command::new(&path);
        fake.env_clear()
            .env("HOME", path.parent().unwrap())
            .env("PATH", "/usr/bin:/bin");
        return Ok((fake, origin));
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    let program: PathBuf = super::gh_login::find_gh(language, &path).or_else(|_| {
        super::gh_login::find_gh(language, OsStr::new("/opt/homebrew/bin:/usr/local/bin"))
    })?;
    let mut cmd = Command::new(program);
    cmd.env_clear()
        .current_dir("/")
        .env("PATH", "/usr/bin:/bin")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1");
    for key in ["HOME", "GH_CONFIG_DIR", "XDG_CONFIG_HOME"] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    Ok((cmd, super::github_cli::ORIGIN.into()))
}

pub(super) fn host_token(
    language: Language,
    login: &str,
) -> Result<(url::Url, Zeroizing<Vec<u8>>), String> {
    let (_, origin) = command(language)?;
    let host = url::Url::parse(&origin).map_err(|_| failure(language))?;
    let key = token(language, &host, login)?;
    Ok((host, key))
}

pub(super) fn accounts(language: Language) -> Result<Vec<String>, String> {
    let (mut cmd, _) = command(language)?;
    let output = crate::git_pool::query(cmd.args([
        "auth",
        "status",
        "--hostname",
        HOST,
        "--json",
        "hosts",
        "--jq",
        ".hosts[][] | select(.login != null) | .login",
    ]))
    .map_err(|_| failure(language))?;
    let mut names = Vec::new();
    for name in output.lines().map(str::trim).filter(|s| valid_login(s)) {
        if !names.iter().any(|v| v == name) {
            names.push(name.to_owned());
        }
    }
    Ok(names)
}

#[tauri::command]
pub async fn gh_accounts(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
) -> Result<Vec<String>, String> {
    let language = Language::read(&root.0);
    tauri::async_runtime::spawn_blocking(move || accounts(language))
        .await
        .map_err(|_| failure(language))?
}

pub(super) fn token(
    language: Language,
    url: &url::Url,
    login: &str,
) -> Result<Zeroizing<Vec<u8>>, String> {
    let (mut cmd, origin) = command(language)?;
    if !valid_login(login) || url.origin().ascii_serialization() != origin {
        return Err(failure(language).into());
    }
    let token = Zeroizing::new(
        crate::git_pool::query(cmd.args(["auth", "token", "--user", login, "--hostname", HOST]))
            .map_err(|_| failure(language))?,
    );
    let value = token.trim();
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(failure(language).into());
    }
    Ok(Zeroizing::new(value.as_bytes().to_vec()))
}
