use crate::language::Language;
use serde::Serialize;
use serde_json::Value;
fn run(binary: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = std::process::Command::new(crate::onboarding::find_program(binary, &[])?);
    cmd.args(args)
        .env("CI", "1")
        .env("CLOUDSDK_CORE_DISABLE_PROMPTS", "1");
    for name in [
        "GH_TOKEN",
        "GITHUB_TOKEN",
        "GH_ENTERPRISE_TOKEN",
        "GITHUB_ENTERPRISE_TOKEN",
    ] {
        cmd.env_remove(name);
    }
    if binary == "gh" {
        return crate::git_pool::query(&mut cmd);
    }
    crate::runner_rpc::status_text(&mut cmd, false, std::time::Duration::from_secs(15))
}
fn parsed(binary: &str, args: &[&str], language: Language) -> Result<Value, String> {
    serde_json::from_str(&run(binary, args)?).map_err(|_| {
        language
            .text(
                "The sign-in list couldn't be read.",
                "로그인 목록을 읽을 수 없어요.",
            )
            .into()
    })
}
fn string(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().into()
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Identity {
    pub identity: String,
    pub label: String,
    pub scope: String,
    pub status: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Discovery {
    pub identities: Vec<Identity>,
    pub message: String,
}

#[tauri::command(async)]
pub fn discover_connector(
    root: tauri::State<crate::profile::ProfileRoot>,
    service: String,
) -> Result<Discovery, String> {
    discover(&service, Language::read(&root.0))
}
fn discover(service: &str, language: Language) -> Result<Discovery, String> {
    let identities=match service {
        "github"=>{
            let value=parsed("gh",&["auth","status","--json","hosts"],language)?;let mut ids=Vec::new();
            if let Some(hosts)=value["hosts"].as_object(){for (host,accounts) in hosts {for a in accounts.as_array().into_iter().flatten(){let login=string(a,"login");if !login.is_empty(){ids.push(Identity{identity:format!("{login}@{host}"),label:login,scope:String::new(),status:if string(a,"state")=="success"{language.text("Signed in","로그인 확인")}else{language.text("Sign-in needed","로그인 필요")}.into()});}}}}
            ids
        },
        "gcp"=>parsed("gcloud",&["auth","list","--format=json(account)"],language)?.as_array().into_iter().flatten().map(|a|{let email=string(a,"account");Identity{identity:email.clone(),label:email,scope:String::new(),status:language.text("Saved sign-in · Verified on lookup","저장된 로그인 · 조회 시 검증").into()}}).collect(),
        "vercel"=>{let user=run("vercel",&["whoami"])?.trim().to_string();vec![Identity{identity:user.clone(),label:user,scope:String::new(),status:language.text("Signed in","로그인 확인").into()}]},
        "oci"=>local_profiles(language),
        _=>return Ok(Discovery{identities:vec![],message:language.text("Add the account for this service yourself. The app doesn't check browser sign-ins automatically.","이 서비스는 계정을 직접 등록해 주세요. 브라우저 로그인은 앱에서 자동으로 확인하지 않습니다.").into()}),
    };
    Ok(Discovery {
        message: if identities.is_empty() {
            language.text(
                "No accounts are saved on this Mac.",
                "이 Mac에 저장된 계정이 없습니다.",
            )
        } else {
            language.text(
                "Choose an account to add. The organization follows the choice in the sidebar.",
                "등록할 계정을 선택하세요. 조직은 사이드바의 선택을 따릅니다.",
            )
        }
        .into(),
        identities,
    })
}
fn local_profiles(language: Language) -> Vec<Identity> {
    let path =
        std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".oci/config");
    let Ok(text) = std::fs::read_to_string(path) else {
        return vec![];
    };
    parse_config_profiles(&text, language)
}
fn parse_config_profiles(text: &str, language: Language) -> Vec<Identity> {
    let mut result = Vec::new();
    let mut name = String::new();
    let mut tenancy = String::new();
    for line in text.lines().chain(["[__end__]"]) {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            if !name.is_empty() {
                result.push(Identity {
                    identity: name.clone(),
                    label: name.clone(),
                    scope: tenancy.clone(),
                    status: language
                        .text(
                            "Configuration found · Authentication check needed",
                            "설정 발견 · 인증 확인 필요",
                        )
                        .into(),
                });
            }
            name = line[1..line.len() - 1].into();
            tenancy.clear();
        } else if let Some((key, value)) = line.split_once('=') {
            if key.trim() == "tenancy" {
                tenancy = value.trim().into();
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remaining_copy_discovery_profiles() {
        for lang in [Language::English, Language::Korean] {
            let ids = parse_config_profiles("[test]\ntenancy=account", lang);
            assert_eq!(
                ids[0].status,
                lang.text(
                    "Configuration found · Authentication check needed",
                    "설정 발견 · 인증 확인 필요"
                )
            );
        }
    }

    #[test]
    fn the_manual_account_hint_follows_the_display_language() {
        assert_eq!(
            discover("example", Language::English).unwrap().message,
            "Add the account for this service yourself. The app doesn't check browser sign-ins automatically."
        );
        assert_eq!(
            discover("example", Language::Korean).unwrap().message,
            "이 서비스는 계정을 직접 등록해 주세요. 브라우저 로그인은 앱에서 자동으로 확인하지 않습니다."
        );
    }
}
