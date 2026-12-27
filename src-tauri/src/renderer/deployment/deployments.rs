use super::{
    connectors,
    local_data::LocalData,
    vault::{Account, Vault},
};
use crate::language::Language;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    sync::{Mutex, OnceLock},
    time::Duration,
};

fn text(v: &Value, path: &str) -> String {
    v.pointer(path)
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(300)
        .collect()
}
fn supported(a: &Account) -> bool {
    !a.archived
        && matches!(
            (a.service.as_str(), a.kind.as_str()),
            ("github", "cli") | ("gcp", "cli") | ("oci", "cli") | ("vercel", "cli" | "api-key")
        )
}
fn cache_key(a: &Account, target: &str) -> String {
    format!(
        "deployments-{}",
        crate::sha256_hex(format!(
            "{}:{}:{}:{}:{}:{}",
            a.org, a.id, a.service, a.identity, a.scope, target
        ))
    )
}
fn target_checked(a: &Account, target: &str) -> Result<(), String> {
    let language = a.language;
    if target.is_empty() {
        return Ok(());
    }
    if !super::cloud_services::service(&a.service).is_some_and(|s| s.targets)
        || target.len() > 63
        || !target
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        || target.starts_with('-')
    {
        return Err(language
            .text("Check the project ID.", "GCP 프로젝트 ID를 확인해 주세요.")
            .into());
    }
    if !a.scope.is_empty() && a.scope != target {
        return Err(language
            .text(
                "The project is outside the scope registered for this account.",
                "이 계정에 등록된 프로젝트 범위를 벗어났어요.",
            )
            .into());
    }
    Ok(())
}
pub(super) fn account_info(a: &Account) -> Value {
    json!({"id":a.id,"org":a.org,"service":a.service,"label":a.label,"kind":a.kind})
}
fn decorate(a: &Account, target: &str, mut v: Value) -> Value {
    let language = a.language;
    if !v.is_object() {
        v = json!({"rows":[],"groups":[],"checkedAt":null,"attemptedAt":null,"error":null,"note":language.text("No check has run yet.", "아직 조회하지 않았어요.")})
    }
    v["account"] = account_info(a);
    v["target"] = json!(target);
    v["stale"] = json!(v["checkedAt"]
        .as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .is_none_or(|d| chrono::Utc::now().signed_duration_since(d).num_seconds() > 300));
    v
}
pub fn overview(data: &LocalData, vault: &Vault, org: &str) -> Result<Value, String> {
    let rows = vault
        .accounts(org)?
        .iter()
        .filter(|a| supported(a))
        .map(|a| data.read(&cache_key(a, "")).map(|v| decorate(a, "", v)))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"org":org,"accounts":rows,"readOnly":true}))
}
static BUSY: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
struct Reservation(String);
impl Drop for Reservation {
    fn drop(&mut self) {
        if let Ok(mut set) = BUSY.get().unwrap().lock() {
            set.remove(&self.0);
        }
    }
}
pub fn query(
    data: &LocalData,
    vault: &Vault,
    org: &str,
    id: &str,
    target: &str,
    refresh: bool,
) -> Result<Value, String> {
    query_with(data, vault, org, id, target, refresh, &fetch)
}
pub(super) type Fetch<'a> = &'a dyn Fn(&Vault, &Account, &str) -> Result<Value, String>;
pub(super) fn query_with(
    data: &LocalData,
    vault: &Vault,
    org: &str,
    id: &str,
    target: &str,
    refresh: bool,
    fetch: Fetch,
) -> Result<Value, String> {
    let language = vault.language();
    let a = vault.account(org, id)?;
    if !supported(&a) {
        return Err(language
            .text(
                "Choose a supported deployment account.",
                "지원되는 배포 계정을 선택해 주세요.",
            )
            .into());
    }
    target_checked(&a, target)?;
    let key = cache_key(&a, target);
    let previous = data.read(&key)?;
    if !refresh {
        return Ok(decorate(&a, target, previous));
    }
    {
        let mut set = BUSY.get_or_init(Default::default).lock().map_err(|_| {
            language.text("The refresh lock could not be acquired.", "조회 잠금 오류")
        })?;
        if !set.insert(key.clone()) {
            return Err(language
                .text(
                    "This account is already being checked.",
                    "이 계정은 이미 조회 중이에요.",
                )
                .into());
        }
    }
    let _guard = Reservation(key.clone());
    let now = chrono::Utc::now().to_rfc3339();
    let mut result = match fetch(vault, &a, target) {
        Ok(mut v) => {
            v["checkedAt"] = json!(now);
            v["error"] = Value::Null;
            v
        }
        Err(error) => {
            let mut v = if previous.is_object() {
                previous
            } else {
                json!({"rows":[],"groups":[],"checkedAt":null})
            };
            v["error"] = json!(error);
            v
        }
    };
    result["attemptedAt"] = json!(now);
    data.write(&key, result.clone())?;
    Ok(decorate(&a, target, result))
}
fn cli(language: Language, binary: &str, args: &[&str]) -> Result<Value, String> {
    connectors::parsed(language, binary, args, None)
}
fn console(base: &str, params: &[(&str, &str)]) -> String {
    let mut url = reqwest::Url::parse(base).unwrap();
    url.query_pairs_mut().extend_pairs(params.iter().copied());
    url.to_string()
}
struct Row<'a> {
    id: String,
    name: String,
    kind: &'a str,
    state: String,
    health: &'a str,
    region: String,
    at: Value,
    url: String,
    detail: String,
}
impl Row<'_> {
    fn json(self) -> Value {
        json!({"id":self.id,"name":self.name,"kind":self.kind,"state":self.state,"health":self.health,"region":self.region,"updatedAt":self.at,"url":self.url,"detail":self.detail})
    }
}
fn fetch(vault: &Vault, a: &Account, target: &str) -> Result<Value, String> {
    let language = a.language;
    let service = super::cloud_services::service(&a.service)
        .and_then(|s| s.inventory)
        .ok_or(language.text("This service is not supported.", "지원되지 않는 서비스"))?;
    service(vault, a, target)
}
pub(crate) fn github_inventory(_: &Vault, a: &Account, _: &str) -> Result<Value, String> {
    super::github_actions::inventory(a)
}
pub(crate) fn vercel_inventory(vault: &Vault, a: &Account, _: &str) -> Result<Value, String> {
    vercel(vault, a)
}
pub(crate) fn oci_inventory(_: &Vault, a: &Account, _: &str) -> Result<Value, String> {
    oracle(a)
}
pub(crate) fn gcp_inventory(_: &Vault, a: &Account, target: &str) -> Result<Value, String> {
    let language = a.language;
    if !target.is_empty() {
        return gcp(a, target);
    }
    let v = connectors::resources(a)?;
    let rows = v["rows"]
        .as_array()
        .ok_or(language.text("The project response is invalid.", "프로젝트 응답 오류"))?
        .iter()
        .map(|r| {
            Row {
                id: text(r, "/id"),
                name: text(r, "/name"),
                kind: "project",
                state: text(r, "/status"),
                health: "unknown",
                region: String::new(),
                at: Value::Null,
                url: console(
                    "https://console.cloud.google.com/home/dashboard",
                    &[("project", &text(r, "/id"))],
                ),
                detail: language
                    .text(
                        "Choose a project to check services, jobs and virtual machines.",
                        "프로젝트를 선택하면 Cloud Run·작업·VM을 조회해요.",
                    )
                    .into(),
            }
            .json()
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"rows":rows,"groups":[],"note":language.text("Up to 50 projects from the registered Google account. An active project does not guarantee that the app works.", "등록된 Google 계정의 프로젝트 목록 · 최대 50개. 프로젝트 활성 상태는 앱 정상 동작을 뜻하지 않아요."),"limited":rows.len()>=50}),
    )
}

fn vercel_get(
    language: Language,
    token: &str,
    path: &str,
    team: Option<&str>,
) -> Result<Value, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| {
            language.text(
                "The connection could not be initialized.",
                "연결 초기화 실패",
            )
        })?;
    let mut url = reqwest::Url::parse(&format!("{}{path}", super::cloud_releases::vercel_base()))
        .map_err(|_| language.text("The lookup path is invalid.", "조회 경로 오류"))?;
    if let Some(t) = team {
        url.query_pairs_mut().append_pair("teamId", t);
    }
    let reply = super::http::send(
        &client,
        &super::http::Request {
            method: "GET",
            url: url.as_str(),
            bearer: token,
            body: None,
        },
        &[],
        2_000_000,
    )
    .map_err(|failure| match failure {
        super::http::Failure::Send => language.text(
            "Check your network connection because the service could not be reached.",
            "Vercel에 연결하지 못했어요. 네트워크를 확인해 주세요.",
        ),
        super::http::Failure::Read => {
            language.text("The response could not be read.", "Vercel 응답 읽기 실패")
        }
        super::http::Failure::TooLarge => {
            language.text("The response is too large.", "Vercel 응답이 너무 커요.")
        }
    })?;
    if reply.status != 200 {
        return Err(match reply.status {
            401 | 403 => language
                .text(
                    "Check whether the token expired or team access is missing.",
                    "Vercel 토큰 만료 또는 팀 조회 권한을 확인해 주세요.",
                )
                .into(),
            429 => language
                .text(
                    "Try again later because you have reached the request limit.",
                    "Vercel 조회 한도에 도달했어요. 잠시 후 다시 시도해 주세요.",
                )
                .into(),
            code => language.text(
                format!("The lookup failed with HTTP {code}."),
                format!("Vercel 조회 실패 (HTTP {code})"),
            ),
        });
    }
    serde_json::from_slice(&reply.body).map_err(|_| {
        language
            .text("The response format is invalid.", "Vercel 응답 형식 오류")
            .into()
    })
}
fn team_id(language: Language, teams: &Value, scope: &str) -> Result<String, String> {
    let matches: Vec<_> = teams["teams"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|t| {
            ["id", "slug", "name"]
                .iter()
                .any(|k| t[*k].as_str() == Some(scope))
        })
        .collect();
    if matches.len() != 1 {
        return Err(language.text("Check the team ID or exact team name in Accounts & Vault because the team could not be found.", "Vercel 팀을 찾지 못했어요. 계정·금고에서 범위를 팀 ID 또는 정확한 팀 이름으로 확인해 주세요.").into());
    }
    matches[0]["id"].as_str().map(str::to_owned).ok_or(
        language
            .text("The team ID response is invalid.", "Vercel 팀 ID 응답 오류")
            .into(),
    )
}
fn vercel(vault: &Vault, a: &Account) -> Result<Value, String> {
    let language = a.language;
    let v = if a.kind == "api-key" {
        let token =
            zeroize::Zeroizing::new(vault.api_key_for_collection(&a.org, &a.id, "vercel", false)?);
        let team = if a.scope.is_empty() || a.scope.starts_with("env:") {
            None
        } else if a.scope.starts_with("team_") {
            Some(a.scope.clone())
        } else {
            Some(team_id(
                a.language,
                &vercel_get(a.language, &token, "/v2/teams?limit=100", None)?,
                &a.scope,
            )?)
        };
        vercel_get(
            a.language,
            &token,
            "/v6/deployments?limit=30",
            team.as_deref(),
        )?
    } else {
        if connectors::run("vercel", &["whoami"], None)?.trim() != a.identity {
            return Err(
                language.text("Reconnect in Accounts & Vault because the signed-in CLI account does not match the registered account.", "현재 Vercel CLI 계정이 등록한 계정과 달라요. 계정·금고에서 다시 연결해 주세요.")
                    .into(),
            );
        }
        let mut args = vec![
            "api",
            "/v6/deployments?limit=30",
            "--method",
            "GET",
            "--raw",
        ];
        if !a.scope.is_empty() {
            args.extend(["--scope", &a.scope]);
        }
        cli(a.language, "vercel", &args)?
    };
    let list = v["deployments"].as_array().ok_or(language.text(
        "The deployment list is invalid.",
        "Vercel 배포 목록 형식 오류",
    ))?;
    let rows = list
        .iter()
        .take(30)
        .map(|r| {
            let state = if r["readyState"].is_string() {
                text(r, "/readyState")
            } else {
                text(r, "/state")
            };
            let health = match state.as_str() {
                "READY" => "healthy",
                "ERROR" => "error",
                "BUILDING" | "QUEUED" | "INITIALIZING" => "progress",
                _ => "unknown",
            };
            let at = r["created"]
                .as_i64()
                .and_then(chrono::DateTime::from_timestamp_millis)
                .map(|t| json!(t.to_rfc3339()))
                .unwrap_or(Value::Null);
            let uid = text(r, "/uid");
            let mut url = reqwest::Url::parse("https://vercel.com").unwrap();
            url.path_segments_mut()
                .unwrap()
                .extend(["deployments", &uid]);
            Row {
                id: uid,
                name: text(r, "/name"),
                kind: "deployment",
                state,
                health,
                region: String::new(),
                at,
                url: url.to_string(),
                detail: format!(
                    "{} · {}",
                    r["target"].as_str().unwrap_or("preview"),
                    r.pointer("/meta/githubCommitRef")
                        .and_then(Value::as_str)
                        .unwrap_or(language.text("No branch information", "브랜치 정보 없음"))
                ),
            }
            .json()
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"rows":rows,"groups":[],"note":language.text("Up to 30 recent deployments. Readiness reflects deployment status only. Check traffic and error rates separately.", "최근 배포 최대 30개 · 배포 준비 상태이며 실제 트래픽·장애율은 별도 확인이 필요해요."),"limited":v["pagination"]["next"].is_number()||list.len()>=30}),
    )
}
fn gcp_health(r: &Value) -> (String, &'static str) {
    let condition = r
        .pointer("/status/conditions")
        .and_then(Value::as_array)
        .and_then(|a| a.iter().find(|c| c["type"] == "Ready"));
    match condition.and_then(|c| c["status"].as_str()) {
        Some("True") => ("READY".into(), "healthy"),
        Some("False") => ("NOT_READY".into(), "error"),
        _ => ("UNKNOWN".into(), "unknown"),
    }
}
fn gcp(a: &Account, project: &str) -> Result<Value, String> {
    let language = a.language;
    let mut rows = Vec::new();
    let mut groups = Vec::new();
    for kind in ["services", "jobs", "instances"] {
        let prefix = if kind == "instances" {
            vec!["compute", "instances", "list"]
        } else {
            vec!["run", kind, "list"]
        };
        let format = if kind == "instances" {
            "json(id,name,status,zone,creationTimestamp,machineType)"
        } else {
            "json(metadata.name,metadata.labels,status.conditions,status.latestReadyRevisionName,status.latestCreatedRevisionName,status.observedGeneration,metadata.generation,status.latestCreatedExecution,metadata.creationTimestamp)"
        };
        let mut args = prefix;
        args.extend([
            "--account",
            &a.identity,
            "--project",
            project,
            "--limit=50",
            "--format",
            format,
            "--quiet",
        ]);
        match cli(a.language, "gcloud", &args) {
            Ok(v) => {
                if let Some(list) = v.as_array() {
                    groups.push(json!({"kind":kind,"count":list.len(),"error":null,"limited":list.len()>=50}));
                    for r in list {
                        rows.push(gcp_row(r, kind, project));
                    }
                } else {
                    groups.push(json!({"kind":kind,"error":language.text("The response format is invalid.", "응답 형식 오류")}));
                }
            }
            Err(e) => groups.push(json!({"kind":kind,"error":e})),
        }
    }
    if groups.iter().all(|g| g["error"].is_string()) {
        return Err(language.text("Check your login, project permissions and enabled APIs.", "GCP 조회에 실패했어요. 로그인·프로젝트 권한·API 활성 상태를 확인해 주세요. API를 자동 활성화하지 않았어요.").into());
    }
    Ok(
        json!({"rows":rows,"groups":groups,"note":language.text("Up to 50 items of each kind in the selected project. This checks Cloud Run readiness, the last job run and VM power only. Costs and app responses are not measured.", "선택한 프로젝트 · 종류별 최대 50개. Cloud Run 준비 상태·작업의 최근 실행·VM 전원 상태만 조회하며 비용이나 앱 응답은 측정하지 않아요.")}),
    )
}
fn gcp_row(r: &Value, kind: &str, project: &str) -> Value {
    let name = if kind == "instances" {
        text(r, "/name")
    } else {
        text(r, "/metadata/name")
    };
    let region = if kind == "instances" {
        text(r, "/zone").rsplit('/').next().unwrap_or("").into()
    } else {
        text(r, "/metadata/labels/cloud.googleapis.com~1location")
    };
    let (state, health) = if kind == "instances" {
        let s = text(r, "/status");
        let h = match s.as_str() {
            "RUNNING" => "healthy",
            "PROVISIONING" | "STAGING" => "progress",
            _ => "unknown",
        };
        (s, h)
    } else if kind == "jobs" {
        match r
            .pointer("/status/latestCreatedExecution/completionStatus")
            .and_then(Value::as_str)
        {
            Some("EXECUTION_SUCCEEDED") => ("SUCCEEDED".into(), "healthy"),
            Some("EXECUTION_FAILED") => ("FAILED".into(), "error"),
            Some("EXECUTION_RUNNING") => ("RUNNING".into(), "progress"),
            _ => ("NO_EXECUTION_DATA".into(), "unknown"),
        }
    } else {
        let (s, h) = gcp_health(r);
        if r.pointer("/status/observedGeneration")
            .and_then(Value::as_i64)
            < r.pointer("/metadata/generation").and_then(Value::as_i64)
        {
            ("UPDATING".into(), "progress")
        } else {
            (s, h)
        }
    };
    let base = if kind == "instances" {
        "https://console.cloud.google.com/compute/instances"
    } else {
        "https://console.cloud.google.com/run"
    };
    let detail = if kind == "services" {
        text(r, "/status/latestReadyRevisionName")
    } else if kind == "jobs" {
        text(r, "/status/latestCreatedExecution/name")
    } else {
        text(r, "/machineType")
            .rsplit('/')
            .next()
            .unwrap_or("")
            .into()
    };
    let at = if kind == "jobs" {
        r.pointer("/status/latestCreatedExecution/completionTimestamp")
            .or_else(|| r.pointer("/status/latestCreatedExecution/creationTimestamp"))
            .cloned()
            .unwrap_or(Value::Null)
    } else if kind == "services" {
        r.pointer("/status/conditions")
            .and_then(Value::as_array)
            .and_then(|a| a.iter().find(|c| c["type"] == "Ready"))
            .and_then(|c| c.get("lastTransitionTime"))
            .cloned()
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    Row {
        id: format!("{kind}/{region}/{name}"),
        name,
        kind,
        state,
        health,
        region,
        at,
        url: console(base, &[("project", project)]),
        detail,
    }
    .json()
}
fn oracle(a: &Account) -> Result<Value, String> {
    let language = a.language;
    if a.scope.is_empty() {
        return Err(language
            .text(
                "Register a compartment scope.",
                "Oracle 컴파트먼트 범위를 등록해 주세요.",
            )
            .into());
    }
    let auth = if connectors::oci_security_session(&a.identity) {
        "security_token"
    } else {
        "api_key"
    };
    let output=connectors::run("oci",&["compute","instance","list","--profile",&a.identity,"--auth",auth,"--compartment-id",&a.scope,"--limit","50","--output","json","--query","data[].{id:id,name:\"display-name\",state:\"lifecycle-state\",region:\"region\",shape:shape,created:\"time-created\"}"],None)?;
    let v: Value = if output.trim().is_empty() {
        json!([])
    } else {
        serde_json::from_str(&output).map_err(|_| {
            language.text("The response format is invalid.", "Oracle 응답 형식 오류")
        })?
    };
    let list = v
        .as_array()
        .ok_or(language.text("The server list is invalid.", "Oracle 서버 목록 형식 오류"))?;
    let rows = list
        .iter()
        .take(50)
        .map(|r| {
            let state = text(r, "/state");
            let health = match state.as_str() {
                "RUNNING" => "healthy",
                "PROVISIONING" | "STARTING" | "STOPPING" => "progress",
                _ => "unknown",
            };
            let mut url = reqwest::Url::parse("https://cloud.oracle.com").unwrap();
            url.path_segments_mut()
                .unwrap()
                .extend(["compute", "instances", &text(r, "/id")]);
            Row {
                id: text(r, "/id"),
                name: text(r, "/name"),
                kind: "instance",
                state,
                health,
                region: text(r, "/region"),
                at: Value::Null,
                url: url.to_string(),
                detail: text(r, "/shape"),
            }
            .json()
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"rows":rows,"groups":[],"limited":list.len()>=50,"note":language.text("Up to 50 results in the registered region and compartment. RUNNING indicates VM power only. Check Docker and app deployments inside the server separately.", "등록 프로필의 리전·컴파트먼트만 조회 · 최대 50개. RUNNING은 VM 전원 상태이며 서버 안의 Docker·앱 배포 성공을 뜻하지 않아요.")}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn account(org: &str) -> Account {
        serde_json::from_value(json!({"id":"a","org":org,"service":"gcp","label":"test","identity":"test@example.com","scope":"","kind":"cli","archived":false,"hasSecret":false})).unwrap()
    }
    #[test]
    fn scope_and_cache_isolation() {
        let mut a = account("hobby");
        let key = cache_key(&a, "");
        a.org = "acme".into();
        assert_ne!(key, cache_key(&a, ""));
        a.scope = "only-project".into();
        assert!(target_checked(&a, "other-project").is_err());
        assert!(target_checked(&a, "only-project").is_ok());
        assert!(target_checked(&a, "--flag").is_err());
        assert_ne!(cache_key(&a, ""), cache_key(&a, "only-project"));
    }
    #[test]
    fn unknown_is_not_healthy_and_jobs_are_not_services() {
        assert_eq!(gcp_health(&json!({})).1, "unknown");
        assert_eq!(
            gcp_row(
                &json!({"metadata":{"name":"job"},"status":{"conditions":[{"type":"Ready","status":"True"}]} }),
                "jobs",
                "p"
            )["health"],
            "unknown"
        );
        assert_eq!(
            gcp_health(&json!({"status":{"conditions":[{"type":"Ready","status":"False"}]}})).1,
            "error"
        );
    }
    #[test]
    fn team_scope_fails_closed() {
        let teams = json!({"teams":[{"id":"team_a","name":"My projects","slug":"mine"}]});
        assert_eq!(
            team_id(Language::English, &teams, "My projects").unwrap(),
            "team_a"
        );
        assert!(team_id(Language::English, &teams, "wrong").is_err());
    }
    #[test]
    fn cache_age_does_not_become_fresh_after_failure() {
        let a = account("hobby");
        let old = json!({"checkedAt":"2020-01-01T00:00:00Z","attemptedAt":"2100-01-01T00:00:00Z","error":"offline","rows":[{"name":"previous"}]});
        let d = decorate(&a, "", old);
        assert_eq!(d["stale"], true);
        assert_eq!(d["rows"][0]["name"], "previous");
    }
}
