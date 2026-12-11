use super::{find_program, RunnerId};
use crate::{profile::ProfileRoot, runner_rpc::status_text};
use serde_json::{json, Value};
use std::{path::PathBuf, process::Command, time::Duration};

fn status(id: RunnerId, executable: Option<PathBuf>, gemini_connected: bool) -> Value {
    let Some(path) = executable else {
        return json!({"installed":false,"subscription":false});
    };
    let mut cmd = Command::new(path);
    let timeout = Duration::from_secs(5);
    let connected = match id {
        RunnerId::Claude => status_text(cmd.args(["auth", "status", "--json"]), false, timeout)
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .is_some_and(|v| {
                v["loggedIn"] == true
                    && v["authMethod"] == "claude.ai"
                    && v["apiProvider"] == "firstParty"
            }),
        RunnerId::Codex => {
            status_text(cmd.args(["login", "status"]), true, timeout).is_ok_and(|raw| {
                raw.lines()
                    .any(|line| line.trim().eq_ignore_ascii_case("Logged in using ChatGPT"))
            })
        }
        RunnerId::Gemini => gemini_connected,
    };
    json!({"installed":true,"subscription":connected})
}

#[tauri::command]
pub async fn engines_status(root: tauri::State<'_, ProfileRoot>) -> Result<Value, String> {
    let root = ProfileRoot(root.0.clone());
    tauri::async_runtime::spawn_blocking(move || read(&root))
        .await
        .map_err(|e| e.to_string())?
}
pub fn read(root: &ProfileRoot) -> Result<Value, String> {
    let personal = !crate::dev::isolated() && std::env::var_os("T2E_PROFILE_ROOT").is_none();
    let runner = |id: RunnerId| personal.then(|| id.executable().ok()).flatten();
    let gemini = root
        .read("onboarding")
        .map_err(|e| e.to_string())?
        .is_some_and(|v| v["runner"] == "gemini");
    Ok(json!({
        "nodeFound": personal && find_program("node", &[]).is_ok(),
        "claude":status(RunnerId::Claude,runner(RunnerId::Claude),false),
        "codex":status(RunnerId::Codex,runner(RunnerId::Codex),false),
        "gemini":status(RunnerId::Gemini,runner(RunnerId::Gemini),gemini)
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};
    #[test]
    fn engine_status_distinguishes_installation_from_subscription_using_local_cli_fixtures() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("fixture");
        for (id, args, output, expected) in [
            (
                RunnerId::Claude,
                "auth status --json",
                r#"{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}"#,
                true,
            ),
            (
                RunnerId::Claude,
                "auth status --json",
                r#"{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty"}"#,
                false,
            ),
            (
                RunnerId::Codex,
                "login status",
                "Logged in using ChatGPT",
                true,
            ),
            (
                RunnerId::Codex,
                "login status",
                "Not logged in using ChatGPT",
                false,
            ),
        ] {
            let dest = if id == RunnerId::Codex { ">&2" } else { "" };
            fs::write(&path,format!("#!/bin/sh\n[ \"$*\" = '{args}' ] || exit 1\nprintf '%s\\n' '{output}' {dest}\n")).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
            assert_eq!(
                status(id, Some(path.clone()), false),
                json!({"installed":true,"subscription":expected})
            );
        }
        assert_eq!(
            status(RunnerId::Codex, None, false),
            json!({"installed":false,"subscription":false})
        );
        assert_eq!(
            status(RunnerId::Gemini, Some(path), false)["subscription"],
            false
        );
    }
}
