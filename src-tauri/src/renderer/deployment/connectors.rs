use super::{
    cloud_services::{field, message, service, services, CloudService},
    vault::Account,
};
use crate::language::Language;
use serde_json::{json, Value};
use std::process::Command;
pub(crate) fn parsed(
    language: Language,
    binary: &str,
    args: &[&str],
    token: Option<&str>,
) -> Result<Value, String> {
    serde_json::from_str(&run(binary, args, token)?).map_err(|_| {
        language
            .text(
                "The response has an unexpected format.",
                "응답 형식이 예상과 다릅니다.",
            )
            .into()
    })
}
pub fn resources(account: &Account) -> Result<Value, String> {
    let language = account.language;
    if account.kind != "cli" {
        return Err(language.text("Save a key or sign in through the browser because this account lacks API or CLI read access.", "이 계정은 API/CLI 읽기 연결이 아닙니다. 키 저장 또는 브라우저 로그인이 별도로 필요합니다.").into());
    }
    let service = service(&account.service).ok_or(language.text(
        "This service does not yet support read access.",
        "이 서비스의 읽기 어댑터는 아직 없습니다.",
    ))?;
    let spec = &service.resources;
    let value = query(service, spec, account, "")?;
    let rows = project(spec, &value, &account.scope, language);
    Ok(
        json!({"rows":rows,"checkedAt":crate::clock::moment().to_rfc3339(),"note":message(&service.resources["note"],language)}),
    )
}
fn project(spec: &Value, value: &Value, scope: &str, language: Language) -> Vec<Value> {
    let list = value
        .as_array()
        .or_else(|| spec["list"].as_str().and_then(|key| value[key].as_array()));
    let id = field(spec, "id");
    let name = field(spec, "name");
    let status = field(spec, "status");
    let owner = format!("{scope}/");
    list.into_iter()
        .flatten()
        .filter(|r| {
            let key = r[id].as_str().unwrap_or("");
            scope.is_empty()
                || match spec["scopeFilter"].as_str() {
                    Some("owner") => key.starts_with(&owner),
                    Some("exact") => key == scope,
                    _ => true,
                }
        })
        .map(|r| {
            let state = if spec["trueLabel"].is_object() {
                let label = if r[status] == true {
                    "trueLabel"
                } else {
                    "falseLabel"
                };
                json!(message(&spec[label], language))
            } else {
                r[status].clone()
            };
            json!({"id":r[id],"name":r[name],"status":state})
        })
        .collect()
}

fn profile_has_key(text: &str, profile: &str, key: &str) -> bool {
    let mut selected = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') && line.ends_with(']') {
            selected = &line[1..line.len() - 1] == profile;
        } else if selected
            && line
                .split_once('=')
                .is_some_and(|(k, v)| k.trim() == key && !v.trim().is_empty())
        {
            return true;
        }
    }
    false
}
fn session(s: &CloudService, profile: &str) -> bool {
    let path = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default())
        .join(field(&s.discovery, "path"));
    std::fs::read_to_string(path)
        .is_ok_and(|text| profile_has_key(&text, profile, field(&s.resources["auth"], "key")))
}
pub(crate) fn oci_security_session(profile: &str) -> bool {
    services()
        .iter()
        .find(|s| s.resources["auth"].is_object())
        .is_some_and(|s| session(s, profile))
}
fn login_host<'a>(
    identity: &'a str,
    check: &Value,
    language: Language,
) -> Result<(&'a str, &'a str), String> {
    let (login, host) = identity
        .rsplit_once('@')
        .ok_or(message(&check["invalid"], language))?;
    if login.is_empty()
        || host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return Err(message(&check["hostError"], language).into());
    }
    Ok((login, host))
}
pub(super) fn query(
    s: &CloudService,
    spec: &Value,
    a: &Account,
    target: &str,
) -> Result<Value, String> {
    let language = a.language;
    for (value, key) in [(&a.identity, "requireIdentity"), (&a.scope, "requireScope")] {
        if value.is_empty() && spec[key].is_object() {
            return Err(message(&spec[key], language).into());
        }
    }
    let binary = field(&s.resources, "binary");
    let check = &s.resources["check"];
    let (login, host) = if check["mode"] == "tokenLogin" {
        login_host(&a.identity, check, language)?
    } else {
        ("", "")
    };
    let auth = &s.resources["auth"];
    let method = if auth.is_object() {
        field(
            auth,
            if session(s, &a.identity) {
                "present"
            } else {
                "absent"
            },
        )
    } else {
        ""
    };
    let args = |template: &Value| {
        template
            .as_array()
            .into_iter()
            .flatten()
            .map(|arg| match arg.as_str().unwrap() {
                "{identity}" => a.identity.clone(),
                "{host}" => host.into(),
                "{login}" => login.into(),
                "{scope}" => a.scope.clone(),
                "{auth}" => method.into(),
                "{target}" => target.into(),
                value => value.to_string(),
            })
            .collect::<Vec<String>>()
    };
    let execute = |template: &Value, token: Option<&str>| {
        let expanded = args(template);
        let params = expanded.iter().map(String::as_str).collect::<Vec<_>>();
        run(binary, &params, token)
    };
    let mut secret = None;
    if check["mode"] == "tokenLogin" {
        let token = zeroize::Zeroizing::new(execute(&check["token"], None)?);
        let actual: Value = serde_json::from_str(&execute(&check["args"], Some(token.trim()))?)
            .map_err(|_| {
                language.text(
                    "The response has an unexpected format.",
                    "응답 형식이 예상과 다릅니다.",
                )
            })?;
        if !actual[field(check, "field")]
            .as_str()
            .unwrap_or("")
            .eq_ignore_ascii_case(login)
        {
            return Err(message(&check["mismatch"], language).into());
        }
        secret = Some(token);
    } else if check["mode"] == "identityLine" && execute(&check["args"], None)?.trim() != a.identity
    {
        return Err(message(spec.get("mismatch").unwrap_or(&check["mismatch"]), language).into());
    }
    let mut params = args(&spec["args"]);
    if !a.scope.is_empty() {
        params.extend(args(&spec["scopeArgs"]));
    }
    let args = params.iter().map(String::as_str).collect::<Vec<_>>();
    let token = secret.as_ref().map(|t| t.trim());
    if spec["empty"].is_null() {
        return parsed(language, binary, &args, token);
    }
    let output = run(binary, &args, token)?;
    if output.trim().is_empty() {
        return Ok(spec["empty"].clone());
    }
    serde_json::from_str(&output).map_err(|_| message(&spec["invalid"], language).into())
}

pub(super) fn run(binary: &str, args: &[&str], token: Option<&str>) -> Result<String, String> {
    let mut cmd = Command::new(crate::onboarding::find_program(binary, &[])?);
    cmd.args(args)
        .env("CI", "1")
        .env("NO_COLOR", "1")
        .env("CLOUDSDK_CORE_DISABLE_PROMPTS", "1");
    if crate::renderer::discovery::prepare_cli(&mut cmd, binary, token) {
        return crate::git_pool::query(&mut cmd);
    }
    crate::runner_rpc::status_text(&mut cmd, false, std::time::Duration::from_secs(30))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn token_files_apply_only_to_selected_profile() {
        let ini = "[active]\nsecurity_token_file = key\n[empty]\nsecurity_token_file=  ";
        let key = service("oci").unwrap().resources["auth"]["key"]
            .as_str()
            .unwrap();
        assert!(profile_has_key(ini, "active", key));
        assert!(!profile_has_key(ini, "empty", key));
        assert!(!profile_has_key(ini, "missing", key));
    }
}
