use super::{
    cloud_services::{field, message, service, ApiKey, CloudService},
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
    !a.archived && service(&a.service).is_some_and(|s| s.supported_kinds.contains(&a.kind))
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
    let Some(rule) = service(&a.service)
        .filter(|s| s.targets)
        .and_then(|s| s.target_rule.as_ref())
    else {
        return Err(language
            .text("Check the project ID.", "프로젝트 ID를 확인해 주세요.")
            .into());
    };
    let allowed = field(rule, "alphabet");
    if target.len() > rule["maxLength"].as_u64().unwrap() as usize
        || !target.chars().all(|c| allowed.contains(c))
        || target.starts_with(field(rule, "forbiddenStart"))
    {
        return Err(message(&rule["invalid"], language).into());
    }
    if rule["matchScope"] == true && !a.scope.is_empty() && a.scope != target {
        return Err(message(&rule["outside"], language).into());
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
        .is_none_or(|d| crate::clock::moment()
            .signed_duration_since(d)
            .num_seconds()
            > 300));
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
    let now = crate::clock::moment().to_rfc3339();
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
    let s = service(&a.service)
        .ok_or(language.text("This service is not supported.", "지원되지 않는 서비스"))?;
    match s.inventory["strategy"].as_str() {
        Some("workflows") => super::github_actions::inventory(a),
        Some("deploymentsApiOrCli") => deployments(vault, a, s),
        Some("groupedCliProject") if target.is_empty() => projects(a, &s.inventory),
        Some("groupedCliProject") => grouped(a, target, s),
        Some("cliInstances") => instances(a, s),
        _ => Err(language
            .text("This service is not supported.", "지원되지 않는 서비스")
            .into()),
    }
}
fn projects(a: &Account, spec: &Value) -> Result<Value, String> {
    let language = a.language;
    let v = connectors::resources(a)?;
    let rows = v["rows"]
        .as_array()
        .ok_or(message(&spec["projectError"], language))?
        .iter()
        .map(|r| {
            Row {
                id: text(r, "/id"),
                name: text(r, "/name"),
                kind: field(spec, "projectKind"),
                state: text(r, "/status"),
                health: "unknown",
                region: String::new(),
                at: Value::Null,
                url: console(
                    field(spec, "projectConsole"),
                    &[(field(spec, "queryKey"), &text(r, "/id"))],
                ),
                detail: message(&spec["projectDetail"], language).into(),
            }
            .json()
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"rows":rows,"groups":[],"note":message(&spec["projectNote"],language),"limited":rows.len()>=limit(spec,"projectLimit")}),
    )
}

fn api_base(api: &ApiKey, raw: Option<&str>, allowed: bool) -> String {
    if allowed {
        if let Some(raw) = raw.map(str::trim) {
            if let Ok(url) = url::Url::parse(raw) {
                let local = match url.host() {
                    Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
                    Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
                    Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
                    None => false,
                };
                if local
                    && matches!(url.scheme(), "http" | "https")
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none()
                {
                    return raw.trim_end_matches('/').to_owned();
                }
            }
        }
    }
    api.origin.clone()
}
fn api_get(
    spec: &Value,
    api: &ApiKey,
    language: Language,
    token: &str,
    path: &str,
    team: Option<&str>,
) -> Result<Value, String> {
    let allowed = cfg!(debug_assertions) || std::env::var_os("T2E_PROFILE_ROOT").is_some();
    let base = api_base(
        api,
        std::env::var(&api.override_env).ok().as_deref(),
        allowed,
    );
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| message(&spec["errors"]["connect"], language))?;
    let mut url = reqwest::Url::parse(&format!("{}{path}", base))
        .map_err(|_| message(&spec["errors"]["path"], language))?;
    if let Some(t) = team {
        url.query_pairs_mut()
            .append_pair(field(spec, "teamQuery"), t);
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
        super::http::Failure::Send => message(&spec["errors"]["send"], language),
        super::http::Failure::Read => message(&spec["errors"]["read"], language),
        super::http::Failure::TooLarge => message(&spec["errors"]["tooLarge"], language),
    })?;
    if reply.status != 200 {
        return Err(match reply.status {
            401 | 403 => message(&spec["errors"]["access"], language).into(),
            429 => message(&spec["errors"]["rate"], language).into(),
            code => message(&spec["errors"]["http"], language).replace("{code}", &code.to_string()),
        });
    }
    serde_json::from_slice(&reply.body)
        .map_err(|_| message(&spec["errors"]["invalid"], language).into())
}
fn team_id(spec: &Value, language: Language, teams: &Value, scope: &str) -> Result<String, String> {
    let matches: Vec<_> = teams[field(spec, "teamList")]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|t| {
            spec["teamFields"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(Value::as_str)
                .any(|k| t[k].as_str() == Some(scope))
        })
        .collect();
    if matches.len() != 1 {
        return Err(message(&spec["errors"]["team"], language).into());
    }
    matches[0][field(spec, "teamId")]
        .as_str()
        .map(str::to_owned)
        .ok_or(message(&spec["errors"]["teamId"], language).into())
}
fn deployments(vault: &Vault, a: &Account, s: &CloudService) -> Result<Value, String> {
    let language = a.language;
    let spec = &s.inventory;

    let v = if a.kind == "api-key" {
        let api = s
            .api_key
            .as_ref()
            .ok_or(message(&spec["errors"]["access"], language))?;
        let token =
            zeroize::Zeroizing::new(vault.api_key_for_collection(&a.org, &a.id, &s.id, false)?);
        let team = if a.scope.is_empty() || a.scope.starts_with(field(spec, "ignoreScope")) {
            None
        } else if a.scope.starts_with(field(spec, "scopePrefix")) {
            Some(a.scope.clone())
        } else {
            Some(team_id(
                spec,
                a.language,
                &api_get(
                    spec,
                    api,
                    a.language,
                    &token,
                    field(spec, "teamsPath"),
                    None,
                )?,
                &a.scope,
            )?)
        };
        api_get(
            spec,
            api,
            a.language,
            &token,
            field(spec, "path"),
            team.as_deref(),
        )?
    } else {
        connectors::query(s, spec, a, "")?
    };
    let list = v[field(spec, "list")]
        .as_array()
        .ok_or(message(&spec["errors"]["list"], language))?;
    let rows = list
        .iter()
        .take(limit(spec, "limit"))
        .map(|r| {
            let state = if r
                .pointer(field(spec, "state"))
                .is_some_and(Value::is_string)
            {
                text(r, field(spec, "state"))
            } else {
                text(r, field(spec, "fallbackState"))
            };
            let health = health_for(spec, &state);
            let at = r
                .pointer(field(spec, "created"))
                .unwrap_or(&Value::Null)
                .as_i64()
                .and_then(chrono::DateTime::from_timestamp_millis)
                .map(|t| json!(t.to_rfc3339()))
                .unwrap_or(Value::Null);
            let uid = text(r, field(spec, "id"));
            let url = console_item(spec, &uid);
            Row {
                id: uid,
                name: text(r, field(spec, "name")),
                kind: field(spec, "kind"),
                state,
                health,
                region: String::new(),
                at,
                url,
                detail: format!(
                    "{} · {}",
                    r.pointer(field(spec, "target"))
                        .and_then(Value::as_str)
                        .unwrap_or(field(spec, "defaultTarget")),
                    r.pointer(field(spec, "branch"))
                        .and_then(Value::as_str)
                        .unwrap_or(message(&spec["errors"]["branch"], language))
                ),
            }
            .json()
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"rows":rows,"groups":[],"note":message(&spec["note"],language),"limited":v.pointer(field(spec,"next")).is_some_and(Value::is_number)||list.len()>=limit(spec,"limit")}),
    )
}
fn limit(spec: &Value, key: &str) -> usize {
    spec[key].as_u64().unwrap() as usize
}
fn console_item(spec: &Value, id: &str) -> String {
    let mut url = reqwest::Url::parse(field(spec, "console")).unwrap();
    url.path_segments_mut().unwrap().push(id);
    url.to_string()
}
fn health_for<'a>(spec: &'a Value, state: &str) -> &'a str {
    spec["health"][state].as_str().unwrap_or("unknown")
}
fn grouped(a: &Account, project: &str, s: &CloudService) -> Result<Value, String> {
    let language = a.language;
    let spec = &s.inventory;
    let mut rows = Vec::new();
    let mut groups = Vec::new();
    for group in spec["groups"].as_array().unwrap() {
        let kind = field(group, "kind");
        match connectors::query(s, group, a, project) {
            Ok(v) => {
                if let Some(list) = v.as_array() {
                    groups.push(json!({"kind":kind,"count":list.len(),"error":null,"limited":list.len()>=limit(spec,"limit")}));
                    rows.extend(list.iter().map(|r| group_row(r, group, project)));
                } else {
                    groups.push(json!({"kind":kind,"error":message(&spec["invalid"],language)}));
                }
            }
            Err(e) => groups.push(json!({"kind":kind,"error":e})),
        }
    }
    if groups.iter().all(|g| g["error"].is_string()) {
        return Err(message(&spec["failed"], language).into());
    }
    Ok(json!({"rows":rows,"groups":groups,"note":message(&spec["note"],language)}))
}
fn group_row(r: &Value, spec: &Value, project: &str) -> Value {
    let kind = field(spec, "kind");
    let read = |key: &str| {
        let value = text(r, field(spec, key));
        if spec["lastSegment"] == true {
            value.rsplit('/').next().unwrap_or_default().to_owned()
        } else {
            value
        }
    };
    let name = read("name");
    let region = read("region");
    let detail = read("detail");
    let condition = spec["conditions"]
        .as_str()
        .and_then(|p| r.pointer(p))
        .and_then(Value::as_array)
        .and_then(|list| {
            list.iter()
                .find(|c| c[field(spec, "typeField")] == spec["condition"])
        });
    let (state, health) = if spec["states"].is_object() {
        let observed = spec["observed"]
            .as_str()
            .and_then(|p| r.pointer(p))
            .and_then(Value::as_i64);
        let generation = spec["generation"]
            .as_str()
            .and_then(|p| r.pointer(p))
            .and_then(Value::as_i64);
        let raw = if spec["conditions"].is_string() {
            condition.and_then(|c| c[field(spec, "statusField")].as_str())
        } else {
            r.pointer(field(spec, "state")).and_then(Value::as_str)
        };
        let pair = if observed < generation {
            Some(&spec["updating"])
        } else {
            raw.and_then(|v| spec["states"].get(v))
        };
        match pair {
            Some(pair) => (pair[0].as_str().unwrap().into(), pair[1].as_str().unwrap()),
            None => (field(spec, "fallback").into(), "unknown"),
        }
    } else {
        let state = read("state");
        let health = health_for(spec, &state);
        (state, health)
    };
    let at = condition
        .and_then(|c| c.get(field(spec, "transition")))
        .or_else(|| {
            spec["timestamp"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .find_map(|p| r.pointer(p))
        })
        .cloned()
        .unwrap_or(Value::Null);
    Row {
        id: format!("{kind}/{region}/{name}"),
        name,
        kind,
        state,
        health,
        region,
        at,
        url: console(
            field(spec, "console"),
            &[(field(spec, "queryKey"), project)],
        ),
        detail,
    }
    .json()
}
fn instances(a: &Account, s: &CloudService) -> Result<Value, String> {
    let language = a.language;
    let spec = &s.inventory;
    let v = connectors::query(s, spec, a, "")?;
    let list = v
        .as_array()
        .ok_or(message(&spec["invalidList"], language))?;
    let rows = list
        .iter()
        .take(limit(spec, "limit"))
        .map(|r| {
            let state = text(r, field(spec, "state"));
            let id = text(r, field(spec, "id"));
            Row {
                health: health_for(spec, &state),
                state,
                url: console_item(spec, &id),
                id,
                kind: field(spec, "kind"),
                name: text(r, field(spec, "name")),
                region: text(r, field(spec, "region")),
                detail: text(r, field(spec, "detail")),
                at: Value::Null,
            }
            .json()
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"rows":rows,"groups":[],"limited":list.len()>=limit(spec,"limit"),"note":message(&spec["note"],language)}),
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
        let groups = service("gcp").unwrap().inventory["groups"]
            .as_array()
            .unwrap();
        let find = |kind: &str| groups.iter().find(|g| g["kind"] == kind).unwrap();
        let health = |r: &Value| {
            group_row(r, find("services"), "p")["health"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        assert_eq!(health(&json!({})), "unknown");
        assert_eq!(
            group_row(
                &json!({"metadata":{"name":"job"},"status":{"conditions":[{"type":"Ready","status":"True"}]} }),
                find("jobs"),
                "p"
            )["health"],
            "unknown"
        );
        assert_eq!(
            health(&json!({"status":{"conditions":[{"type":"Ready","status":"False"}]}})),
            "error"
        );
    }
    #[test]
    fn team_scope_fails_closed() {
        let spec = &service("vercel").unwrap().inventory;
        let teams = json!({"teams":[{"id":"team_a","name":"My projects","slug":"mine"}]});
        assert_eq!(
            team_id(spec, Language::English, &teams, "My projects").unwrap(),
            "team_a"
        );
        assert!(team_id(spec, Language::English, &teams, "wrong").is_err());
    }
    #[test]
    fn cache_age_does_not_become_fresh_after_failure() {
        let a = account("hobby");
        let old = json!({"checkedAt":"2020-01-01T00:00:00Z","attemptedAt":"2100-01-01T00:00:00Z","error":"offline","rows":[{"name":"previous"}]});
        let d = decorate(&a, "", old);
        assert_eq!(d["stale"], true);
        assert_eq!(d["rows"][0]["name"], "previous");
    }

    #[test]
    fn inventory_override_is_loopback_only() {
        let api = service("vercel").unwrap().api_key.as_ref().unwrap();
        assert_eq!(
            api_base(api, Some("http://[::1]:9988/"), true),
            "http://[::1]:9988"
        );
        for bad in [
            "http://localhost.invalid",
            "https://example.org",
            "file:///tmp/test",
            "https://localhost@remote.example",
        ] {
            assert_eq!(api_base(api, Some(bad), true), api.origin);
        }
        assert_eq!(api_base(api, Some("http://127.0.0.1"), false), api.origin);
    }
}
