use super::{
    clone::bound_key,
    git_actions::{location, origin},
    vault,
};
use crate::profile::ProfileRoot;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use zeroize::Zeroizing;
type Result<T> = std::result::Result<T, String>;
const QUERY: &str="query($owner:String!,$name:String!){viewer{login}repository(owner:$owner,name:$name){nameWithOwner viewerPermission}}";

pub fn inspect(
    root: &ProfileRoot,
    thread: &str,
    program: &Path,
    secret: impl FnOnce(&str) -> Result<Zeroizing<Vec<u8>>>,
    run: impl FnOnce(&mut Command) -> Result<Value>,
) -> Result<Value> {
    let repo = location(&root.0, thread)?;
    let remote = origin(&repo.cwd)?;
    if remote.origin().ascii_serialization() != "https://github.com" {
        return Err("Choose a github.com HTTPS repository.".into());
    }
    let segments: Vec<_> = remote.path().trim_matches('/').split('/').collect();
    let [owner, name] = segments.as_slice() else {
        return Err("Choose a GitHub owner/repository URL.".into());
    };
    let name = name.strip_suffix(".git").unwrap_or(name);
    if [*owner, name].into_iter().any(|v| {
        v.is_empty()
            || v.starts_with('.')
            || !v
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    }) {
        return Err("Invalid GitHub repository.".into());
    }
    let key = bound_key(root, &repo.org, &repo.source, &remote, secret)?
        .ok_or("Link a GitHub account to the repository or organization Git profile.")?;
    let token = std::str::from_utf8(&key).map_err(|_| "Invalid GitHub credential.")?;
    if !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("Invalid GitHub credential.".into());
    }
    let isolated = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(program);
    cmd.current_dir(isolated.path())
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", isolated.path())
        .env("GH_CONFIG_DIR", isolated.path())
        .env("GH_TOKEN", token)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .args([
            "api",
            "--hostname",
            "github.com",
            "graphql",
            "-f",
            &format!("query={QUERY}"),
            "-f",
            &format!("owner={owner}"),
            "-f",
            &format!("name={name}"),
        ]);
    let result = run(&mut cmd)?;
    let viewer = result
        .pointer("/data/viewer/login")
        .and_then(Value::as_str)
        .filter(|v| {
            !v.is_empty()
                && v.len() <= 100
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-[]".contains(&b))
        })
        .ok_or("GitHub did not confirm the selected account.")?;
    let repository = result
        .pointer("/data/repository/nameWithOwner")
        .and_then(Value::as_str)
        .filter(|v| v.eq_ignore_ascii_case(&format!("{owner}/{name}")))
        .ok_or("The selected account cannot access this repository.")?;
    Ok(json!({"login":viewer,"repository":repository}))
}
#[tauri::command]
pub async fn project_github_account(
    root: tauri::State<'_, ProfileRoot>,
    thread: String,
) -> Result<Value> {
    let root = ProfileRoot(root.0.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let program = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]
            .into_iter()
            .map(PathBuf::from)
            .find(|p| p.is_file())
            .ok_or("Install GitHub CLI to check the repository account.")?;
        inspect(
            &root,
            &thread,
            &program,
            |id| vault::read_secret(&root.0, &vault::Keychain, id),
            |cmd| {
                let out = cmd.output().map_err(|_| "Cannot start GitHub CLI.")?;
                if !out.status.success() {
                    return Err(
                        "GitHub CLI could not verify this repository with the selected account."
                            .into(),
                    );
                }
                serde_json::from_slice(&out.stdout)
                    .map_err(|_| "Invalid GitHub CLI response.".into())
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
