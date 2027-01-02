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
use std::collections::HashMap;
use std::{sync::OnceLock, time::Duration};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Declaration {
    workflow_provider: WorkflowProvider,
    deployment_channels: HashMap<String, Channel>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorkflowProvider {
    pub(super) id: String,
    kind: String,
    attempt_prefix: String,
    host: String,
    required_kind: String,
    identity_suffix: String,
    api_origin: String,
    console_origin: String,
    cli_binary: String,
    cli_token_args: Vec<String>,
    verify_path: String,
    review_comment: String,
    headers: Vec<(String, String)>,
    workflow_dir: String,
    messages: HashMap<String, Localized>,
}

#[derive(Deserialize)]
pub(crate) struct Localized {
    en: String,
    ko: String,
}
impl Localized {
    pub(crate) fn get(&self, language: Language) -> &str {
        language.text(self.en.as_str(), self.ko.as_str())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Channel {
    pub(crate) title: String,
    pub(crate) action_label: Option<Localized>,
    pub(crate) top_level_request: bool,
    pub(crate) action_suffix: String,
    pub(crate) required_params: HashMap<String, String>,
}

fn declaration() -> &'static Declaration {
    static DATA: OnceLock<Declaration> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!(
            "../../../declarations/workflow-providers.json"
        ))
        .expect("embedded workflow declaration")
    })
}
pub(super) fn provider() -> &'static WorkflowProvider {
    &declaration().workflow_provider
}
pub(crate) fn required_param(action: &str, key: &str) -> &'static str {
    channel(action)
        .and_then(|c| c.required_params.get(key))
        .map(String::as_str)
        .unwrap_or("Invalid deployment parameter.")
}

pub(crate) fn channel(key: &str) -> Option<&'static Channel> {
    declaration().deployment_channels.get(key)
}
pub(super) fn message(language: Language, key: &str) -> &'static str {
    provider().messages[key].get(language)
}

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
    if a.archived
        || a.service != provider().id
        || a.kind != provider().required_kind
        || !a.identity.ends_with(provider().identity_suffix.as_str())
    {
        return Err(message(language, "registeredAccount").replace("{host}", &provider().host));
    }
    let p: Vec<_> = repo.split('/').collect();
    if p.len() != 2 || !p.iter().all(|s| component(s)) {
        return Err(message(language, "repoFormat").into());
    }
    if !a.scope.is_empty()
        && !a.scope.eq_ignore_ascii_case(p[0])
        && !a.scope.eq_ignore_ascii_case(repo)
    {
        return Err(message(language, "outsideScope").into());
    }
    Ok(())
}
fn number(language: Language, id: u64) -> Result<(), String> {
    if id == 0 || id > 9_007_199_254_740_991 {
        Err(message(language, "invalidId").into())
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
        Err(message(language, "invalidRef").into())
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
struct WorkflowClient {
    language: Language,
    client: reqwest::blocking::Client,
    token: zeroize::Zeroizing<String>,
}
impl WorkflowClient {
    fn new(a: &Account) -> Result<Self, String> {
        let language = a.language;
        let login = a
            .identity
            .strip_suffix(provider().identity_suffix.as_str())
            .filter(|s| component(s))
            .ok_or(message(language, "invalidAccount"))?;
        let args: Vec<_> = provider()
            .cli_token_args
            .iter()
            .map(|arg| {
                if arg == "{login}" {
                    login
                } else {
                    arg.as_str()
                }
            })
            .collect();
        let token = zeroize::Zeroizing::new(
            connectors::run(&provider().cli_binary, &args, None)?
                .trim()
                .to_owned(),
        );
        let api = Self {
            language: a.language,
            client: reqwest::blocking::Client::builder()
                .timeout(Duration::from_secs(20))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| message(language, "connection"))?,
            token,
        };
        if !text(&api.get(&provider().verify_path)?, "/login").eq_ignore_ascii_case(login) {
            return Err(message(language, "loginMismatch").into());
        }
        Ok(api)
    }
    fn request(&self, path: &str, body: Option<&Value>) -> Result<Value, String> {
        let language = self.language;
        if !path.starts_with('/') || path.starts_with("//") {
            return Err(message(language, "invalidPath").into());
        }
        let url = format!("{}{path}", provider().api_origin);
        let reply = super::http::send(
            &self.client,
            &super::http::Request {
                method: if body.is_some() { "POST" } else { "GET" },
                url: &url,
                bearer: self.token.as_str(),
                body,
            },
            &provider()
                .headers
                .iter()
                .map(|(name, value)| (name.as_str(), value.as_str()))
                .collect::<Vec<_>>(),
            3_000_000,
        )
        .map_err(|failure| match failure {
            super::http::Failure::Send => message(language, "send"),
            super::http::Failure::Read => message(language, "read"),
            super::http::Failure::TooLarge => message(language, "tooLarge"),
        })?;
        let status = reply.status;
        if !(200..300).contains(&status) {
            return Err(match status {
                401 => message(language, "signIn").into(),
                403 => message(language, "permissions").into(),
                404 => message(language, "missing").into(),
                409 | 422 => message(language, "conflict").into(),
                _ => message(language, "http").replace("{status}", &status.to_string()),
            });
        }
        if status == 204 {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&reply.body).map_err(|_| message(language, "response").into())
    }
}
impl Api for WorkflowClient {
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
        return Err(message(language, "inactiveRepository").into());
    }
    Ok(v)
}
fn account_info(a: &Account) -> Value {
    json!({"id":a.id,"label":a.label,"identity":a.identity})
}
fn run_row(r: &Value, repo: &str) -> Value {
    json!({"id":r["id"],"name":text(r,"/name"),"title":text(r,"/display_title"),"status":text(r,"/status"),"conclusion":text(r,"/conclusion"),"branch":text(r,"/head_branch"),"sha":text(r,"/head_sha"),"attempt":r["run_attempt"],"event":text(r,"/event"),"updatedAt":text(r,"/updated_at"),"url":format!("{}/{repo}/actions/runs/{}",provider().console_origin,r["id"])})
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
    let api = WorkflowClient::new(a)?;
    let rows = if a.scope.contains('/') {
        vec![repo_info(a.language, &api, &a.scope)?]
    } else {
        api.get("/user/repos?per_page=100&sort=pushed")?
            .as_array()
            .ok_or(message(language, "repositoryResponse"))?
            .clone()
    };
    let limited = rows.len() >= 100;
    let rows:Vec<_>=rows.iter().filter(|r|validate(a,&text(r,"/full_name")).is_ok()).map(|r|json!({"id":text(r,"/full_name"),"name":text(r,"/full_name"),"kind":"repository","state":if r["archived"]==true{"ARCHIVED"}else{"AVAILABLE"},"health":"unknown","region":"","updatedAt":r["pushed_at"],"url":format!("{}/{}/actions",provider().console_origin,text(r,"/full_name")),"detail":message(language,"detail")})).collect();
    Ok(json!({"rows":rows,"groups":[],"limited":limited,"note":message(language,"inventoryNote")}))
}
pub fn list(vault: &Vault, org: &str, id: &str, repo: &str) -> Result<Value, String> {
    let a = vault.account(org, id)?;
    validate(&a, repo)?;
    list_api(&WorkflowClient::new(&a)?, &a, org, repo)
}
fn list_api(api: &impl Api, a: &Account, org: &str, repo: &str) -> Result<Value, String> {
    let language = a.language;
    let info = repo_info(a.language, api, repo)?;
    let workflows = api.get(&format!("/repos/{repo}/actions/workflows?per_page=100"))?;
    let runs = api.get(&format!("/repos/{repo}/actions/runs?per_page=20"))?;
    let waiting = api.get(&format!(
        "/repos/{repo}/actions/runs?status=waiting&per_page=20"
    ))?;
    workflows["workflows"]
        .as_array()
        .ok_or(message(language, "workflowList"))?;
    runs["workflow_runs"]
        .as_array()
        .ok_or(message(language, "runList"))?;
    waiting["workflow_runs"]
        .as_array()
        .ok_or(message(language, "approvals"))?;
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
                    errors.push(message(language, "environments").replace("{id}", &id.to_string()));
                    continue;
                }
                let envs:Vec<_>=v.as_array().into_iter().flatten().map(|e|json!({"id":e["environment"]["id"],"name":text(e,"/environment/name"),"canApprove":e["current_user_can_approve"],"waitMinutes":e["wait_timer"]})).collect();
                if !envs.is_empty() {
                    approvals.push(json!({"run":run_row(r,repo),"environments":envs}))
                }
            }
            Err(e) => errors.push(
                message(language, "runError")
                    .replace("{id}", &id.to_string())
                    .replace("{e}", &e),
            ),
        }
    }
    Ok(
        json!({"kind":provider().kind,"org":org,"account":account_info(a),"repo":repo,"defaultBranch":info["default_branch"],"canDispatch":info["permissions"]["push"]==true,"workflows":workflows["workflows"].as_array().into_iter().flatten().map(|w|json!({"id":w["id"],"name":text(w,"/name"),"path":text(w,"/path"),"state":text(w,"/state")})).collect::<Vec<_>>(),"runs":runs["workflow_runs"].as_array().into_iter().flatten().map(|r|run_row(r,repo)).collect::<Vec<_>>(),"approvals":approvals,"errors":errors,"limited":workflows["total_count"].as_u64().unwrap_or(0)>100||runs["total_count"].as_u64().unwrap_or(0)>20||waiting["total_count"].as_u64().unwrap_or(0)>20,"checkedAt":crate::clock::moment().to_rfc3339()}),
    )
}
fn yaml_inputs(language: Language, bytes: &[u8]) -> Result<Value, String> {
    let y: serde_yaml_ng::Value =
        serde_yaml_ng::from_slice(bytes).map_err(|_| message(language, "parse"))?;
    let on = &y["on"];
    let found = on.as_str() == Some("workflow_dispatch")
        || on
            .as_sequence()
            .is_some_and(|a| a.iter().any(|s| s.as_str() == Some("workflow_dispatch")))
        || on.as_mapping().is_some_and(|m| {
            m.contains_key(serde_yaml_ng::Value::String("workflow_dispatch".into()))
        });
    if !found {
        return Err(message(language, "manual").into());
    }
    let mut inputs = Vec::new();
    if let Some(m) = on["workflow_dispatch"]["inputs"].as_mapping() {
        if m.len() > 25 {
            return Err(message(language, "tooManyInputs").into());
        }
        for (k, v) in m {
            let name = k.as_str().ok_or(message(language, "inputName"))?;
            let kind = v["type"].as_str().unwrap_or("string");
            if !["string", "boolean", "number", "choice", "environment"].contains(&kind) {
                return Err(message(language, "inputType").into());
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
    if !path.starts_with(provider().workflow_dir.as_str())
        || path.contains("..")
        || path.len() > 300
    {
        return Err(message(language, "workflowPath").into());
    }
    let v = api.get(&format!(
        "/repos/{repo}/contents/{}?ref={}",
        path.split('/').map(enc).collect::<Vec<_>>().join("/"),
        enc(reference)
    ))?;
    if v["encoding"] != "base64" {
        return Err(message(language, "content").into());
    }
    let raw = v["content"].as_str().ok_or(message(language, "empty"))?;
    if raw.len() > 180_000 {
        return Err(message(language, "configurationSize").into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw.replace('\n', ""))
        .map_err(|_| message(language, "workflowRead"))?;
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
        return Err(message(language, "inactiveWorkflow").into());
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
        return Err(message(language, "reference").into());
    }
    let commit = api.get(&format!("/repos/{repo}/commits/{}", enc(reference)))?;
    let sha = text(&commit, "/sha");
    if sha.len() != 40 || !sha.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(message(language, "commit").into());
    }
    let (inputs, content_hash) = workflow_content(language, api, repo, &path, &sha)?;
    if default_inputs != inputs {
        return Err(message(language, "differentInputs").into());
    }
    Ok(
        json!({"workflowId":wid,"name":text(&w,"/name"),"path":path,"ref":reference,"sha":sha,"inputs":inputs,"contentHash":content_hash,"defaultHash":default_hash,"canDispatch":info["permissions"]["push"]==true,"url":format!("{}/{repo}/blob/{sha}/{path}",provider().console_origin)}),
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
    schema_api(a.language, &WorkflowClient::new(&a)?, repo, wid, reference)
}
fn validated_inputs(language: Language, schema: &Value, input: &Value) -> Result<Value, String> {
    let supplied = input.as_object().ok_or(message(language, "inputObject"))?;
    if supplied.len() > 25 || input.to_string().len() > 20000 {
        return Err(message(language, "inputSize").into());
    }
    let fields = schema["inputs"]
        .as_array()
        .ok_or(message(language, "definition"))?;
    if supplied
        .keys()
        .any(|k| !fields.iter().any(|f| f["name"].as_str() == Some(k)))
    {
        return Err(message(language, "unknownInput").into());
    }
    let mut values = serde_json::Map::new();
    for f in fields {
        let k = f["name"].as_str().ok_or(message(language, "inputName"))?;
        let v = supplied
            .get(k)
            .cloned()
            .unwrap_or_else(|| f["default"].clone());
        if v.is_null() || v == "" {
            if f["required"] == true {
                return Err(message(language, "requiredInput").replace("{k}", k));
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
            return Err(message(language, "inputFormat").replace("{k}", k));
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
            return Err(message(language, "dispatchPermission").into());
        }
        let values = validated_inputs(a.language, &schema, &req.inputs)?;
        return Ok(json!({"schema":schema,"inputs":values}));
    }
    if !["approved", "rejected"].contains(&req.action.as_str()) {
        return Err(message(language, "unsupported").into());
    }
    number(a.language, req.run_id)?;
    number(a.language, req.environment_id)?;
    let run = api.get(&format!("/repos/{}/actions/runs/{}", req.repo, req.run_id))?;
    if run["id"].as_u64() != Some(req.run_id) || run["status"] != "waiting" {
        return Err(message(language, "runChanged").into());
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
        .ok_or(message(language, "environmentChanged"))?;
    if env["current_user_can_approve"] != true {
        return Err(message(language, "reviewer").into());
    }
    Ok(
        json!({"run":{"id":run["id"],"name":text(&run,"/name"),"sha":text(&run,"/head_sha"),"branch":text(&run,"/head_branch"),"attempt":run["run_attempt"],"url":format!("{}/{}/actions/runs/{}",provider().console_origin,req.repo,req.run_id)},"environment":{"id":req.environment_id,"name":text(env,"/environment/name")}}),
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
    format!("{}{}", provider().attempt_prefix, hash(&identity))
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
            return Err(message(language, "duplicate").into());
        }
        let held = Ticket {
            request: req.clone(),
            preview: p.clone(),
        };
        let (ticket, expires) =
            self.tickets
                .hold(a, org, held, crate::clock::moment().timestamp_millis())?;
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
        let (t, _lock) =
            self.tickets
                .take(a, org, ticket, crate::clock::moment().timestamp_millis())?;
        let p = preview(api, a, &t.request)?;
        if p != t.preview {
            return Err(message(language, "changed").into());
        }
        let key = attempt_key(&t.request, &p);
        if !data.read(&key)?.is_null() {
            return Err(message(language, "processed").into());
        }
        let mut audit = json!({"action":t.request.action,"org":org,"accountId":a.id,"repo":t.request.repo,"state":"unconfirmed","at":crate::clock::moment().to_rfc3339()});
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
                json!({"environment_ids":[r.environment_id],"state":r.action,"comment":provider().review_comment}),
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
            json!({"accepted":accepted,"action":r.action,"run":observed,"auditSaved":saved,"url":if let Some(id)=run_id{format!("{}/{}/actions/runs/{id}",provider().console_origin,r.repo)}else{format!("{}/{}/actions",provider().console_origin,r.repo)},"message":if accepted{if r.action=="dispatch"{message(language,"dispatched")}else{message(language,"reviewed")}}else{message(language,"uncertain")},"error":response.err()}),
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
        .prepare(data, &WorkflowClient::new(&a)?, &a, org, req)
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
    if a.service != provider().id || a.kind != provider().required_kind {
        return Err(message(language, "cliAccount").into());
    }
    DECISIONS
        .get_or_init(Default::default)
        .commit(data, &WorkflowClient::new(&a)?, &a, org, ticket)
}

#[cfg(test)]
#[path = "github_actions_tests.rs"]
mod tests;
