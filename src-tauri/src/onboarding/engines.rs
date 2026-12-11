use super::{
    auth::{auth_adapter, Subscription},
    find_program, RunnerId,
};
use serde_json::{json, Value};
use std::path::Path;

fn status(id: RunnerId, executable: Option<&Path>) -> Value {
    let Some(path) = executable else {
        return json!({"installed":false,"subscription":false});
    };
    let connected = auth_adapter(id).check_subscription(path) == Subscription::Active;
    json!({"installed":true,"subscription":connected})
}

#[tauri::command]
pub async fn engines_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(read)
        .await
        .map_err(|e| e.to_string())?
}
pub fn read() -> Result<Value, String> {
    let personal = !crate::dev::isolated() && std::env::var_os("T2E_PROFILE_ROOT").is_none();
    let runner = |id: RunnerId| {
        let path = personal.then(|| id.executable().ok()).flatten();
        status(id, path.as_deref())
    };
    Ok(json!({
        "nodeFound": personal && find_program("node", &[]).is_ok(),
        "claude":runner(RunnerId::Claude),
        "codex":runner(RunnerId::Codex),
        "gemini":runner(RunnerId::Gemini)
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
                status(id, Some(&path)),
                json!({"installed":true,"subscription":expected})
            );
        }
        assert_eq!(
            status(RunnerId::Codex, None),
            json!({"installed":false,"subscription":false})
        );
        fs::write(
            &path,
            "#!/bin/sh\n[ \"$*\" = 'login --status' ] || exit 1\n",
        )
        .unwrap();
        assert_eq!(
            status(RunnerId::Gemini, Some(&path)),
            json!({"installed":true,"subscription":true})
        );
        fs::write(&path, "#!/bin/sh\nexit 1\n").unwrap();
        assert_eq!(status(RunnerId::Gemini, Some(&path))["subscription"], false);
    }
}
