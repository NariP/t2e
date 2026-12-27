use super::{
    connectors,
    local_data::LocalData,
    tickets::Tickets,
    vault::{Account, Vault},
};
use crate::language::Language;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::OnceLock, time::Duration};
const SERVICE: &str = "github";
fn text(v: &Value, k: &str) -> String {
    v.pointer(k)
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(500)
        .collect()
}
fn hash(v: &Value) -> String {
    crate::sha256_hex(v.to_string())
}
fn component(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}
fn validate(a: &Account, repo: &str) -> Result<(), String> {
    let language = a.language;
    if a.archived || a.service != SERVICE || a.kind != "cli" || !a.identity.ends_with("@github.com")
    {
        return Err(language
            .text(
                "Choose a registered CLI account for the public site.",
                "등록된 github.com CLI 계정을 선택해 주세요.",
            )
            .into());
    }
    let p: Vec<_> = repo.split('/').collect();
    if p.len() != 2 || !p.iter().all(|s| component(s)) {
        return Err(language
            .text(
                "Enter the repository as owner/name.",
                "저장소는 소유자/이름 형식이어야 해요.",
            )
            .into());
    }
    if !a.scope.is_empty()
        && !a.scope.eq_ignore_ascii_case(p[0])
        && !a.scope.eq_ignore_ascii_case(repo)
    {
        return Err(language
            .text(
                "The repository is outside the scope registered for this account.",
                "등록 계정의 저장소 범위를 벗어났어요.",
            )
            .into());
    }
    Ok(())
}
fn number(language: Language, id: u64) -> Result<(), String> {
    if id == 0 || id > 9_007_199_254_740_991 {
        Err(language
            .text("The ID is invalid.", "GitHub ID 형식 오류")
            .into())
    } else {
        Ok(())
    }
}
fn ref_checked(language: Language, r: &str) -> Result<(), String> {
    if r.is_empty()
        || r.len() > 200
        || r.starts_with('-')
        || r.contains("..")
        || r.contains("@{")
        || r.chars()
            .any(|c| c.is_control() || c.is_whitespace() || "~^:?*[\\".contains(c))
    {
        Err(language
            .text(
                "Check the branch or tag name.",
                "브랜치·태그 이름을 확인해 주세요.",
            )
            .into())
    } else {
        Ok(())
    }
}
fn enc(s: &str) -> String {
    percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
}
trait Api {
    fn get(&self, path: &str) -> Result<Value, String>;
    fn post(&self, path: &str, body: &Value) -> Result<Value, String>;
}
struct GitHub {
    language: Language,
    client: reqwest::blocking::Client,
    token: zeroize::Zeroizing<String>,
}
impl GitHub {
    fn new(a: &Account) -> Result<Self, String> {
        let language = a.language;
        let login = a
            .identity
            .strip_suffix("@github.com")
            .filter(|s| component(s))
            .ok_or(language.text("The account is invalid.", "GitHub 계정 형식 오류"))?;
        let token = zeroize::Zeroizing::new(
            connectors::run(
                "gh",
                &["auth", "token", "--hostname", "github.com", "--user", login],
                None,
            )?
            .trim()
            .to_owned(),
        );
        let api = Self {
            language: a.language,
            client: reqwest::blocking::Client::builder()
                .timeout(Duration::from_secs(20))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| {
                    language.text(
                        "The connection could not be initialized.",
                        "GitHub 연결 초기화 실패",
                    )
                })?,
            token,
        };
        if !text(&api.get("/user")?, "/login").eq_ignore_ascii_case(login) {
            return Err(language
                .text(
                    "The selected account does not match the signed-in account.",
                    "선택한 계정과 GitHub 로그인 계정이 달라요.",
                )
                .into());
        }
        Ok(api)
    }
    fn request(&self, path: &str, body: Option<&Value>) -> Result<Value, String> {
        let language = self.language;
        if !path.starts_with('/') || path.starts_with("//") {
            return Err(language
                .text("The request path is invalid.", "GitHub 경로 오류")
                .into());
        }
        let url = format!("https://api.github.com{path}");
        let reply = super::http::send(
            &self.client,
            &super::http::Request {
                method: if body.is_some() { "POST" } else { "GET" },
                url: &url,
                bearer: self.token.as_str(),
                body,
            },
            &[
                ("User-Agent", "T2E"),
                ("Accept", "application/vnd.github+json"),
                ("X-GitHub-Api-Version", "2026-03-10"),
            ],
            3_000_000,
        )
        .map_err(|failure| match failure {
            super::http::Failure::Send => language.text("Check the run list before taking further action because the request was not confirmed and resending it could duplicate it.", "GitHub 응답을 확인하지 못했어요. 전송 후에는 다시 보내지 말고 실행 목록을 확인해 주세요."),
            super::http::Failure::Read => language.text("The response could not be read.", "GitHub 응답 읽기 실패"),
            super::http::Failure::TooLarge => language.text("The response is too large.", "GitHub 응답 크기 초과"),
        })?;
        let status = reply.status;
        if !(200..300).contains(&status) {
            return Err(match status {
                401 => language
                    .text(
                        "Sign in again to reconnect your account.",
                        "GitHub 로그인을 다시 연결해 주세요.",
                    )
                    .into(),
                403 => language
                    .text(
                        "Check permissions, reviewers, organization policies and request limits.",
                        "GitHub 권한·승인자·조직 정책 또는 요청 한도를 확인해 주세요.",
                    )
                    .into(),
                404 => language
                    .text(
                        "The repository or workflow could not be found or you lack access.",
                        "저장소·워크플로를 찾지 못했거나 접근 권한이 없어요.",
                    )
                    .into(),
                409 | 422 => language
                    .text(
                        "Check the run status because the conditions or inputs have changed.",
                        "실행 조건이나 입력값이 변경됐어요. GitHub에서 상태를 확인해 주세요.",
                    )
                    .into(),
                _ => language.text(
                    format!("The request failed with HTTP {status}."),
                    format!("GitHub 요청 실패 (HTTP {status})"),
                ),
            });
        }
        if status == 204 {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&reply.body).map_err(|_| {
            language
                .text("The response format is invalid.", "GitHub 응답 형식 오류")
                .into()
        })
    }
}
impl Api for GitHub {
    fn get(&self, p: &str) -> Result<Value, String> {
        self.request(p, None)
    }
    fn post(&self, p: &str, b: &Value) -> Result<Value, String> {
        self.request(p, Some(b))
    }
}
fn repo_info(language: Language, api: &impl Api, repo: &str) -> Result<Value, String> {
    let v = api.get(&format!("/repos/{repo}"))?;
    if !text(&v, "/full_name").eq_ignore_ascii_case(repo)
        || v["archived"] == true
        || v["disabled"] == true
    {
        return Err(language
            .text(
                "Check that the repository is active.",
                "활성 저장소를 확인해 주세요.",
            )
            .into());
    }
    Ok(v)
}
fn account_info(a: &Account) -> Value {
    json!({"id":a.id,"label":a.label,"identity":a.identity})
}
fn run_row(r: &Value, repo: &str) -> Value {
    json!({"id":r["id"],"name":text(r,"/name"),"title":text(r,"/display_title"),"status":text(r,"/status"),"conclusion":text(r,"/conclusion"),"branch":text(r,"/head_branch"),"sha":text(r,"/head_sha"),"attempt":r["run_attempt"],"event":text(r,"/event"),"updatedAt":text(r,"/updated_at"),"url":format!("https://github.com/{repo}/actions/runs/{}",r["id"])})
}
pub fn inventory(a: &Account) -> Result<Value, String> {
    let language = a.language;
    validate(
        a,
        &if a.scope.contains('/') {
            a.scope.clone()
        } else {
            format!(
                "{}/placeholder",
                if a.scope.is_empty() {
                    a.identity.split('@').next().unwrap_or("")
                } else {
                    a.scope.split('/').next().unwrap_or("")
                }
            )
        },
    )?;
    let api = GitHub::new(a)?;
    let rows = if a.scope.contains('/') {
        vec![repo_info(a.language, &api, &a.scope)?]
    } else {
        api.get("/user/repos?per_page=100&sort=pushed")?
            .as_array()
            .ok_or(language.text("The repository response is invalid.", "저장소 응답 오류"))?
            .clone()
    };
    let limited = rows.len() >= 100;
    let rows:Vec<_>=rows.iter().filter(|r|validate(a,&text(r,"/full_name")).is_ok()).map(|r|json!({"id":text(r,"/full_name"),"name":text(r,"/full_name"),"kind":"repository","state":if r["archived"]==true{"ARCHIVED"}else{"AVAILABLE"},"health":"unknown","region":"","updatedAt":r["pushed_at"],"url":format!("https://github.com/{}/actions",text(r,"/full_name")),"detail":language.text("Workflows, run history and deployment approvals", "워크플로·실행 기록·배포 승인")})).collect();
    Ok(
        json!({"rows":rows,"groups":[],"limited":limited,"note":language.text("Up to 100 recently updated repositories. You can also enter a repository address directly. Some workflows do not deploy anything.", "최근 갱신 저장소 최대 100개. 저장소 주소를 직접 입력해도 조회할 수 있어요. 모든 워크플로가 배포용인 것은 아니에요.")}),
    )
}
pub fn list(vault: &Vault, org: &str, id: &str, repo: &str) -> Result<Value, String> {
    let a = vault.account(org, id)?;
    validate(&a, repo)?;
    list_api(&GitHub::new(&a)?, &a, org, repo)
}
fn list_api(api: &impl Api, a: &Account, org: &str, repo: &str) -> Result<Value, String> {
    let language = a.language;
    let info = repo_info(a.language, api, repo)?;
    let workflows = api.get(&format!("/repos/{repo}/actions/workflows?per_page=100"))?;
    let runs = api.get(&format!("/repos/{repo}/actions/runs?per_page=20"))?;
    let waiting = api.get(&format!(
        "/repos/{repo}/actions/runs?status=waiting&per_page=20"
    ))?;
    workflows["workflows"].as_array().ok_or(language.text(
        "The workflow list response is invalid.",
        "워크플로 목록 응답 오류",
    ))?;
    runs["workflow_runs"]
        .as_array()
        .ok_or(language.text("The run list response is invalid.", "실행 목록 응답 오류"))?;
    waiting["workflow_runs"].as_array().ok_or(language.text(
        "The list of pending approvals is invalid.",
        "승인 대기 목록 응답 오류",
    ))?;
    let mut approvals = Vec::new();
    let mut errors = Vec::new();
    for r in waiting["workflow_runs"]
        .as_array()
        .into_iter()
        .flatten()
        .take(20)
    {
        let Some(id) = r["id"].as_u64() else { continue };
        match api.get(&format!(
            "/repos/{repo}/actions/runs/{id}/pending_deployments"
        )) {
            Ok(v) => {
                if !v.is_array() {
                    errors.push(language.text(
                        format!("The approval environment response for run {id} is invalid."),
                        format!("실행 {id}: 승인 환경 응답 오류"),
                    ));
                    continue;
                }
                let envs:Vec<_>=v.as_array().into_iter().flatten().map(|e|json!({"id":e["environment"]["id"],"name":text(e,"/environment/name"),"canApprove":e["current_user_can_approve"],"waitMinutes":e["wait_timer"]})).collect();
                if !envs.is_empty() {
                    approvals.push(json!({"run":run_row(r,repo),"environments":envs}))
                }
            }
            Err(e) => {
                errors.push(language.text(format!("Run {id}: {e}"), format!("실행 {id}: {e}")))
            }
        }
    }
    Ok(
        json!({"kind":"github-actions","org":org,"account":account_info(a),"repo":repo,"defaultBranch":info["default_branch"],"canDispatch":info["permissions"]["push"]==true,"workflows":workflows["workflows"].as_array().into_iter().flatten().map(|w|json!({"id":w["id"],"name":text(w,"/name"),"path":text(w,"/path"),"state":text(w,"/state")})).collect::<Vec<_>>(),"runs":runs["workflow_runs"].as_array().into_iter().flatten().map(|r|run_row(r,repo)).collect::<Vec<_>>(),"approvals":approvals,"errors":errors,"limited":workflows["total_count"].as_u64().unwrap_or(0)>100||runs["total_count"].as_u64().unwrap_or(0)>20||waiting["total_count"].as_u64().unwrap_or(0)>20,"checkedAt":chrono::Utc::now().to_rfc3339()}),
    )
}
fn yaml_inputs(language: Language, bytes: &[u8]) -> Result<Value, String> {
    let y: serde_yaml_ng::Value = serde_yaml_ng::from_slice(bytes).map_err(|_| {
        language.text(
            "Run the workflow on the website because its configuration could not be parsed.",
            "워크플로 설정을 해석할 수 없어요. GitHub에서 실행해 주세요.",
        )
    })?;
    let on = &y["on"];
    let found = on.as_str() == Some("workflow_dispatch")
        || on
            .as_sequence()
            .is_some_and(|a| a.iter().any(|s| s.as_str() == Some("workflow_dispatch")))
        || on.as_mapping().is_some_and(|m| {
            m.contains_key(serde_yaml_ng::Value::String("workflow_dispatch".into()))
        });
    if !found {
        return Err(language
            .text(
                "This workflow does not support manual runs.",
                "이 워크플로에는 수동 실행(workflow_dispatch)이 없어요.",
            )
            .into());
    }
    let mut inputs = Vec::new();
    if let Some(m) = on["workflow_dispatch"]["inputs"].as_mapping() {
        if m.len() > 25 {
            return Err(language
                .text("There are too many inputs.", "입력 항목이 너무 많아요.")
                .into());
        }
        for (k, v) in m {
            let name = k
                .as_str()
                .ok_or(language.text("The input name is invalid.", "입력 이름 오류"))?;
            let kind = v["type"].as_str().unwrap_or("string");
            if !["string", "boolean", "number", "choice", "environment"].contains(&kind) {
                return Err(language
                    .text(
                        "This input type is not supported.",
                        "지원하지 않는 입력 종류예요.",
                    )
                    .into());
            }
            inputs.push(json!({"name":name,"type":kind,"description":v["description"].as_str().unwrap_or(""),"required":v["required"].as_bool().unwrap_or(false),"default":serde_json::to_value(&v["default"]).unwrap_or(Value::Null),"options":serde_json::to_value(&v["options"]).unwrap_or(Value::Null)}));
        }
    }
    Ok(json!(inputs))
}
fn workflow_content(
    language: Language,
    api: &impl Api,
    repo: &str,
    path: &str,
    reference: &str,
) -> Result<(Value, String), String> {
    if !path.starts_with(".github/workflows/") || path.contains("..") || path.len() > 300 {
        return Err(language
            .text("The workflow path is invalid.", "워크플로 경로 오류")
            .into());
    }
    let v = api.get(&format!(
        "/repos/{repo}/contents/{}?ref={}",
        path.split('/').map(enc).collect::<Vec<_>>().join("/"),
        enc(reference)
    ))?;
    if v["encoding"] != "base64" {
        return Err(language
            .text(
                "The workflow contents could not be read.",
                "워크플로 내용을 읽지 못했어요.",
            )
            .into());
    }
    let raw = v["content"]
        .as_str()
        .ok_or(language.text("The workflow has no content.", "워크플로 내용 없음"))?;
    if raw.len() > 180_000 {
        return Err(language
            .text(
                "The workflow configuration is too large.",
                "워크플로 설정이 너무 커요.",
            )
            .into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw.replace('\n', ""))
        .map_err(|_| language.text("The workflow could not be read.", "워크플로 읽기 오류"))?;
    Ok((yaml_inputs(language, &bytes)?, crate::sha256_hex(&bytes)))
}
fn schema_api(
    language: Language,
    api: &impl Api,
    repo: &str,
    wid: u64,
    reference: &str,
) -> Result<Value, String> {
    number(language, wid)?;
    ref_checked(language, reference)?;
    let info = repo_info(language, api, repo)?;
    let w = api.get(&format!("/repos/{repo}/actions/workflows/{wid}"))?;
    if w["id"].as_u64() != Some(wid) || w["state"] != "active" {
        return Err(language
            .text("This workflow is inactive.", "활성 워크플로가 아니에요.")
            .into());
    }
    let path = text(&w, "/path");
    let (default_inputs, default_hash) =
        workflow_content(language, api, repo, &path, &text(&info, "/default_branch"))?;
    let named = api
        .get(&format!("/repos/{repo}/git/ref/heads/{}", enc(reference)))
        .or_else(|_| api.get(&format!("/repos/{repo}/git/ref/tags/{}", enc(reference))))?;
    if named["ref"] != format!("refs/heads/{reference}")
        && named["ref"] != format!("refs/tags/{reference}")
    {
        return Err(language
            .text(
                "The branch or tag could not be found.",
                "브랜치 또는 태그를 찾지 못했어요.",
            )
            .into());
    }
    let commit = api.get(&format!("/repos/{repo}/commits/{}", enc(reference)))?;
    let sha = text(&commit, "/sha");
    if sha.len() != 40 || !sha.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(language
            .text(
                "The commit to run could not be verified.",
                "실행할 커밋을 확인하지 못했어요.",
            )
            .into());
    }
    let (inputs, content_hash) = workflow_content(language, api, repo, &path, &sha)?;
    if default_inputs != inputs {
        return Err(
            language.text("Check the workflow because the input definitions on the default and selected branches differ.", "기본 브랜치와 선택한 브랜치의 입력 정의가 달라요. GitHub에서 확인해 주세요.").into(),
        );
    }
    Ok(
        json!({"workflowId":wid,"name":text(&w,"/name"),"path":path,"ref":reference,"sha":sha,"inputs":inputs,"contentHash":content_hash,"defaultHash":default_hash,"canDispatch":info["permissions"]["push"]==true,"url":format!("https://github.com/{repo}/blob/{sha}/{path}")}),
    )
}
pub fn schema(
    vault: &Vault,
    org: &str,
    id: &str,
    repo: &str,
    wid: u64,
    reference: &str,
) -> Result<Value, String> {
    let a = vault.account(org, id)?;
    validate(&a, repo)?;
    schema_api(a.language, &GitHub::new(&a)?, repo, wid, reference)
}
fn validated_inputs(language: Language, schema: &Value, input: &Value) -> Result<Value, String> {
    let supplied = input.as_object().ok_or(language.text(
        "Provide each input separately.",
        "입력값은 항목별로 지정해 주세요.",
    ))?;
    if supplied.len() > 25 || input.to_string().len() > 20000 {
        return Err(language
            .text("The input is too large.", "입력값 크기 초과")
            .into());
    }
    let fields = schema["inputs"]
        .as_array()
        .ok_or(language.text("The input definition is invalid.", "입력 정의 오류"))?;
    if supplied
        .keys()
        .any(|k| !fields.iter().any(|f| f["name"].as_str() == Some(k)))
    {
        return Err(language
            .text(
                "A run input is missing from the workflow definition.",
                "정의되지 않은 실행 입력이 있어요.",
            )
            .into());
    }
    let mut values = serde_json::Map::new();
    for f in fields {
        let k = f["name"]
            .as_str()
            .ok_or(language.text("The input name is invalid.", "입력 이름 오류"))?;
        let v = supplied
            .get(k)
            .cloned()
            .unwrap_or_else(|| f["default"].clone());
        if v.is_null() || v == "" {
            if f["required"] == true {
                return Err(language.text(
                    format!("Enter a value for {k}."),
                    format!("{k} 값을 입력해 주세요."),
                ));
            }
            continue;
        }
        let valid = match f["type"].as_str().unwrap_or("string") {
            "boolean" => v.is_boolean(),
            "number" => v.is_number(),
            "choice" => v.is_string() && f["options"].as_array().is_some_and(|o| o.contains(&v)),
            _ => v.is_string(),
        };
        if !valid {
            return Err(language.text(
                format!("Check the input format for {k}."),
                format!("{k} 입력 형식을 확인해 주세요."),
            ));
        }
        values.insert(k.into(), v);
    }
    Ok(Value::Object(values))
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Action {
    pub repo: String,
    pub action: String,
    #[serde(default)]
    pub workflow_id: u64,
    #[serde(default)]
    pub reference: String,
    #[serde(default = "empty_inputs")]
    pub inputs: Value,
    #[serde(default)]
    pub run_id: u64,
    #[serde(default)]
    pub environment_id: u64,
}
fn empty_inputs() -> Value {
    json!({})
}
fn preview(api: &impl Api, a: &Account, req: &Action) -> Result<Value, String> {
    let language = a.language;
    validate(a, &req.repo)?;
    if req.action == "dispatch" {
        let schema = schema_api(a.language, api, &req.repo, req.workflow_id, &req.reference)?;
        if schema["canDispatch"] != true {
            return Err(language
                .text(
                    "This account cannot run workflows in this repository.",
                    "이 계정에는 저장소 실행 권한이 없어요.",
                )
                .into());
        }
        let values = validated_inputs(a.language, &schema, &req.inputs)?;
        return Ok(json!({"schema":schema,"inputs":values}));
    }
    if !["approved", "rejected"].contains(&req.action.as_str()) {
        return Err(language
            .text("This action is not supported.", "지원하지 않는 작업이에요.")
            .into());
    }
    number(a.language, req.run_id)?;
    number(a.language, req.environment_id)?;
    let run = api.get(&format!("/repos/{}/actions/runs/{}", req.repo, req.run_id))?;
    if run["id"].as_u64() != Some(req.run_id) || run["status"] != "waiting" {
        return Err(language
            .text(
                "This run is no longer waiting for approval.",
                "이 실행은 더 이상 승인 대기가 아니에요.",
            )
            .into());
    }
    let pending = api.get(&format!(
        "/repos/{}/actions/runs/{}/pending_deployments",
        req.repo, req.run_id
    ))?;
    let env = pending
        .as_array()
        .into_iter()
        .flatten()
        .find(|e| e["environment"]["id"].as_u64() == Some(req.environment_id))
        .ok_or(language.text(
            "This environment is no longer waiting for approval.",
            "해당 환경의 승인 대기가 종료됐어요.",
        ))?;
    if env["current_user_can_approve"] != true {
        return Err(language.text("Check the reviewer, wait time and self-approval rules because this account cannot approve the deployment.", "현재 계정은 이 배포를 승인할 수 없어요. 승인자·대기 시간·자기 승인 제한을 확인해 주세요.").into());
    }
    Ok(
        json!({"run":{"id":run["id"],"name":text(&run,"/name"),"sha":text(&run,"/head_sha"),"branch":text(&run,"/head_branch"),"attempt":run["run_attempt"],"url":format!("https://github.com/{}/actions/runs/{}",req.repo,req.run_id)},"environment":{"id":req.environment_id,"name":text(env,"/environment/name")}}),
    )
}
fn attempt_key(req: &Action, p: &Value) -> String {
    let identity = if req.action == "dispatch" {
        json!([
            req.repo,
            req.workflow_id,
            req.reference,
            p["schema"]["sha"],
            p["schema"]["contentHash"],
            p["inputs"]
        ])
    } else {
        json!([
            req.repo,
            req.run_id,
            p["run"]["attempt"],
            req.environment_id
        ])
    };
    format!("github-action-attempt-{}", hash(&identity))
}
struct Ticket {
    request: Action,
    preview: Value,
}
#[derive(Default)]
struct Decisions {
    tickets: Tickets<Ticket>,
}
static DECISIONS: OnceLock<Decisions> = OnceLock::new();
impl Decisions {
    fn prepare(
        &self,
        data: &LocalData,
        api: &impl Api,
        a: &Account,
        org: &str,
        req: Action,
    ) -> Result<Value, String> {
        let language = a.language;
        let p = preview(api, a, &req)?;
        if !data.read(&attempt_key(&req, &p))?.is_null() {
            return Err(language.text("Check the run history because this action was already sent or its result is being checked.", "이미 같은 작업을 전송했거나 결과를 확인 중이에요. GitHub 실행 기록을 확인해 주세요.").into());
        }
        let held = Ticket {
            request: req.clone(),
            preview: p.clone(),
        };
        let (ticket, expires) = self.tickets.hold(a, org, held)?;
        Ok(
            json!({"ticket":ticket,"expiresAt":expires,"account":account_info(a),"org":org,"repo":req.repo,"action":req.action,"preview":p}),
        )
    }
    fn commit(
        &self,
        data: &LocalData,
        api: &impl Api,
        a: &Account,
        org: &str,
        ticket: &str,
    ) -> Result<Value, String> {
        let language = a.language;
        let (t, _lock) = self.tickets.take(a, org, ticket)?;
        let p = preview(api, a, &t.request)?;
        if p != t.preview {
            return Err(language.text("Review the branch, commit, inputs and approval target again because one of them changed.", "브랜치·커밋·입력 정의·승인 대상이 변경됐어요. 다시 검토해 주세요.").into());
        }
        let key = attempt_key(&t.request, &p);
        if !data.read(&key)?.is_null() {
            return Err(language
                .text(
                    "This request has already been processed and will not be sent again.",
                    "이미 처리한 요청이에요. 다시 전송하지 않습니다.",
                )
                .into());
        }
        let mut audit = json!({"action":t.request.action,"org":org,"accountId":a.id,"repo":t.request.repo,"state":"unconfirmed","at":chrono::Utc::now().to_rfc3339()});
        data.write(&key, audit.clone())?;
        let r = &t.request;
        let (path, body) = if r.action == "dispatch" {
            (
                format!(
                    "/repos/{}/actions/workflows/{}/dispatches",
                    r.repo, r.workflow_id
                ),
                json!({"ref":r.reference,"inputs":p["inputs"]}),
            )
        } else {
            (
                format!(
                    "/repos/{}/actions/runs/{}/pending_deployments",
                    r.repo, r.run_id
                ),
                json!({"environment_ids":[r.environment_id],"state":r.action,"comment":"Reviewed and explicitly confirmed in T2E"}),
            )
        };
        let response = api.post(&path, &body);
        let accepted = response.is_ok();
        let run_id = response
            .as_ref()
            .ok()
            .and_then(|v| v["workflow_run_id"].as_u64());
        let mut observed = Value::Null;
        if let Some(id) = run_id {
            if let Ok(run) = api.get(&format!("/repos/{}/actions/runs/{id}", r.repo)) {
                observed = run_row(&run, &r.repo)
            }
        }
        audit["state"] = json!(if accepted { "accepted" } else { "unconfirmed" });
        audit["runId"] = json!(run_id);
        let saved = data.write(&key, audit).is_ok();
        Ok(
            json!({"accepted":accepted,"action":r.action,"run":observed,"auditSaved":saved,"url":if let Some(id)=run_id{format!("https://github.com/{}/actions/runs/{id}",r.repo)}else{format!("https://github.com/{}/actions",r.repo)},"message":if accepted{if r.action=="dispatch"{language.text("GitHub accepted the request, so check the run history to see whether the run and deployment finished.", "GitHub이 실행 요청을 접수했어요. 실행·배포 완료 여부는 실행 기록에서 확인해 주세요.")}else{language.text("GitHub accepted the deployment review, which does not mean the deployment is complete.", "GitHub이 배포 검토 결과를 접수했어요. 배포 완료를 뜻하지는 않아요.")}}else{language.text("Check GitHub for the unconfirmed result because the request will not be resent to avoid a duplicate deployment.", "전송 결과를 확정할 수 없어요. 중복 배포를 막기 위해 재전송하지 않습니다. GitHub에서 확인해 주세요.")},"error":response.err()}),
        )
    }
}
pub fn prepare(
    data: &LocalData,
    vault: &Vault,
    org: &str,
    id: &str,
    req: Action,
) -> Result<Value, String> {
    let a = vault.account(org, id)?;
    validate(&a, &req.repo)?;
    DECISIONS
        .get_or_init(Default::default)
        .prepare(data, &GitHub::new(&a)?, &a, org, req)
}
pub fn commit(
    data: &LocalData,
    vault: &Vault,
    org: &str,
    id: &str,
    ticket: &str,
) -> Result<Value, String> {
    let a = vault.account(org, id)?;
    let language = a.language;
    if a.service != SERVICE || a.kind != "cli" {
        return Err(language
            .text(
                "Choose a CLI account for this repository.",
                "GitHub CLI 계정을 선택해 주세요.",
            )
            .into());
    }
    DECISIONS
        .get_or_init(Default::default)
        .commit(data, &GitHub::new(&a)?, &a, org, ticket)
}

#[cfg(test)]
#[path = "github_actions_tests.rs"]
mod tests;
