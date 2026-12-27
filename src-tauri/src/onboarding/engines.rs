use super::{
    auth::{auth_adapter, Subscription},
    node, profiles, RunnerId,
};
use crate::profile::ProfileRoot;
use serde_json::{json, Value};
use std::path::Path;

fn status(id: RunnerId, executable: Option<&Path>, profile: &profiles::RunnerProfile) -> Value {
    let Some(path) = executable else {
        return json!({
            "installed": false,
            "subscription": false,
            "activeProfileId": profile.id,
            "activeProfileLabel": profile.label,
            "accountHint": profile.account_hint
        });
    };
    let adapter = auth_adapter(id);
    let real_home = profiles::personal_home();
    let _ = adapter.prepare_profile_dir(&profile.dir, real_home.as_deref());
    let check = adapter.check_subscription_in(path, &profile.dir, real_home.as_deref());
    let connected = check.subscription == Subscription::Active;
    let hint = check
        .account_hint
        .filter(|s| !s.is_empty())
        .or_else(|| {
            connected
                .then(|| profile.account_hint.clone())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_default();
    json!({
        "installed": true,
        "subscription": connected,
        "activeProfileId": profile.id,
        "activeProfileLabel": profile.label,
        "accountHint": hint
    })
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EnginesStatus {
    node_found: bool,
    node_notice: Option<String>,
    claude: EngineStatus,
    codex: EngineStatus,
    gemini: EngineStatus,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EngineStatus {
    installed: bool,
    subscription: bool,
    active_profile_id: String,
    active_profile_label: String,
    account_hint: String,
}

#[tauri::command]
pub async fn engines_status(root: tauri::State<'_, ProfileRoot>) -> Result<EnginesStatus, String> {
    let path = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || read(&path))
        .await
        .map_err(|error| error.to_string())??;
    serde_json::from_value(value).map_err(crate::err)
}

pub fn read(root: &Path) -> Result<Value, String> {
    let personal = profiles::personal_home().is_some();
    let node = personal.then(node::selected).flatten();
    let runner = |id: RunnerId| -> Result<Value, String> {
        let profile = profiles::active_profile(root, id)?;
        let path = personal.then(|| id.executable().ok()).flatten();
        Ok(status(id, path.as_deref(), &profile))
    };
    Ok(json!({
        "nodeFound": node.is_some(),
        "nodeNotice": node.as_ref().and_then(|choice| choice.notice(root)),
        "claude": runner(RunnerId::Claude)?,
        "codex": runner(RunnerId::Codex)?,
        "gemini": runner(RunnerId::Gemini)?
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};
    #[test]
    fn engine_status_distinguishes_installation_from_subscription_using_local_cli_fixtures() {
        let root = tempfile::tempdir().unwrap();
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
            let prof = profiles::active_profile(root.path(), id).unwrap();
            let got = status(id, Some(&path), &prof);
            assert_eq!(got["installed"], true);
            assert_eq!(got["subscription"], expected);
            assert_eq!(got["activeProfileId"], prof.id);
        }
        let codex_prof = profiles::active_profile(root.path(), RunnerId::Codex).unwrap();
        let missing = status(RunnerId::Codex, None, &codex_prof);
        assert_eq!(missing["installed"], false);
        assert_eq!(missing["subscription"], false);
        fs::write(
            &path,
            "#!/bin/sh\n[ \"$*\" = 'login --status' ] || exit 1\n",
        )
        .unwrap();
        let gem_prof = profiles::active_profile(root.path(), RunnerId::Gemini).unwrap();
        let gem = status(RunnerId::Gemini, Some(&path), &gem_prof);
        assert_eq!(gem["installed"], true);
        assert_eq!(gem["subscription"], true);
        fs::write(&path, "#!/bin/sh\nexit 1\n").unwrap();
        assert_eq!(
            status(RunnerId::Gemini, Some(&path), &gem_prof)["subscription"],
            false
        );
    }
}
