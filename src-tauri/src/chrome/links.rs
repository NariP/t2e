use crate::{language::Language, profile::ProfileRoot, workspace::tools::validate_org};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use t2e_chrome_host as host;
use tauri::State;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkChange {
    scope: String,
    org: String,
    profile_id: String,
}

pub(crate) fn settings(
    root: &Path,
    scope: &str,
    change: Option<LinkChange>,
) -> Result<Value, String> {
    let profile = ProfileRoot(root.to_owned());
    let read = |key| {
        profile
            .read(key)
            .map(|v| v.unwrap_or(Value::Null))
            .map_err(|e| e.to_string())
    };
    let directory = read("organizations")?;
    let onboarding = read("onboarding")?;
    let preferences = read("preferences")?;
    let privacy = &preferences["privacy"];
    let visible = |org: &str| {
        (scope.is_empty() || scope == org)
            && !(privacy["enabled"] == true
                && privacy["organizations"]
                    .as_array()
                    .is_some_and(|rows| rows.iter().any(|o| o == org)))
    };
    let language = Language::read(root);
    if let Some(change) = &change {
        if !visible(&change.org) {
            return Err(language
                .text(
                    "Choose a Chrome profile from an organization this chat can use.",
                    "이 대화에서 사용할 수 있는 조직의 Chrome 프로필을 골라 주세요.",
                )
                .into());
        }
        validate_org(root, &change.org)?;
        host::set_link_default(root, &change.scope, &change.org, &change.profile_id)?;
    }
    let mut data = host::link_settings(root)?;
    if let Some(rows) = data["profiles"].as_array_mut() {
        rows.retain(|p| p["org"].as_str().is_some_and(visible));
        for row in rows {
            let org = row["org"].as_str().unwrap_or_default();
            let name = directory["organizations"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|o| o["id"] == org)
                .and_then(|o| o["name"].as_str())
                .unwrap_or(org);
            let id = &row["profileId"];
            let entry = onboarding["chrome"][org]
                .as_array()
                .into_iter()
                .flatten()
                .find(|p| p["id"] == *id);
            let label = entry
                .and_then(|p| p["name"].as_str())
                .or_else(|| id.as_str())
                .unwrap_or_default()
                .to_owned();
            let account = entry
                .and_then(|p| p["account"].as_str())
                .map(|a| json!(a))
                .unwrap_or(Value::Null);
            let full_label = format!("{name} · {label}");
            row["profileName"] = json!(label);
            row["account"] = account;
            row["label"] = json!(full_label);
        }
    }
    if let Some(map) = data["organizations"].as_object_mut() {
        map.retain(|org, _| visible(org));
    }
    if data["defaultProfile"]["org"]
        .as_str()
        .is_some_and(|id| !visible(id))
    {
        data["defaultProfile"] = Value::Null;
        data["defaultHidden"] = json!(true);
    }
    if let Some(change) = change {
        let (org, profile) = (&change.org, &change.profile_id);
        let show = if change.scope == "global" {
            language.fill(
                "Links without an organization now open in the {org} · {profile} profile.",
                "조직이 없는 링크는 이제 {org} · {profile} 프로필로 열어요.",
                &[("org", &org), ("profile", &profile)],
            )
        } else {
            language.fill(
                "This organization's links now open in the {org} · {profile} profile.",
                "이 조직의 링크는 이제 {org} · {profile} 프로필로 열어요.",
                &[("org", &org), ("profile", &profile)],
            )
        };
        data["show"] = json!(show);
    }
    Ok(data)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkTarget {
    org: String,
    profile_id: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChromeProfile {
    org: String,
    profile_id: String,
    paused: bool,
    profile_name: String,
    account: Option<String>,
    label: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChromeLinkSettings {
    profiles: Vec<ChromeProfile>,
    default_profile: Option<LinkTarget>,
    organizations: std::collections::BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    default_hidden: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    show: Option<String>,
}

#[tauri::command(async)]
pub fn chrome_link_settings(
    root: State<ProfileRoot>,
    change: Option<LinkChange>,
) -> Result<ChromeLinkSettings, String> {
    serde_json::from_value(settings(&root.0, "", change)?).map_err(crate::err)
}

pub(crate) fn open(
    root: &Path,
    org: Option<&str>,
    profile: Option<&str>,
    urls: &[String],
) -> Result<Value, String> {
    host::open_links(root, org, profile, urls, |organization| {
        validate_org(root, organization)
    })
}

pub(crate) fn guidance(error: &str, language: Language) -> Option<&'static str> {
    let said = match error {
        "Choose the Chrome profile to open this URL" => language.text(
            "Choose the Chrome profile to open links from this organization. This choice will be remembered.",
            "이 조직에서 링크를 열 Chrome 프로필을 골라 주세요. 다음부터 이 선택을 기억할게요.",
        ),
        "Pair a Chrome profile in this organization first" => language.text(
            "Connect a Chrome profile first to open links.",
            "링크를 열려면 먼저 Chrome 프로필을 연결해 주세요.",
        ),
        "Selected Chrome profile is paused" => language.text(
            "The chosen Chrome profile is paused. Connect it again or choose another profile.",
            "선택한 Chrome 프로필이 일시정지됐어요. 다시 연결하거나 다른 프로필을 골라 주세요.",
        ),
        "Selected Chrome profile was disconnected" => language.text(
            "The default Chrome profile was disconnected. Connect it again or choose another profile.",
            "기본 Chrome 프로필의 연결이 해제됐어요. 다시 연결하거나 다른 프로필을 골라 주세요.",
        ),
        unknown if unknown.starts_with(host::UNKNOWN_PROFILE) => language.text(
            "No Chrome profile with that ID is connected to this organization. Choose one of the connected profiles.",
            "이 조직에 그 ID의 Chrome 프로필이 연결돼 있지 않아요. 연결된 프로필 중에서 골라 주세요.",
        ),
        _ => return None,
    };
    Some(said)
}

#[test]
fn core_pack_lookup_command() {
    let root = tempfile::tempdir().unwrap();
    crate::language::enable_pack(
        root.path(),
        json!({
            "Choose a Chrome profile from an organization this chat can use.":"LinkJP"
        }),
    );
    let change = LinkChange {
        scope: "chat".into(),
        org: "another".into(),
        profile_id: "id".into(),
    };
    assert_eq!(
        settings(root.path(), "mine", Some(change)).unwrap_err(),
        "LinkJP"
    );
}
