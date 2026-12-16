use super::vault::Account;
use serde_json::{json, Value};
use std::process::Command;
pub(crate) fn parsed(binary: &str, args: &[&str], token: Option<&str>) -> Result<Value, String> {
    serde_json::from_str(&run(binary, args, token)?)
        .map_err(|_| "응답 형식이 예상과 다릅니다.".into())
}
fn string(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or("").into()
}
fn github_identity(value: &str) -> Result<(&str, &str), String> {
    let (login, host) = value
        .rsplit_once('@')
        .ok_or("GitHub 계정을 다시 선택해 주세요.")?;
    if login.is_empty()
        || host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return Err("GitHub 호스트를 확인해 주세요.".into());
    }
    Ok((login, host))
}
pub fn resources(account: &Account) -> Result<Value, String> {
    if account.kind != "cli" {
        return Err("이 계정은 API/CLI 읽기 연결이 아닙니다. 키 저장 또는 브라우저 로그인이 별도로 필요합니다.".into());
    }
    let service = super::cloud_services::service(&account.service)
        .and_then(|s| s.resources)
        .ok_or("이 서비스의 읽기 어댑터는 아직 없습니다.")?;
    let rows = service(account)?;
    Ok(
        json!({"rows":rows,"checkedAt":chrono::Utc::now().to_rfc3339(),"note":"선택한 계정으로 조회했습니다. 최대 첫 50개이며, 전역 기본 계정은 변경하지 않았습니다."}),
    )
}
pub(crate) fn gcp_resources(account: &Account) -> Result<Vec<Value>, String> {
    Ok({
        if account.identity.is_empty() {
            return Err("조회할 Google 계정을 선택해 주세요.".into());
        }
        let value = parsed(
            "gcloud",
            &[
                "projects",
                "list",
                "--account",
                &account.identity,
                "--limit=50",
                "--format=json(projectId,name,lifecycleState)",
            ],
            None,
        )?;
        value
            .as_array()
            .into_iter()
            .flatten()
            .filter(|v| account.scope.is_empty() || string(v, "projectId") == account.scope)
            .map(|v| json!({"id":v["projectId"],"name":v["name"],"status":v["lifecycleState"]}))
            .collect::<Vec<_>>()
    })
}
pub(crate) fn github_resources(account: &Account) -> Result<Vec<Value>, String> {
    Ok({
        let (login, host) = github_identity(&account.identity)?;
        let token = run(
            "gh",
            &["auth", "token", "--hostname", host, "--user", login],
            None,
        )?;
        let actual = parsed(
            "gh",
            &["api", "--hostname", host, "user"],
            Some(token.trim()),
        )?;
        if !string(&actual, "login").eq_ignore_ascii_case(login) {
            return Err("로그인 계정이 선택한 계정과 다릅니다.".into());
        }
        let value = parsed(
            "gh",
            &[
                "api",
                "--hostname",
                host,
                "user/repos?per_page=50&sort=updated",
            ],
            Some(token.trim()),
        )?;
        value.as_array().into_iter().flatten().filter(|v|account.scope.is_empty()||string(v,"full_name").starts_with(&format!("{}/",account.scope))).map(|v|json!({"id":v["full_name"],"name":v["full_name"],"status":if v["private"].as_bool()==Some(true){"비공개"}else{"공개"}})).collect::<Vec<_>>()
    })
}
pub(crate) fn vercel_resources(account: &Account) -> Result<Vec<Value>, String> {
    Ok({
        let actual = run("vercel", &["whoami"], None)?;
        if actual.trim() != account.identity {
            return Err("현재 Vercel 로그인과 등록한 계정이 다릅니다. 전역 계정은 자동으로 변경하지 않습니다.".into());
        }
        let args = vercel_project_args(&account.scope);
        let value = parsed("vercel", &args, None)?;
        let list = value.as_array().or_else(|| value["projects"].as_array());
        list.into_iter()
            .flatten()
            .map(|v| json!({"id":v["id"],"name":v["name"],"status":v["framework"]}))
            .collect::<Vec<_>>()
    })
}
pub(crate) fn oci_resources(account: &Account) -> Result<Vec<Value>, String> {
    Ok({
        if account.scope.is_empty() {
            return Err("조회할 테넌시 또는 컴파트먼트 OCID를 입력해 주세요.".into());
        }
        let security_session = oci_security_session(&account.identity);
        let auth = if security_session {
            "security_token"
        } else {
            "api_key"
        };
        let output = run(
            "oci",
            &[
                "iam",
                "compartment",
                "list",
                "--profile",
                &account.identity,
                "--auth",
                auth,
                "--compartment-id",
                &account.scope,
                "--limit",
                "50",
                "--output",
                "json",
            ],
            None,
        )?;
        let value: Value = if output.trim().is_empty() {
            json!({"data":[]})
        } else {
            serde_json::from_str(&output).map_err(|_| "Oracle 응답 형식이 예상과 다릅니다.")?
        };
        value["data"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|v| json!({"id":v["id"],"name":v["name"],"status":v["lifecycle-state"]}))
            .collect::<Vec<_>>()
    })
}
fn vercel_project_args(scope: &str) -> Vec<&str> {
    let mut args = vec!["project", "ls", "--format", "json"];
    if !scope.is_empty() {
        args.extend(["--scope", scope]);
    }
    args
}
fn profile_has_security_token(text: &str, profile: &str) -> bool {
    let mut selected = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') && line.ends_with(']') {
            selected = &line[1..line.len() - 1] == profile;
        } else if selected
            && line
                .split_once('=')
                .is_some_and(|(k, v)| k.trim() == "security_token_file" && !v.trim().is_empty())
        {
            return true;
        }
    }
    false
}
pub(crate) fn oci_security_session(profile: &str) -> bool {
    let path =
        std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".oci/config");
    std::fs::read_to_string(path)
        .map(|s| profile_has_security_token(&s, profile))
        .unwrap_or(false)
}

pub(super) fn run(binary: &str, args: &[&str], token: Option<&str>) -> Result<String, String> {
    let mut cmd = Command::new(crate::onboarding::find_program(binary, &[])?);
    cmd.args(args)
        .env("CI", "1")
        .env("NO_COLOR", "1")
        .env("CLOUDSDK_CORE_DISABLE_PROMPTS", "1");
    for name in [
        "GH_TOKEN",
        "GITHUB_TOKEN",
        "GH_ENTERPRISE_TOKEN",
        "GITHUB_ENTERPRISE_TOKEN",
        "VERCEL_TOKEN",
    ] {
        cmd.env_remove(name);
    }
    if let Some(token) = token {
        cmd.env("GH_TOKEN", token).env("GH_ENTERPRISE_TOKEN", token);
    }
    if binary == "gh" {
        return crate::git_pool::query(&mut cmd);
    }
    crate::runner_rpc::status_text(&mut cmd, false, std::time::Duration::from_secs(30))
}
