use serde_json::{json, Value};
use std::{fs, path::Path, process::Command};
use t2e::organizations::git_actions::RemoteTransfer;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn transfer(root: &Path, r: RemoteTransfer) -> Result<(), String> {
    if r.url.as_str() != "https://github.com/demo/example.git"
        || !root.join("fixture-marker").is_file()
    {
        return Err("Unexpected mock remote.".into());
    }
    if let Ok(expected) = fs::read_to_string(root.join("fixture-git-header.txt")) {
        let header = t2e::organizations::clone::bound_header_with(
            &t2e::profile::ProfileRoot(root.to_owned()),
            r.org,
            r.source,
            &r.url,
            |id| {
                t2e::organizations::vault::read_secret(
                    root,
                    &crate::organization_fixture::TestKey,
                    id,
                )
            },
        )?;
        if header.as_deref().map(String::as_str) != Some(expected.trim()) {
            return Err("Mock remote rejected the credential.".into());
        }
    }
    let remote = root.join("fixture-remote.git");
    if !remote
        .canonicalize()
        .map_err(err)?
        .starts_with(root.canonicalize().map_err(err)?)
    {
        return Err("Invalid fixture remote.".into());
    }
    let mut cmd = Command::new("/usr/bin/git");
    cmd.env_clear()
        .env("PATH", "/bin:/usr/bin")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_ALLOW_PROTOCOL", "file")
        .current_dir(r.stage)
        .args(["-c", "core.hooksPath=/dev/null"]);
    if r.push {
        cmd.arg("push");
        if let Some(lease) = r.lease {
            cmd.arg(lease);
        }
    } else {
        cmd.args(["fetch", "--no-tags"]);
    }
    if cmd
        .arg("--")
        .arg(remote)
        .arg(r.spec)
        .output()
        .map_err(err)?
        .status
        .success()
    {
        Ok(())
    } else {
        Err("Mock remote rejected update.".into())
    }
}
pub fn pulls(root: &Path, action: &t2e::artifacts::HttpAction) -> Result<Value, String> {
    let path = root.join("fixture-pulls.json");
    let mut rows: Vec<Value> =
        serde_json::from_slice(&fs::read(&path).map_err(err)?).map_err(err)?;
    let base = "/repos/demo/example/pulls";
    if action.url.path() == base && action.method == "GET" {
        return Ok(json!(rows));
    }
    let num = action
        .url
        .path()
        .strip_prefix(&format!("{base}/"))
        .and_then(|v| v.parse::<u64>().ok())
        .ok_or("Unexpected GitHub path")?;
    let row = rows
        .iter_mut()
        .find(|r| r["number"] == num)
        .ok_or("No such PR")?;
    let remote = root.join("fixture-remote.git");
    let name = row["head"]["ref"].as_str().ok_or("Missing head")?;
    let sha = Command::new("/usr/bin/git")
        .current_dir(remote)
        .args(["rev-parse", "--verify", &format!("refs/heads/{name}")])
        .output()
        .map_err(err)?;
    if !sha.status.success() {
        return Err("Missing mock branch".into());
    }
    row["head"]["sha"] = json!(String::from_utf8_lossy(&sha.stdout).trim());
    if action.method == "PATCH" {
        row["base"]["ref"] = action.body.as_ref().ok_or("Missing patch")?["base"].clone();
    }
    let result = row.clone();
    fs::write(path, serde_json::to_vec(&rows).map_err(err)?).map_err(err)?;
    Ok(result)
}
