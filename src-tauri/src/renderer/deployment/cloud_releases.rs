use super::tickets::Tickets;
use super::{
    cloud_builds::Phrase,
    connectors,
    local_data::LocalData,
    vault::{Account, Vault},
};
use crate::language::Language;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::OnceLock, time::Duration};

#[derive(Deserialize)]
struct Endpoints {
    teams: String,
    deployments: String,
    deployment: String,
    create: String,
    project: String,
    promote: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiCopy {
    team_unverified: Phrase,
    invalid_path: Phrase,
    unconfirmed: Phrase,
    denied: Phrase,
    request_failed: Phrase,
    invalid_response: Phrase,
    invalid_list: Phrase,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiRelease {
    api_origin: String,
    override_env: String,
    console_origin: String,
    id_prefix: String,
    team_prefix: String,
    endpoints: Endpoints,
    copy: ApiCopy,
}
#[derive(Deserialize)]
struct IdPrefixes {
    pipeline: String,
    deployment: String,
    stage: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CliCopy {
    invalid_scope: Phrase,
    check_profile: Phrase,
    session_expired: Phrase,
    key_denied: Phrase,
    invalid_response: Phrase,
    outside_scope: Phrase,
    target_mismatch: Phrase,
    inactive_pipeline: Phrase,
    run_note: Phrase,
    invalid_deployment: Phrase,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CliRelease {
    cli_binary: String,
    scope_prefixes: Vec<String>,
    id_prefixes: IdPrefixes,
    max_reason_length: usize,
    copy: CliCopy,
}
impl CliRelease {
    fn covers(&self, a: &Account) -> bool {
        segment(&a.identity) && self.scope_prefixes.iter().any(|p| prefixed(&a.scope, p))
    }
}
#[derive(Deserialize)]
#[serde(tag = "kind")]
enum Release {
    #[serde(rename = "api-key")]
    Api(Box<ApiRelease>),
    #[serde(rename = "cli")]
    Cli(Box<CliRelease>),
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SharedCopy {
    check_target: Phrase,
    choose_account: Phrase,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Declaration {
    releases: BTreeMap<String, Release>,
    release_copy: SharedCopy,
}
fn declaration() -> &'static Declaration {
    static DECLARATION: OnceLock<Declaration> = OnceLock::new();
    DECLARATION.get_or_init(|| {
        serde_json::from_str(include_str!("../../../declarations/release-pipelines.json"))
            .expect("Invalid release pipeline declaration.")
    })
}
fn api_release() -> &'static ApiRelease {
    declaration()
        .releases
        .values()
        .find_map(|release| match release {
            Release::Api(api) => Some(api.as_ref()),
            Release::Cli(_) => None,
        })
        .expect("The release declaration has no API service.")
}
fn cli_release() -> &'static CliRelease {
    declaration()
        .releases
        .values()
        .find_map(|release| match release {
            Release::Cli(cli) => Some(cli.as_ref()),
            Release::Api(_) => None,
        })
        .expect("The release declaration has no CLI service.")
}
fn uses_cli(service: &str) -> bool {
    matches!(declaration().releases.get(service), Some(Release::Cli(_)))
}
fn connectable(a: &Account) -> bool {
    match declaration().releases.get(&a.service) {
        Some(Release::Api(_)) => a.kind == "api-key",
        Some(Release::Cli(_)) => a.kind == "cli",
        None => false,
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    VercelRedeploy {
        deployment: String,
        production: bool,
        #[serde(default)]
        latest: bool,
    },
    VercelPromote {
        deployment: String,
    },
    OracleRun {
        pipeline: String,
    },
    OracleApprove {
        deployment: String,
        stage: String,
        approve: bool,
        reason: String,
    },
}
fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}
fn segment(v: &str) -> bool {
    !v.is_empty()
        && v.len() < 256
        && v.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
}
fn prefixed(v: &str, prefix: &str) -> bool {
    segment(v) && v.starts_with(prefix)
}
fn validate(a: &Account, action: &Action) -> Result<(), String> {
    let language = a.language;
    let cli = cli_release();
    let valid = match action {
        Action::VercelRedeploy { deployment, .. } | Action::VercelPromote { deployment } => {
            super::cloud_services::uses_api_key(&a.service)
                && connectable(a)
                && prefixed(deployment, &api_release().id_prefix)
        }
        Action::OracleRun { pipeline } => {
            uses_cli(&a.service) && connectable(a) && prefixed(pipeline, &cli.id_prefixes.pipeline)
        }
        Action::OracleApprove {
            deployment,
            stage,
            reason,
            ..
        } => {
            uses_cli(&a.service)
                && connectable(a)
                && prefixed(deployment, &cli.id_prefixes.deployment)
                && prefixed(stage, &cli.id_prefixes.stage)
                && !reason.trim().is_empty()
                && reason.len() <= cli.max_reason_length
        }
    };
    if a.archived || !valid {
        return Err(declaration().release_copy.check_target.read(language));
    }
    if uses_cli(&a.service) && !cli.covers(a) {
        return Err(cli.copy.invalid_scope.read(language));
    }
    Ok(())
}
trait Api {
    fn get(&self, path: &str) -> Result<Value, String>;
    fn post(&self, path: &str, body: Value) -> Result<Value, String>;
    fn cli(&self, args: &[&str]) -> Result<Value, String>;
}
fn refusal(language: Language, status: u16) -> String {
    let copy = &api_release().copy;
    match status {
        401 | 403 => copy.denied.read(language),
        409 | 412 => language
            .text(
                "Refresh the list because the deployment status changed.",
                "배포 상태가 바뀌었어요. 다시 조회해 주세요.",
            )
            .into(),
        _ => copy.request_failed.with_status(language, status),
    }
}
struct Provider<'a> {
    account: &'a Account,
    token: zeroize::Zeroizing<String>,
    team: Option<String>,
    base: String,
    client: reqwest::blocking::Client,
}
fn resolved_base(override_url: Option<&str>, allow_override: bool) -> String {
    if !allow_override {
        return api_release().api_origin.clone();
    }
    let Some(raw) = override_url.map(str::trim).filter(|s| !s.is_empty()) else {
        return api_release().api_origin.clone();
    };
    let Ok(url) = reqwest::Url::parse(raw) else {
        return api_release().api_origin.clone();
    };
    let loopback = match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        None => false,
    };
    if matches!(url.scheme(), "http" | "https") && loopback {
        raw.trim_end_matches('/').to_owned()
    } else {
        api_release().api_origin.clone()
    }
}
pub(super) fn vercel_base() -> String {
    let allow = cfg!(debug_assertions) || std::env::var_os("T2E_PROFILE_ROOT").is_some();
    resolved_base(
        std::env::var(&api_release().override_env).ok().as_deref(),
        allow,
    )
}
impl<'a> Provider<'a> {
    fn new(vault: &Vault, a: &'a Account) -> Result<Self, String> {
        let token =
            if !a.archived && connectable(a) && super::cloud_services::uses_api_key(&a.service) {
                vault.api_key_for_collection(&a.org, &a.id, &a.service, false)?
            } else {
                String::new()
            };
        Self::with_base(a, token, vercel_base())
    }
    fn with_base(a: &'a Account, token: String, base: impl Into<String>) -> Result<Self, String> {
        let language = a.language;
        if a.archived || !connectable(a) {
            return Err(declaration().release_copy.choose_account.read(language));
        }
        let mut p = Self {
            account: a,
            token: zeroize::Zeroizing::new(token),
            team: None,
            base: base.into().trim_end_matches('/').to_owned(),
            client: reqwest::blocking::Client::builder()
                .timeout(Duration::from_secs(20))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| {
                    language.text(
                        "The connection could not be initialized.",
                        "연결 초기화 실패",
                    )
                })?,
        };
        if super::cloud_services::uses_api_key(&a.service)
            && !a.scope.is_empty()
            && !a.scope.starts_with("env:")
        {
            p.team = Some(if a.scope.starts_with(&api_release().team_prefix) {
                if !segment(&a.scope) {
                    return Err(language
                        .text("The team ID is invalid.", "팀 ID 오류")
                        .into());
                }
                a.scope.clone()
            } else {
                let teams = p.get(&api_release().endpoints.teams)?;
                let found: Vec<_> = teams["teams"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|t| ["id", "name", "slug"].iter().any(|k| s(t, k) == a.scope))
                    .collect();
                if found.len() != 1 || !segment(s(found[0], "id")) {
                    return Err(api_release().copy.team_unverified.read(language));
                }
                s(found[0], "id").into()
            });
        }
        Ok(p)
    }
    fn request(&self, path: &str, body: Option<Value>) -> Result<Value, String> {
        let language = self.account.language;
        let copy = &api_release().copy;
        let mut url = reqwest::Url::parse(&format!("{}{path}", self.base))
            .map_err(|_| copy.invalid_path.read(language))?;
        if let Some(t) = &self.team {
            url.query_pairs_mut().append_pair("teamId", t);
        }
        let reply = super::http::send(
            &self.client,
            &super::http::Request {
                method: if body.is_some() { "POST" } else { "GET" },
                url: url.as_str(),
                bearer: self.token.as_str(),
                body: body.as_ref(),
            },
            &[],
            2_000_000,
        )
        .map_err(|failure| match failure {
            super::http::Failure::Send => copy.unconfirmed.read(language),
            super::http::Failure::Read => language
                .text("The response could not be read.", "응답 읽기 실패")
                .into(),
            super::http::Failure::TooLarge => language
                .text("The response is too large.", "응답 크기 초과")
                .into(),
        })?;
        let code = reply.status;
        if !(200..300).contains(&code) {
            return Err(refusal(language, code));
        }
        if reply.body.is_empty() {
            Ok(json!({}))
        } else {
            serde_json::from_slice(&reply.body).map_err(|_| copy.invalid_response.read(language))
        }
    }
}
impl Api for Provider<'_> {
    fn get(&self, path: &str) -> Result<Value, String> {
        self.request(path, None)
    }
    fn post(&self, path: &str, body: Value) -> Result<Value, String> {
        self.request(path, Some(body))
    }
    fn cli(&self, args: &[&str]) -> Result<Value, String> {
        let language = self.account.language;
        let a = self.account;
        let auth = authentication(a);
        let mut command = args.to_vec();
        command.extend([
            "--profile",
            &a.identity,
            "--auth",
            auth,
            "--output",
            "json",
            "--no-retry",
            "--connection-timeout",
            "5",
            "--read-timeout",
            "15",
        ]);
        let declared = cli_release();
        let out = connectors::run(&declared.cli_binary, &command, None).map_err(|_| {
            if auth == "security_token" {
                declared.copy.session_expired.read(language)
            } else {
                declared.copy.key_denied.read(language)
            }
        })?;
        if out.trim().is_empty() {
            Ok(json!({}))
        } else {
            serde_json::from_str(&out).map_err(|_| declared.copy.invalid_response.read(language))
        }
    }
}
fn authentication(a: &Account) -> &'static str {
    if connectors::oci_security_session(&a.identity) {
        "security_token"
    } else {
        "api_key"
    }
}
fn api_row(v: &Value) -> Value {
    json!({"id":v.get("id").or_else(||v.get("uid")),"name":v["name"],"project":v.get("projectId").or_else(||v.pointer("/project/id")),"state":v.get("readyState").or_else(||v.get("state")),"target":v["target"],"branch":v.pointer("/meta/githubCommitRef").or_else(||v.pointer("/meta/gitlabCommitRef")).or_else(||v.pointer("/meta/bitbucketCommitRef")),"commit":v.pointer("/meta/githubCommitSha").or_else(||v.pointer("/meta/gitlabCommitSha")).or_else(||v.pointer("/meta/bitbucketCommitSha")),"url":format!("{}/deployments/{}",api_release().console_origin,v.get("id").or_else(||v.get("uid")).and_then(Value::as_str).filter(|v|segment(v)).unwrap_or(""))})
}
fn cli_row(v: &Value) -> Value {
    json!({"id":v["id"],"name":v["display-name"],"state":v["lifecycle-state"],"pipeline":v["deploy-pipeline-id"]})
}
fn stages(v: &Value) -> Vec<Value> {
    v.pointer("/deployment-execution-progress/deploy-stage-execution-progress").and_then(Value::as_object).into_iter().flat_map(|m|m.values()).filter(|p|s(p,"deploy-stage-type")=="MANUAL_APPROVAL"&&s(p,"status")=="IN_PROGRESS").map(|p|json!({"id":p["deploy-stage-id"],"name":p["deploy-stage-display-name"],"state":p["status"]})).collect()
}
fn compartment(v: &Value, a: &Account) -> Result<(), String> {
    let language = a.language;
    if s(v, "compartment-id") != a.scope {
        return Err(cli_release().copy.outside_scope.read(language));
    }
    Ok(())
}
fn cli_get(api: &impl Api, a: &Account, kind: &str, flag: &str, id: &str) -> Result<Value, String> {
    let language = a.language;
    let result = api.cli(&["devops", kind, "get", flag, id])?;
    let v = result["data"].clone();
    if s(&v, "id") != id {
        return Err(cli_release().copy.target_mismatch.read(language));
    }
    compartment(&v, a)?;
    Ok(v)
}
fn inspect(api: &impl Api, a: &Account, action: &Action) -> Result<(Value, String), String> {
    let language = a.language;
    validate(a, action)?;
    match action {
        Action::VercelRedeploy { deployment, .. } | Action::VercelPromote { deployment } => {
            let endpoints = &api_release().endpoints;
            let v = api.get(&path(&endpoints.deployment, "", deployment))?;
            let row = api_row(&v);
            if s(&row, "id") != deployment || !segment(s(&row, "project")) {
                return Err(language
                    .text(
                        "The deployment and project could not be verified.",
                        "배포와 프로젝트 정보를 확인하지 못했어요.",
                    )
                    .into());
            }
            if !["READY", "ERROR", "CANCELED"].contains(&s(&row, "state")) {
                return Err(language
                    .text(
                        "Choose this deployment again after it finishes.",
                        "진행 중인 배포는 완료된 뒤 다시 선택해 주세요.",
                    )
                    .into());
            }
            if matches!(action, Action::VercelPromote { .. }) && s(&row, "state") != "READY" {
                return Err(language
                    .text(
                        "Only ready deployments can go to production.",
                        "준비가 완료된 배포만 운영에 반영할 수 있어요.",
                    )
                    .into());
            }
            let project = api.get(&path(&endpoints.project, s(&row, "project"), ""))?;
            if s(&project, "id") != s(&row, "project") {
                return Err(language
                    .text(
                        "The project response does not match.",
                        "프로젝트 응답 불일치",
                    )
                    .into());
            }
            let latest = matches!(action, Action::VercelRedeploy { latest: true, .. });
            if latest && s(&row, "branch").is_empty() {
                return Err(language.text("Redeploy from the same source or specify a source in the console because this deployment has no branch information.", "브랜치 정보가 없는 배포예요. 같은 소스로 재배포하거나 콘솔에서 소스를 지정해 주세요.").into());
            }
            let mut displayed = row.clone();
            if latest {
                displayed["commit"] = Value::Null;
            }
            let summary = json!({"deployment":displayed,"sourceMode":if latest{language.text("Latest commit on the selected branch at run time", "선택한 브랜치의 실행 시점 최신 커밋")}else{language.text("Source of the selected existing deployment", "선택한 기존 배포의 소스")},"operation":if matches!(action,Action::VercelPromote{..}){language.text("Approve promotion to production", "운영 반영 승인")}else{language.text("Redeploy", "재배포")},"environment":match action{Action::VercelRedeploy{production:false,..}=>"preview",_=>"production"},"rebuild":!matches!(action,Action::VercelPromote{..})||s(&row,"target")!="production","note":if latest{language.text("The branch can change after confirmation. The build uses the latest commit when sent. A production deployment can redirect domain traffic.", "확인 후에도 브랜치가 바뀔 수 있으며, 전송 시점의 최신 커밋을 빌드합니다. 운영 배포는 도메인 트래픽을 변경할 수 있어요.")}else{language.text("This uses the selected deployment’s source. Promotion to production can redirect domain traffic.", "선택한 배포의 소스를 사용합니다. 운영 반영은 도메인 트래픽을 변경할 수 있어요.")}});
            let fingerprint = crate::sha256_hex(json!([row, project]).to_string());
            Ok((summary, fingerprint))
        }
        Action::OracleRun { pipeline } => {
            let p = cli_get(api, a, "deploy-pipeline", "--pipeline-id", pipeline)?;
            if s(&p, "lifecycle-state") != "ACTIVE" {
                return Err(cli_release().copy.inactive_pipeline.read(language));
            }
            let st = api.cli(&[
                "devops",
                "deploy-stage",
                "list",
                "--pipeline-id",
                pipeline,
                "--limit",
                "100",
            ])?;
            if st["opc-next-page"].is_string() {
                return Err(language
                    .text(
                        "There are more than 100 stages, so the full list could not be verified.",
                        "단계가 100개를 초과해 전체 확인할 수 없어요.",
                    )
                    .into());
            }
            let summary = json!({"pipeline":cli_row(&p),"operation":language.text("Run pipeline", "파이프라인 실행"),"note":cli_release().copy.run_note.read(language),"stages":st["data"]["items"].as_array().into_iter().flatten().map(|v|json!({"name":v["display-name"],"type":v["deploy-stage-type"]})).collect::<Vec<_>>()});
            Ok((summary, crate::sha256_hex(json!([p, st]).to_string())))
        }
        Action::OracleApprove {
            deployment,
            stage,
            approve,
            reason,
        } => {
            let v = cli_get(api, a, "deployment", "--deployment-id", deployment)?;
            let pending = stages(&v);
            if s(&v, "lifecycle-state") != "IN_PROGRESS"
                || !pending.iter().any(|p| s(p, "id") == stage)
            {
                return Err(language
                    .text(
                        "This stage is no longer waiting for manual approval.",
                        "이 단계는 더 이상 수동 승인 대기가 아니에요.",
                    )
                    .into());
            }
            let st = cli_get(api, a, "deploy-stage", "--stage-id", stage)?;
            if st["deploy-pipeline-id"] != v["deploy-pipeline-id"]
                || s(&st, "deploy-stage-type") != "MANUAL_APPROVAL"
            {
                return Err(language
                    .text(
                        "The approval stage does not match the deployment pipeline.",
                        "승인 단계가 배포 파이프라인과 일치하지 않아요.",
                    )
                    .into());
            }
            let summary = json!({"deployment":cli_row(&v),"stage":stage,"reason":reason,"operation":if *approve{language.text("Approve deployment", "배포 승인")}else{language.text("Deny deployment", "배포 거절")}});
            Ok((summary, crate::sha256_hex(json!([v, st]).to_string())))
        }
    }
}
fn path(template: &str, project: &str, deployment: &str) -> String {
    template
        .replace("{project}", project)
        .replace("{deployment}", deployment)
}
fn submit(api: &impl Api, action: &Action, summary: &Value) -> Result<Value, String> {
    let endpoints = &api_release().endpoints;
    match action {
        Action::VercelRedeploy {
            deployment,
            production,
            latest,
        } => {
            let mut body = json!({"deploymentId":deployment,"name":summary["deployment"]["name"],"withLatestCommit":latest});
            if *production {
                body["target"] = json!("production")
            }
            api.post(&endpoints.create, body).map(|v| api_row(&v))
        }
        Action::VercelPromote { deployment } => {
            if s(&summary["deployment"], "target") == "production" {
                api.post(
                    &path(
                        &endpoints.promote,
                        s(&summary["deployment"], "project"),
                        deployment,
                    ),
                    json!({}),
                )?;
                Ok(summary["deployment"].clone())
            } else {
                api.post(&endpoints.create,json!({"deploymentId":deployment,"name":summary["deployment"]["name"],"target":"production","meta":{"action":"promote"}})).map(|v|api_row(&v))
            }
        }
        Action::OracleRun { pipeline } => api
            .cli(&[
                "devops",
                "deployment",
                "create-pipeline-deployment",
                "--pipeline-id",
                pipeline,
            ])
            .map(|v| cli_row(&v["data"])),
        Action::OracleApprove {
            deployment,
            stage,
            approve,
            reason,
        } => {
            api.cli(&[
                "devops",
                "deployment",
                "approve",
                "--deployment-id",
                deployment,
                "--stage-id",
                stage,
                "--action",
                if *approve { "APPROVE" } else { "REJECT" },
                "--reason",
                reason,
            ])?;
            Ok(summary["deployment"].clone())
        }
    }
}
pub fn list(vault: &Vault, org: &str, id: &str, deployment: Option<&str>) -> Result<Value, String> {
    let a = vault.account(org, id)?;
    let api = Provider::new(vault, &a)?;
    list_api(&api, &a, org, deployment)
}

fn list_api(
    api: &impl Api,
    a: &Account,
    org: &str,
    deployment: Option<&str>,
) -> Result<Value, String> {
    let language = a.language;
    if let Some(id) = deployment {
        if !uses_cli(&a.service) || !prefixed(id, &cli_release().id_prefixes.deployment) {
            return Err(cli_release().copy.invalid_deployment.read(language));
        }
        let v = cli_get(api, a, "deployment", "--deployment-id", id)?;
        let mut row = cli_row(&v);
        row["stages"] = json!(stages(&v));
        return Ok(row);
    }
    let (rows, pipelines, auth, limited) = if super::cloud_services::uses_api_key(&a.service) {
        let v = api.get(&api_release().endpoints.deployments)?;
        let rows = v["deployments"]
            .as_array()
            .ok_or_else(|| api_release().copy.invalid_list.read(language))?
            .iter()
            .map(api_row)
            .collect::<Vec<_>>();
        (rows, vec![], "api_key", v["pagination"]["next"].is_number())
    } else {
        if !cli_release().covers(a) {
            return Err(cli_release().copy.check_profile.read(language));
        }
        let p = api.cli(&[
            "devops",
            "deploy-pipeline",
            "list",
            "--compartment-id",
            &a.scope,
            "--limit",
            "50",
        ])?;
        let d = api.cli(&[
            "devops",
            "deployment",
            "list",
            "--compartment-id",
            &a.scope,
            "--limit",
            "30",
            "--sort-order",
            "DESC",
        ])?;
        let pipelines = p["data"]["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|v| s(v, "compartment-id") == a.scope)
            .map(cli_row)
            .collect();
        let rows = d["data"]["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|v| s(v, "compartment-id") == a.scope)
            .map(|v| {
                let mut row = cli_row(v);
                row["stages"] = json!(stages(v));
                row
            })
            .collect();
        (
            rows,
            pipelines,
            authentication(a),
            p["opc-next-page"].is_string() || d["opc-next-page"].is_string(),
        )
    };
    Ok(
        json!({"kind":"cloud-releases","org":org,"account":{"id":a.id,"label":a.label,"service":a.service},"rows":rows,"pipelines":pipelines,"authentication":auth,"limited":limited,"checkedAt":crate::clock::moment().to_rfc3339()}),
    )
}
#[derive(Clone)]
struct Ticket {
    action: Action,
    summary: Value,
    fingerprint: String,
}
#[derive(Default)]
struct Decisions {
    tickets: Tickets<Ticket>,
}
static DECISIONS: OnceLock<Decisions> = OnceLock::new();
fn audit_key(a: &Account, action: &Action) -> String {
    let target = match action {
        Action::OracleApprove {
            deployment, stage, ..
        } => json!([deployment, stage]),
        _ => serde_json::to_value(action).unwrap(),
    };
    format!(
        "cloud-release-{}",
        crate::sha256_hex(json!([a.service, a.identity, a.scope, target]).to_string())
    )
}
fn blocks(prior: &Value, action: &Action) -> bool {
    if !prior.is_object() {
        return false;
    }
    if matches!(action, Action::OracleApprove { .. }) || prior["state"] != "accepted" {
        return true;
    }
    prior["at"]
        .as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .is_none_or(|at| {
            crate::clock::moment()
                .signed_duration_since(at)
                .num_seconds()
                < 120
        })
}
impl Decisions {
    fn prepare(
        &self,
        data: &LocalData,
        api: &impl Api,
        a: &Account,
        org: &str,
        action: Action,
    ) -> Result<Value, String> {
        let language = a.language;
        let (summary, fingerprint) = inspect(api, a, &action)?;
        let prior = data.read(&audit_key(a, &action))?;
        if blocks(&prior, &action) {
            return Err(language.text("Choose another deployment or check the console for the result because a run was already requested for this target.", "이 대상은 이미 실행을 요청했어요. 새 배포를 선택하거나 콘솔에서 결과를 확인해 주세요.").into());
        }
        let ticket = Ticket {
            action,
            summary: summary.clone(),
            fingerprint,
        };
        let (id, expires) =
            self.tickets
                .hold(a, org, ticket, crate::clock::moment().timestamp_millis())?;
        Ok(
            json!({"ticket":id,"expiresAt":expires,"org":org,"account":{"id":a.id,"label":a.label},"summary":summary}),
        )
    }
    fn commit(
        &self,
        data: &LocalData,
        api: &impl Api,
        a: &Account,
        org: &str,
        id: &str,
    ) -> Result<Value, String> {
        let language = a.language;
        let (t, _lock) =
            self.tickets
                .take(a, org, id, crate::clock::moment().timestamp_millis())?;
        let key = audit_key(a, &t.action);
        if blocks(&data.read(&key)?, &t.action) {
            return Err(language
                .text(
                    "This request was already attempted and will not be sent again.",
                    "이미 처리 시도한 요청이에요. 중복 전송하지 않습니다.",
                )
                .into());
        }
        let (_, current) = inspect(api, a, &t.action)?;
        if current != t.fingerprint {
            return Err(language
                .text(
                    "Review the new status because the target changed after confirmation.",
                    "확인 후 대상이 바뀌었어요. 새 상태를 검토해 주세요.",
                )
                .into());
        }
        let mut audit = json!({"org":org,"accountId":a.id,"state":"unconfirmed","at":crate::clock::moment().to_rfc3339(),"summary":t.summary});
        data.write(&key, audit.clone())?;
        let sent = submit(api, &t.action, &t.summary);
        let accepted = sent.is_ok();
        audit["state"] = json!(if accepted { "accepted" } else { "unconfirmed" });
        let result = sent.as_ref().ok().cloned();
        if let Some(v) = &result {
            audit["result"] = v.clone()
        }
        let saved = data.write(&key, audit).is_ok();
        Ok(
            json!({"accepted":accepted,"result":result,"auditSaved":saved,"error":sent.err(),"message":if accepted{language.text("The service accepted the request, so check the list to see whether deployment and promotion finished.", "서비스가 요청을 접수했어요. 배포·운영 반영 완료는 목록에서 확인해 주세요.")}else{language.text("Check the console for the unconfirmed result because the request will not be resent automatically.", "전송 결과를 확인하지 못했어요. 자동 재전송하지 않습니다. 콘솔에서 상태를 확인해 주세요.")}}),
        )
    }
}
pub fn prepare(
    data: &LocalData,
    vault: &Vault,
    org: &str,
    id: &str,
    action: Action,
) -> Result<Value, String> {
    let a = vault.account(org, id)?;
    validate(&a, &action)?;
    let api = Provider::new(vault, &a)?;
    DECISIONS
        .get_or_init(Default::default)
        .prepare(data, &api, &a, org, action)
}
pub fn commit(
    data: &LocalData,
    vault: &Vault,
    org: &str,
    id: &str,
    ticket: &str,
) -> Result<Value, String> {
    let a = vault.account(org, id)?;
    let api = Provider::new(vault, &a)?;
    DECISIONS
        .get_or_init(Default::default)
        .commit(data, &api, &a, org, ticket)
}

#[cfg(test)]
#[path = "cloud_releases_tests.rs"]
mod tests;
