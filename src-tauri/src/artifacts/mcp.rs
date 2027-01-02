use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use url::Url;
const PRESETS: &str = include_str!("../../declarations/mcp-presets.json");

#[derive(Deserialize)]
struct Preset {
    id: String,
    url: Value,
    runners: Vec<Runner>,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Runner {
    Codex,
    Claude,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Operation {
    List,
    PresetStatus { id: String },
    PresetLogin { id: String },
    Login { name: String, url: String },
    Status { name: String, url: String },
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Server {
    name: String,
    url: Option<String>,
    status: String,
}
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
}
fn endpoint(value: &Value) -> Option<String> {
    let raw = value.as_str()?;
    let url = Url::parse(raw).ok()?;
    if url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
    {
        Some(url.to_string())
    } else {
        None
    }
}
type Result<T> = std::result::Result<T, String>;
fn claude_file(profile_dir: Option<&Path>) -> Result<PathBuf> {
    let dir = profile_dir
        .map(Path::to_path_buf)
        .or_else(|| std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from));
    dir.map(|p| p.join(".claude.json"))
        .or_else(|| std::env::var_os("HOME").map(|p| PathBuf::from(p).join(".claude.json")))
        .ok_or_else(|| "Claude configuration is unavailable".into())
}
fn read_claude(path: &Path) -> Result<Vec<Server>> {
    let file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(_) => return Err("Cannot open Claude's MCP settings".into()),
    };
    let mut bytes = zeroize::Zeroizing::new(Vec::new());
    file.take(8_000_001)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read Claude's MCP settings")?;
    if bytes.len() > 8_000_000 {
        return Err("Claude's configuration exceeds the size limit.".into());
    }
    let settings: Value =
        serde_json::from_slice(&bytes).map_err(|_| "Cannot parse Claude's MCP settings")?;
    let mut list = vec![];
    if let Some(servers) = settings["mcpServers"].as_object() {
        for (name, config) in servers {
            if !valid_name(name) {
                continue;
            }
            let url = if matches!(config["type"].as_str(), Some("http" | "sse"))
                && config.get("headersHelper").is_none()
            {
                endpoint(&config["url"])
            } else {
                None
            };
            list.push(Server {
                name: name.clone(),
                url,
                status: "configured".into(),
            });
        }
    }
    Ok(list)
}
fn list(
    path: &Path,
    runner: Runner,
    cli: &mut impl FnMut(Runner, &[&str]) -> Result<String>,
) -> Result<Vec<Server>> {
    if runner == Runner::Claude {
        return read_claude(path);
    }
    let stdout = zeroize::Zeroizing::new(cli(runner, &["mcp", "list", "--json"])?);
    let raw: Value = serde_json::from_str(&stdout).map_err(|_| "Invalid MCP list from Codex")?;
    let mut rows = vec![];
    for entry in raw
        .as_array()
        .ok_or("Invalid MCP list from Codex")?
        .iter()
        .take(200)
    {
        let Some(name) = entry["name"].as_str().filter(|s| valid_name(s)) else {
            continue;
        };
        let transport = &entry["transport"];
        let url = if matches!(
            transport["type"].as_str(),
            Some("streamable_http" | "http" | "sse")
        ) {
            endpoint(&transport["url"])
        } else {
            None
        };
        let status = if entry["enabled"] == false {
            "disabled"
        } else {
            match entry["auth_status"].as_str() {
                Some("o_auth" | "oauth" | "bearer_token") => "authenticated",
                Some("not_logged_in") => "login required",
                _ => "configured",
            }
        };
        rows.push(Server {
            name: name.into(),
            url,
            status: status.into(),
        });
    }
    Ok(rows)
}
pub fn dispatch(
    path: &Path,
    runner: Runner,
    op: Operation,
    cli: impl FnMut(Runner, &[&str]) -> Result<String>,
) -> Result<Value> {
    dispatch_with_presets(path, runner, &op, PRESETS, cli)
}

fn dispatch_with_presets(
    path: &Path,
    runner: Runner,
    op: &Operation,
    presets: &str,
    mut cli: impl FnMut(Runner, &[&str]) -> Result<String>,
) -> Result<Value> {
    let preset_url;
    let (name, url) = match op {
        Operation::List => return Ok(json!(list(path, runner, &mut cli)?)),
        Operation::Login { name, url } | Operation::Status { name, url } => {
            (name.as_str(), url.as_str())
        }
        Operation::PresetLogin { id } | Operation::PresetStatus { id } => {
            let preset = serde_json::from_str::<Vec<Preset>>(presets)
                .map_err(|_| "Invalid MCP presets.")?
                .into_iter()
                .find(|p| p.id == *id && p.runners.contains(&runner))
                .ok_or("The MCP preset is unavailable for this runner.")?;
            if !valid_name(id) {
                return Err("Invalid MCP preset name.".into());
            }
            preset_url = endpoint(&preset.url).ok_or("Invalid MCP preset endpoint.")?;
            (id.as_str(), preset_url.as_str())
        }
    };
    let mut rows = list(path, runner, &mut cli)?;
    let mut found = rows.iter().find(|v| v.name == name);
    if found.is_none() && matches!(op, Operation::PresetLogin { .. }) {
        let args = if runner == Runner::Codex {
            vec!["mcp", "add", name, "--url", url]
        } else {
            vec![
                "mcp",
                "add",
                "--scope",
                "user",
                "--transport",
                "http",
                name,
                url,
            ]
        };
        cli(runner, &args)?;
        rows = list(path, runner, &mut cli)?;
        found = rows.iter().find(|v| v.name == name);
    }
    let Some(server) = found else {
        if matches!(op, Operation::PresetStatus { .. }) {
            return Ok(json!([{"name":name,"url":url,"status":"missing"}]));
        }
        return Err("The MCP server is missing from this runner.".into());
    };
    if server.url.as_deref() != Some(url) || server.status == "disabled" || !valid_name(name) {
        return Err("The registered MCP endpoint changed or does not support this login.".into());
    }
    if matches!(op, Operation::Login { .. } | Operation::PresetLogin { .. })
        && server.status != "authenticated"
    {
        cli(runner, &["mcp", "login", name])?;
    }
    rows = list(path, runner, &mut cli)?;
    if runner == Runner::Claude {
        let details = zeroize::Zeroizing::new(cli(runner, &["mcp", "get", name])?);
        let status = details
            .lines()
            .find_map(|line| line.trim().strip_prefix("Status:"))
            .map(str::trim)
            .unwrap_or("");
        if let Some(s) = rows
            .iter_mut()
            .find(|s| s.name == name && s.url.as_deref() == Some(url))
        {
            s.status = if status.contains("Connected") {
                "connected"
            } else if status.to_lowercase().contains("auth") {
                "login required"
            } else {
                "configured"
            }
            .into();
        }
    }
    if matches!(
        op,
        Operation::PresetLogin { .. } | Operation::PresetStatus { .. }
    ) {
        rows.retain(|s| s.name == name);
    }
    Ok(json!(rows))
}
fn run(runner: Runner, profile_dir: Option<&Path>, args: &[&str]) -> Result<String> {
    let id = match runner {
        Runner::Codex => crate::onboarding::RunnerId::Codex,
        Runner::Claude => crate::onboarding::RunnerId::Claude,
    };
    let program = id.executable()?;
    let dir = tempfile::tempdir().map_err(|_| "Cannot prepare the local runner")?;
    let mut cmd = Command::new(program);
    cmd.current_dir(dir.path())
        .args(args)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    if let Some(profile) = profile_dir {
        let auth = id.adapter().auth();
        let real_home = crate::onboarding::profiles::personal_home();
        let _ = auth.prepare_profile_dir(profile, real_home.as_deref());
        auth.apply_profile_env(&mut cmd, profile, real_home.as_deref());
    }
    cmd.env_remove("NODE_OPTIONS").env_remove("NODE_PATH");
    let mut child = cmd
        .spawn()
        .map_err(|_| "Could not start the installed runner")?;
    let mut stdout = child.stdout.take().ok_or("Runner output unavailable")?;
    let reader = std::thread::spawn(move || {
        let mut bytes = zeroize::Zeroizing::new(Vec::new());
        stdout
            .by_ref()
            .take(1000001)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let timeout = if matches!(args.get(1), Some(&"login" | &"add")) {
        180
    } else {
        25
    };
    let until = Instant::now() + Duration::from_secs(timeout);
    let status = loop {
        if let Ok(Some(done)) = child.try_wait() {
            break done;
        }
        if Instant::now() >= until {
            let _ = child.kill();
            let _ = child.wait();
            return Err("The runner timed out. Recheck the connection before retrying.".into());
        }
        std::thread::sleep(Duration::from_millis(60));
    };
    let bytes = reader
        .join()
        .map_err(|_| "Runner output interrupted")?
        .map_err(|_| "Could not read runner output")?;
    if !status.success() {
        return Err("The runner did not complete the MCP command. Check its installation and authentication.".into());
    }
    if bytes.len() > 1000000 {
        return Err("The MCP response was too large.".into());
    }
    std::str::from_utf8(&bytes)
        .map(str::to_owned)
        .map_err(|_| "Expected UTF-8 MCP output.".into())
}
pub fn listed(runner: Runner, profile_dir: Option<&Path>) -> Result<Value> {
    let claude_path = claude_file(profile_dir)?;
    dispatch(&claude_path, runner, Operation::List, |r, args| {
        run(r, profile_dir, args)
    })
}
#[tauri::command]
pub async fn mcp_connections(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    runner: Runner,
    operation: Operation,
) -> Result<Vec<Server>> {
    let root_path = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || {
        let id = match runner {
            Runner::Codex => crate::onboarding::RunnerId::Codex,
            Runner::Claude => crate::onboarding::RunnerId::Claude,
        };
        let profile = crate::onboarding::profiles::active_profile(&root_path, id)?;
        let claude_path = claude_file(Some(&profile.dir))?;
        dispatch(&claude_path, runner, operation, |r, args| {
            run(r, Some(&profile.dir), args)
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(crate::err)
}
#[cfg(test)]
#[path = "mcp/tests.rs"]
mod tests;
