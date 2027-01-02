use crate::language::Language;
use serde::Serialize;
use serde_json::Value;
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    services: Vec<Value>,
    scrub_env: Vec<String>,
}
fn catalog() -> &'static Catalog {
    static CATALOG: std::sync::OnceLock<Catalog> = std::sync::OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../../declarations/deployment-services.json"))
            .expect("Invalid discovery catalog")
    })
}
pub(crate) fn prepare_cli(
    cmd: &mut std::process::Command,
    binary: &str,
    token: Option<&str>,
) -> bool {
    let catalog = catalog();
    for name in &catalog.scrub_env {
        cmd.env_remove(name);
    }
    let Some(config) = catalog
        .services
        .iter()
        .map(|s| &s["discovery"])
        .find(|d| d["binary"] == binary)
    else {
        return false;
    };
    if let Some(secret) = token {
        for name in config["tokenEnv"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            cmd.env(name, secret);
        }
    }
    config["pooled"] == true
}
fn run(binary: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = std::process::Command::new(crate::onboarding::find_program(binary, &[])?);
    cmd.args(args)
        .env("CI", "1")
        .env("CLOUDSDK_CORE_DISABLE_PROMPTS", "1");
    if prepare_cli(&mut cmd, binary, None) {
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
    let Some(config) = catalog()
        .services
        .iter()
        .find(|s| s["id"] == service)
        .map(|s| &s["discovery"])
    else {
        return Ok(Discovery{identities:vec![],message:language.text("Add the account for this service yourself. The app doesn't check browser sign-ins automatically.","이 서비스는 계정을 직접 등록해 주세요. 브라우저 로그인은 앱에서 자동으로 확인하지 않습니다.").into()});
    };
    let status = |v: &Value| {
        v[language.base().text("en", "ko")]
            .as_str()
            .unwrap()
            .to_string()
    };
    let account = |name: String| Identity {
        identity: name.clone(),
        label: name,
        scope: String::new(),
        status: status(&config["status"]),
    };
    let binary = config["binary"].as_str().unwrap();
    let args: Vec<_> = config["args"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let field = config["field"].as_str().unwrap_or_default();
    let identities = match config["parser"].as_str() {
        Some("hostsJson") => {
            let value = parsed(binary, &args, language)?;
            let mut ids = Vec::new();
            if let Some(hosts) = value[config["root"].as_str().unwrap()].as_object() {
                for (host, accounts) in hosts {
                    for a in accounts.as_array().into_iter().flatten() {
                        let login = string(a, field);
                        if !login.is_empty() {
                            let mut id = account(login);
                            id.identity = format!("{}@{host}", id.label);
                            if a[config["statusField"].as_str().unwrap()] != config["success"] {
                                id.status = status(&config["failed"]);
                            }
                            ids.push(id);
                        }
                    }
                }
            }
            ids
        }
        Some("jsonArrayField") => parsed(binary, &args, language)?
            .as_array()
            .into_iter()
            .flatten()
            .map(|a| account(string(a, field)))
            .collect(),
        Some("trimmedLine") => vec![account(run(binary, &args)?.trim().to_string())],
        Some("iniProfiles") => {
            let path = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default())
                .join(config["path"].as_str().unwrap());
            std::fs::read_to_string(path)
                .map(|text| parse_config_profiles(&text, language, config))
                .unwrap_or_default()
        }
        _ => {
            return Err(language
                .text(
                    "The sign-in method is invalid.",
                    "로그인 방식이 올바르지 않아요.",
                )
                .into())
        }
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
fn parse_config_profiles(text: &str, language: Language, config: &Value) -> Vec<Identity> {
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
                    status: config["status"][language.base().text("en", "ko")]
                        .as_str()
                        .unwrap()
                        .into(),
                });
            }
            name = line[1..line.len() - 1].into();
            tenancy.clear();
        } else if let Some((key, value)) = line.split_once('=') {
            if config["scopeKey"] == key.trim() {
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
            let config = catalog()
                .services
                .iter()
                .map(|s| &s["discovery"])
                .find(|d| d["parser"] == "iniProfiles")
                .unwrap();
            let ids = parse_config_profiles("[test]\ntenancy=account", lang, config);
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
