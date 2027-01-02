use super::{
    connectors,
    local_data::LocalData,
    tickets::Tickets,
    vault::{Account, Vault},
};
use crate::language::Language;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::OnceLock, time::Duration};

#[derive(Deserialize)]
pub(super) struct Phrase {
    en: String,
    ko: String,
}
impl Phrase {
    pub(super) fn read(&self, language: Language) -> String {
        language.text(self.en.as_str(), self.ko.as_str()).to_owned()
    }
    pub(super) fn with_status(&self, language: Language, status: u16) -> String {
        self.read(language).replace("{status}", &status.to_string())
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Copy {
    choose_cli_account: Phrase,
    choose_account: Phrase,
    sign_in_again: Phrase,
    connection_failed: Phrase,
    invalid_path: Phrase,
    unconfirmed: Phrase,
    unreadable: Phrase,
    too_large: Phrase,
    invalid_response: Phrase,
    sign_in_expired: Phrase,
    forbidden: Phrase,
    rate_limited: Phrase,
    request_failed: Phrase,
    approval_failed: Phrase,
    not_approver: Phrase,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TokenCommand {
    binary: String,
    token_args: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Approvals {
    service: String,
    required_kind: String,
    cli: TokenCommand,
    api_origin: String,
    permission_origin: String,
    console_base_url: String,
    fields: String,
    permission: String,
    pending_state: String,
    decisions: Vec<String>,
    copy: Copy,
}
impl Approvals {
    fn accepts(&self, a: &Account) -> bool {
        a.service == self.service && a.kind == self.required_kind
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Declaration {
    build_approvals: Approvals,
}
fn approvals() -> &'static Approvals {
    static DECLARATION: OnceLock<Declaration> = OnceLock::new();
    &DECLARATION
        .get_or_init(|| {
            serde_json::from_str(include_str!("../../../declarations/release-pipelines.json"))
                .expect("Invalid release pipeline declaration.")
        })
        .build_approvals
}
fn string(v: &Value, key: &str) -> String {
    v.pointer(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(300)
        .collect()
}
fn segment(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}
fn validate(a: &Account, project: &str, region: &str) -> Result<(), String> {
    let language = a.language;
    if a.archived || !approvals().accepts(a) {
        return Err(approvals().copy.choose_cli_account.read(language));
    }
    if !segment(project, 63) || !segment(region, 40) || (!a.scope.is_empty() && a.scope != project)
    {
        return Err(language
            .text(
                "Check the project and region scope of the registered account.",
                "등록 계정의 프로젝트·리전 범위를 확인해 주세요.",
            )
            .into());
    }
    Ok(())
}
fn account(
    vault: &Vault,
    org: &str,
    id: &str,
    project: &str,
    region: &str,
) -> Result<Account, String> {
    let a = vault.account(org, id)?;
    validate(&a, project, region)?;
    Ok(a)
}
fn build_id(language: Language, id: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(id).map(|_| ()).map_err(|_| {
        language
            .text("The build ID is invalid.", "빌드 ID 형식 오류")
            .into()
    })
}
fn decision(language: Language, value: &str) -> Result<(), String> {
    if approvals().decisions.iter().any(|d| d == value) {
        Ok(())
    } else {
        Err(language
            .text("Choose Approve or Deny.", "승인 또는 거절을 선택해 주세요.")
            .into())
    }
}
fn key(project: &str, region: &str, id: &str) -> String {
    format!(
        "cloud-build-decision-{}",
        crate::sha256_hex(format!("{project}/{region}/{id}"))
    )
}
fn fingerprint(v: &Value) -> String {
    crate::sha256_hex(v.to_string())
}
fn normalized(v: &Value, project: &str, region: &str) -> Value {
    let id = string(v, "/id");
    let mut url = reqwest::Url::parse(&approvals().console_base_url).unwrap();
    url.path_segments_mut().unwrap().extend([region, &id]);
    url.query_pairs_mut().append_pair("project", project);
    json!({"id":id,"project":project,"region":region,"status":string(v,"/status"),"approvalState":string(v,"/approval/state"),"createdAt":string(v,"/createTime"),"trigger":string(v,"/buildTriggerId"),"repository":string(v,"/substitutions/REPO_NAME"),"branch":string(v,"/substitutions/BRANCH_NAME"),"tag":string(v,"/substitutions/TAG_NAME"),"commit":v.pointer("/sourceProvenance/resolvedRepoSource/commitSha").or_else(||v.pointer("/sourceProvenance/resolvedGitSource/revision")).or_else(||v.pointer("/substitutions/COMMIT_SHA")).and_then(Value::as_str).unwrap_or("").chars().take(100).collect::<String>(),"url":url.to_string(),"decision":string(v,"/approval/result/decision")})
}
fn pending(language: Language, v: &Value) -> Result<(), String> {
    let waiting = approvals().pending_state.as_str();
    if v.pointer("/approval/state").and_then(Value::as_str) != Some(waiting)
        || v["status"] != waiting
    {
        Err(language
            .text(
                "Refresh the list because this build is no longer waiting for approval.",
                "더 이상 승인 대기 중인 빌드가 아니에요. 목록을 새로고침해 주세요.",
            )
            .into())
    } else {
        Ok(())
    }
}

trait Api {
    fn build(&self, project: &str, region: &str, id: &str) -> Result<Value, String>;
    fn permitted(&self, project: &str) -> Result<bool, String>;
    fn submit(&self, project: &str, region: &str, id: &str, decision: &str) -> Result<(), String>;
}
fn refusal(language: Language, status: u16) -> String {
    let copy = &approvals().copy;
    match status {
        401 => copy.sign_in_expired.read(language),
        403 => copy.forbidden.read(language),
        404 => language
            .text(
                "The build, project or region could not be found.",
                "빌드 또는 프로젝트·리전을 찾지 못했어요.",
            )
            .into(),
        409 => language
            .text(
                "Check the status again because the build changed.",
                "빌드 상태가 변경됐어요. 상태를 다시 조회해 주세요.",
            )
            .into(),
        429 => copy.rate_limited.read(language),
        _ => copy.request_failed.with_status(language, status),
    }
}
struct BuildClient {
    language: Language,
    client: reqwest::blocking::Client,
    token: zeroize::Zeroizing<String>,
}
impl BuildClient {
    fn new(a: &Account) -> Result<Self, String> {
        let language = a.language;
        let declared = approvals();
        let args: Vec<_> = declared
            .cli
            .token_args
            .iter()
            .map(|arg| match arg.as_str() {
                "{identity}" => a.identity.as_str(),
                fixed => fixed,
            })
            .collect();
        let token = zeroize::Zeroizing::new(
            connectors::run(&declared.cli.binary, &args, None)?
                .trim()
                .to_owned(),
        );
        if token.is_empty() {
            return Err(declared.copy.sign_in_again.read(language));
        }
        Ok(Self {
            language: a.language,
            client: reqwest::blocking::Client::builder()
                .timeout(Duration::from_secs(20))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| declared.copy.connection_failed.read(language))?,
            token,
        })
    }
    fn request(
        &self,
        origin: &str,
        path: &str,
        params: &[(&str, &str)],
        body: Option<Value>,
    ) -> Result<Value, String> {
        let language = self.language;
        let copy = &approvals().copy;
        let mut url = reqwest::Url::parse(&format!("{origin}{path}"))
            .map_err(|_| copy.invalid_path.read(language))?;
        url.query_pairs_mut().extend_pairs(params.iter().copied());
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
            super::http::Failure::Read => copy.unreadable.read(language),
            super::http::Failure::TooLarge => copy.too_large.read(language),
        })?;
        let status = reply.status;
        if !(200..300).contains(&status) {
            return Err(refusal(language, status));
        }
        let bytes = reply.body;
        let mut value: Value =
            serde_json::from_slice(&bytes).map_err(|_| copy.invalid_response.read(language))?;
        fn strip(v: &mut Value) {
            if let Some(map) = v.get_mut("substitutions").and_then(Value::as_object_mut) {
                map.retain(|k, _| {
                    ["BRANCH_NAME", "TAG_NAME", "COMMIT_SHA", "REPO_NAME"].contains(&k.as_str())
                });
            }
        }
        strip(&mut value);
        if let Some(builds) = value.get_mut("builds").and_then(Value::as_array_mut) {
            for build in builds {
                strip(build)
            }
        }
        Ok(value)
    }
}
impl Api for BuildClient {
    fn build(&self, p: &str, r: &str, id: &str) -> Result<Value, String> {
        self.request(
            &approvals().api_origin,
            &format!("/v1/projects/{p}/locations/{r}/builds/{id}"),
            &[("fields", &approvals().fields)],
            None,
        )
    }
    fn permitted(&self, p: &str) -> Result<bool, String> {
        let permission = approvals().permission.as_str();
        let v = self.request(
            &approvals().permission_origin,
            &format!("/v1/projects/{p}:testIamPermissions"),
            &[],
            Some(json!({"permissions":[permission]})),
        )?;
        Ok(v["permissions"]
            .as_array()
            .is_some_and(|a| a.iter().any(|p| p == permission)))
    }
    fn submit(&self, p: &str, r: &str, id: &str, d: &str) -> Result<(), String> {
        let language = self.language;
        self.request(
            &approvals().api_origin,
            &format!("/v1/projects/{p}/locations/{r}/builds/{id}:approve"),
            &[("fields", "name,done,error.code")],
            Some(json!({"approvalResult":{"decision":d}})),
        )
        .and_then(|v| {
            if v.get("error").is_some() {
                Err(approvals().copy.approval_failed.read(language))
            } else {
                Ok(())
            }
        })
    }
}
pub fn regions(vault: &Vault, org: &str, id: &str, project: &str) -> Result<Value, String> {
    let a = account(vault, org, id, project, "global")?;
    let language = a.language;
    let api = BuildClient::new(&a)?;
    let mut rows = std::collections::BTreeMap::new();
    rows.insert(
        "global".to_owned(),
        language.text("Global · global", "공용 · global").to_owned(),
    );
    let mut token = String::new();
    for _ in 0..10 {
        let v = api.request(
            &approvals().api_origin,
            &format!("/v2/projects/{project}/locations"),
            &[("pageSize", "100"), ("pageToken", &token)],
            None,
        )?;
        for l in v["locations"].as_array().into_iter().flatten() {
            if let Some(id) = l["locationId"].as_str().filter(|id| segment(id, 40)) {
                let label = l["displayName"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap_or(id);
                rows.insert(
                    id.to_owned(),
                    if label == id {
                        id.to_owned()
                    } else {
                        format!("{label} · {id}")
                    },
                );
            }
        }
        token = v["nextPageToken"].as_str().unwrap_or("").to_owned();
        if token.is_empty() {
            break;
        }
    }
    if !token.is_empty() {
        return Err(language
            .text(
                "Try again because the complete region list could not be read.",
                "리전 목록을 모두 읽지 못했어요. 다시 시도해 주세요.",
            )
            .into());
    }
    let options = rows
        .into_iter()
        .map(|(value, label)| json!({"value":value,"label":label}))
        .collect::<Vec<_>>();
    Ok(json!({"options":options}))
}

pub fn list(
    data: &LocalData,
    vault: &Vault,
    org: &str,
    id: &str,
    project: &str,
    region: &str,
) -> Result<Value, String> {
    let a = account(vault, org, id, project, region)?;
    let api = BuildClient::new(&a)?;
    let declared = approvals();
    let fields = format!("builds({}),nextPageToken", declared.fields);
    let filter = format!("status={}", declared.pending_state);
    let v = api.request(
        &approvals().api_origin,
        &format!("/v1/projects/{project}/locations/{region}/builds"),
        &[
            ("projectId", project),
            ("pageSize", "50"),
            ("filter", &filter),
            ("fields", &fields),
        ],
        None,
    )?;
    let mut rows = Vec::new();
    for b in v["builds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|b| pending(a.language, b).is_ok())
    {
        let mut row = normalized(b, project, region);
        row["attempt"] = data.read(&key(project, region, row["id"].as_str().unwrap_or("")))?;
        rows.push(row)
    }
    let permission = api.permitted(project);
    let allowed = permission.as_ref().copied().unwrap_or(false);
    Ok(
        json!({"kind":"cloud-builds","org":org,"account":{"id":a.id,"label":a.label,"identity":a.identity},"project":project,"region":region,"rows":rows,"canApprove":allowed,"permissionError":permission.err(),"checkedAt":crate::clock::moment().to_rfc3339(),"limited":v["nextPageToken"].as_str().is_some_and(|s|!s.is_empty())}),
    )
}
struct Ticket {
    project: String,
    region: String,
    id: String,
    decision: String,
    fingerprint: String,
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
        req: BuildDecision,
    ) -> Result<Value, String> {
        let language = a.language;
        let BuildDecision {
            project: p,
            region: r,
            build_id: id,
            decision: d,
        } = req;
        validate(a, p, r)?;
        build_id(a.language, id)?;
        decision(a.language, d)?;
        let v = api.build(p, r, id)?;
        if v["id"] != id {
            return Err(language
                .text(
                    "The build ID in the response does not match.",
                    "빌드 응답 ID가 일치하지 않아요.",
                )
                .into());
        }
        pending(a.language, &v)?;
        if !api.permitted(p)? {
            return Err(approvals().copy.not_approver.read(language));
        }
        if !data.read(&key(p, r, id))?.is_null() {
            return Err(
                language.text("Check the result in the console before resending because this build was already submitted.", "이미 처리 시도한 빌드예요. 중복 전송하지 않도록 콘솔에서 결과를 확인해 주세요.")
                    .into(),
            );
        }
        let t = Ticket {
            project: p.into(),
            region: r.into(),
            id: id.into(),
            decision: d.into(),
            fingerprint: fingerprint(&v),
        };
        let (ticket_id, expires) =
            self.tickets
                .hold(a, org, t, crate::clock::moment().timestamp_millis())?;
        Ok(
            json!({"ticket":ticket_id,"expiresAt":expires,"decision":d,"build":normalized(&v,p,r),"account":{"id":a.id,"label":a.label,"identity":a.identity},"org":org}),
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
        let (t, _serial) =
            self.tickets
                .take(a, org, ticket, crate::clock::moment().timestamp_millis())?;
        validate(a, &t.project, &t.region)?;
        if !data.read(&key(&t.project, &t.region, &t.id))?.is_null() {
            return Err(language
                .text(
                    "Check the console for the result of the earlier attempt on this build.",
                    "이미 처리 시도한 빌드예요. 콘솔에서 결과를 확인해 주세요.",
                )
                .into());
        }
        let before = api.build(&t.project, &t.region, &t.id)?;
        pending(a.language, &before)?;
        if fingerprint(&before) != t.fingerprint {
            return Err(language
                .text(
                    "Review the new details because the build changed after confirmation.",
                    "확인 후 빌드 정보가 바뀌었어요. 새 내용을 확인해 주세요.",
                )
                .into());
        }
        if !api.permitted(&t.project)? {
            return Err(language
                .text(
                    "You do not have permission to approve builds.",
                    "빌드 승인 권한이 없어요.",
                )
                .into());
        }
        let mut audit = json!({"decision":t.decision,"state":"unconfirmed","at":crate::clock::moment().to_rfc3339(),"accountId":a.id,"org":org});
        data.write(&key(&t.project, &t.region, &t.id), audit.clone())?;
        let submitted = api.submit(&t.project, &t.region, &t.id, &t.decision);
        let after = api.build(&t.project, &t.region, &t.id);
        let confirmed = after.as_ref().is_ok_and(|v| {
            v.pointer("/approval/result/decision")
                .and_then(Value::as_str)
                == Some(t.decision.as_str())
                || v.pointer("/approval/state").and_then(Value::as_str) == Some(t.decision.as_str())
        });
        audit["state"] = json!(if confirmed {
            "confirmed"
        } else {
            "unconfirmed"
        });
        let persisted = data
            .write(&key(&t.project, &t.region, &t.id), audit.clone())
            .is_ok();
        Ok(
            json!({"confirmed":confirmed,"decision":t.decision,"build":after.as_ref().map(|v|normalized(v,&t.project,&t.region)).unwrap_or_else(|_|normalized(&before,&t.project,&t.region)),"attempt":audit,"message":if confirmed {if t.decision=="APPROVED"{language.text("Approval took effect, which does not mean the build or deployment finished.", "승인이 반영됐어요. 빌드·배포 완료를 뜻하지는 않아요.")}else{language.text("The build was denied.", "거절이 반영됐어요.")}}else{language.text("Check the console for the pending result because the request will not be sent again automatically.", "처리 결과가 아직 확인되지 않았어요. 자동 재전송하지 않습니다. 콘솔에서 확인해 주세요.")},"error":submitted.err().or_else(||after.err()),"auditSaved":persisted}),
        )
    }
}
pub struct BuildDecision<'a> {
    pub project: &'a str,
    pub region: &'a str,
    pub build_id: &'a str,
    pub decision: &'a str,
}
pub fn prepare(
    data: &LocalData,
    vault: &Vault,
    org: &str,
    id: &str,
    req: BuildDecision,
) -> Result<Value, String> {
    let a = account(vault, org, id, req.project, req.region)?;
    DECISIONS
        .get_or_init(Default::default)
        .prepare(data, &BuildClient::new(&a)?, &a, org, req)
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
    if !approvals().accepts(&a) {
        return Err(approvals().copy.choose_account.read(language));
    }
    DECISIONS
        .get_or_init(Default::default)
        .commit(data, &BuildClient::new(&a)?, &a, org, ticket)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    const ID: &str = "01234567-89ab-4cde-8fab-0123456789ab";
    struct Mock {
        value: RefCell<Value>,
        allowed: Cell<bool>,
        sent: Cell<usize>,
        fail: bool,
    }
    impl Mock {
        fn new() -> Self {
            Self {
                value: RefCell::new(
                    json!({"id":ID,"status":"PENDING","approval":{"state":"PENDING"},"createTime":"2026-11-01T00:00:00Z"}),
                ),
                allowed: Cell::new(true),
                sent: Cell::new(0),
                fail: false,
            }
        }
    }
    impl Api for Mock {
        fn build(&self, _: &str, _: &str, _: &str) -> Result<Value, String> {
            Ok(self.value.borrow().clone())
        }
        fn permitted(&self, _: &str) -> Result<bool, String> {
            Ok(self.allowed.get())
        }
        fn submit(&self, p: &str, r: &str, id: &str, d: &str) -> Result<(), String> {
            assert_eq!((p, r, id), ("test-project", "global", ID));
            self.sent.set(self.sent.get() + 1);
            if self.fail {
                return Err("timeout".into());
            }
            self.value.borrow_mut()["approval"] = json!({"state":d,"result":{"decision":d}});
            Ok(())
        }
    }
    fn account() -> Account {
        serde_json::from_value(json!({"id":"account","org":"hobby","service":"gcp","kind":"cli","identity":"fixture@example.com","label":"fixture","scope":"test-project","archived":false,"hasSecret":false})).unwrap()
    }
    fn data() -> LocalData {
        LocalData::temporary()
    }
    fn ticket(engine: &Decisions, data: &LocalData, api: &Mock, a: &Account, d: &str) -> String {
        engine
            .prepare(
                data,
                api,
                a,
                "hobby",
                BuildDecision {
                    project: "test-project",
                    region: "global",
                    build_id: ID,
                    decision: d,
                },
            )
            .unwrap()["ticket"]
            .as_str()
            .unwrap()
            .into()
    }
    #[test]
    fn approval_and_rejection_are_explicit_and_single_use() {
        for decision in ["APPROVED", "REJECTED"] {
            let e = Decisions::default();
            let data = data();
            let api = Mock::new();
            let a = account();
            let t = ticket(&e, &data, &api, &a, decision);
            assert_eq!(api.sent.get(), 0);
            assert_eq!(
                e.commit(&data, &api, &a, "hobby", &t).unwrap()["confirmed"],
                true
            );
            assert_eq!(api.value.borrow()["approval"]["state"], decision);
            assert!(e.commit(&data, &api, &a, "hobby", &t).is_err());
            assert_eq!(api.sent.get(), 1);
        }
    }
    #[test]
    fn changed_build_and_lost_permission_never_submit() {
        for revoke in [false, true] {
            let e = Decisions::default();
            let data = data();
            let api = Mock::new();
            let a = account();
            let t = ticket(&e, &data, &api, &a, "APPROVED");
            if revoke {
                api.allowed.set(false)
            } else {
                api.value.borrow_mut()["status"] = json!("CANCELLED")
            };
            assert!(e.commit(&data, &api, &a, "hobby", &t).is_err());
            assert_eq!(api.sent.get(), 0);
        }
    }
    #[test]
    fn tickets_bind_org_identity_and_expiry() {
        for change in 0..3 {
            let e = Decisions::default();
            let data = data();
            let api = Mock::new();
            let mut a = account();
            let t = ticket(&e, &data, &api, &a, "APPROVED");
            let org = if change == 0 { "acme" } else { "hobby" };
            if change == 1 {
                a.identity = "another@example.com".into()
            }
            if change == 2 {
                e.tickets.expire(&t)
            }
            assert!(e.commit(&data, &api, &a, org, &t).is_err());
            assert_eq!(api.sent.get(), 0);
        }
    }
    #[test]
    fn timeout_and_restart_do_not_resubmit() {
        let e = Decisions::default();
        let data = data();
        let mut api = Mock::new();
        api.fail = true;
        let a = account();
        let t = ticket(&e, &data, &api, &a, "APPROVED");
        let result = e.commit(&data, &api, &a, "hobby", &t).unwrap();
        assert_eq!(result["confirmed"], false);
        let restarted = Decisions::default();
        assert!(restarted
            .prepare(
                &data,
                &api,
                &a,
                "hobby",
                BuildDecision {
                    project: "test-project",
                    region: "global",
                    build_id: ID,
                    decision: "APPROVED"
                }
            )
            .is_err());
        assert_eq!(api.sent.get(), 1);
    }
    #[test]
    fn second_panel_and_invalid_scopes_cannot_submit() {
        let e = Decisions::default();
        let data = data();
        let api = Mock::new();
        let a = account();
        let t = ticket(&e, &data, &api, &a, "APPROVED");
        let second = ticket(&e, &data, &api, &a, "REJECTED");
        e.commit(&data, &api, &a, "hobby", &t).unwrap();
        assert!(e.commit(&data, &api, &a, "hobby", &second).is_err());
        assert_eq!(api.sent.get(), 1);
        assert!(validate(&a, "other-project", "global").is_err());
        assert!(validate(&a, "test-project", "../global").is_err());
        assert!(build_id(Language::English, "x:approve").is_err());
        assert!(decision(Language::English, "RUN").is_err());
    }
    #[test]
    fn normalized_metadata_excludes_secrets() {
        let v = json!({"id":ID,"steps":[{"env":["PASSWORD=secret"]}],"substitutions":{"_API_KEY":"secret","COMMIT_SHA":"abc"},"secrets":["secret"]});
        let out = normalized(&v, "p", "global").to_string();
        assert!(!out.contains("secret"));
        assert!(out.contains("abc"));
    }
    fn declaration() -> Value {
        serde_json::from_str(
            &std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/declarations/release-pipelines.json"
            ))
            .expect("release pipeline declaration"),
        )
        .unwrap()
    }
    #[test]
    fn build_declaration_keeps_its_addresses_and_rules() {
        let d = &declaration()["buildApprovals"];
        for key in ["apiOrigin", "permissionOrigin", "consoleBaseUrl"] {
            let url = reqwest::Url::parse(d[key].as_str().unwrap()).unwrap();
            assert_eq!(url.scheme(), "https", "{key}");
        }
        let console = reqwest::Url::parse(d["consoleBaseUrl"].as_str().unwrap()).unwrap();
        assert_eq!(console.host_str(), d["consoleHost"].as_str());
        assert_eq!(d["apiOrigin"], "https://cloudbuild.googleapis.com");
        assert_eq!(
            d["permissionOrigin"],
            "https://cloudresourcemanager.googleapis.com"
        );
        assert_eq!(d["service"], "gcp");
        assert_eq!(d["requiredKind"], "cli");
        assert_eq!(
            d["cli"],
            json!({"binary":"gcloud","tokenArgs":["auth","print-access-token","--account","{identity}","--quiet"]})
        );
        assert_eq!(d["permission"], "cloudbuild.builds.approve");
        assert_eq!(d["pendingState"], "PENDING");
        assert_eq!(d["decisions"], json!(["APPROVED", "REJECTED"]));
        assert_eq!(d["fields"], "id,projectId,name,status,createTime,buildTriggerId,approval,sourceProvenance.resolvedRepoSource,sourceProvenance.resolvedGitSource,substitutions");
    }
    #[test]
    fn console_address_names_the_region_build_and_project() {
        assert_eq!(
            normalized(&json!({"id":ID}), "test-project", "asia-northeast3")["url"],
            format!("https://console.cloud.google.com/cloud-build/builds/asia-northeast3/{ID}?project=test-project")
        );
    }
    #[test]
    fn refusals_keep_their_words_in_both_languages() {
        for (language, wrong_kind, wrong_scope, closed, changed, forbidden) in [
            (
                Language::English,
                "Choose an active CLI account for the build project.",
                "Check the project and region scope of the registered account.",
                "Refresh the list because this build is no longer waiting for approval.",
                "Review the new details because the build changed after confirmation.",
                "Check the Cloud Build Approver role because this account cannot approve builds.",
            ),
            (
                Language::Korean,
                "활성 GCP CLI 계정을 선택해 주세요.",
                "등록 계정의 프로젝트·리전 범위를 확인해 주세요.",
                "더 이상 승인 대기 중인 빌드가 아니에요. 목록을 새로고침해 주세요.",
                "확인 후 빌드 정보가 바뀌었어요. 새 내용을 확인해 주세요.",
                "이 계정에는 빌드 승인 권한이 없어요. Cloud Build Approver 권한을 확인해 주세요.",
            ),
        ] {
            let mut a = account();
            a.language = language;
            for (service, kind, archived) in [
                ("oci", "cli", false),
                ("gcp", "api-key", false),
                ("gcp", "cli", true),
            ] {
                let mut other = a.clone();
                other.service = service.into();
                other.kind = kind.into();
                other.archived = archived;
                assert_eq!(
                    validate(&other, "test-project", "global").unwrap_err(),
                    wrong_kind
                );
            }
            for (project, region) in [
                ("other-project", "global"),
                ("test-project", "Seoul"),
                ("test-project", ""),
            ] {
                assert_eq!(validate(&a, project, region).unwrap_err(), wrong_scope);
            }
            let data = data();
            let request = || BuildDecision {
                project: "test-project",
                region: "global",
                build_id: ID,
                decision: "APPROVED",
            };
            let api = Mock::new();
            api.value.borrow_mut()["approval"]["state"] = json!("APPROVED");
            let e = Decisions::default();
            assert_eq!(
                e.prepare(&data, &api, &a, "hobby", request()).unwrap_err(),
                closed
            );
            let api = Mock::new();
            let held = ticket(&e, &data, &api, &a, "APPROVED");
            api.value.borrow_mut()["substitutions"] = json!({"COMMIT_SHA":"changed"});
            assert_eq!(
                e.commit(&data, &api, &a, "hobby", &held).unwrap_err(),
                changed
            );
            api.allowed.set(false);
            assert_eq!(
                e.prepare(&data, &api, &a, "hobby", request()).unwrap_err(),
                forbidden
            );
            assert_eq!(api.sent.get(), 0);
        }
    }
    #[test]
    fn service_answers_keep_their_words_in_both_languages() {
        for (status, english, korean) in [
            (401, "Reconnect in Accounts & Vault because your sign-in expired.", "Google 로그인이 만료됐어요. 계정·금고에서 다시 연결해 주세요."),
            (403, "Check Google permissions and whether the Cloud Build API is enabled because approval requires the Cloud Build Approver role.", "Google 권한 또는 Cloud Build API 활성 상태를 확인해 주세요. 승인에는 cloudbuild.builds.approve 권한이 필요해요."),
            (404, "The build, project or region could not be found.", "빌드 또는 프로젝트·리전을 찾지 못했어요."),
            (409, "Check the status again because the build changed.", "빌드 상태가 변경됐어요. 상태를 다시 조회해 주세요."),
            (429, "You reached the request limit.", "Google 요청 한도에 도달했어요."),
            (500, "Check the console for the result of the request that failed with HTTP 500.", "Google 요청 실패 (HTTP 500). 콘솔에서 결과를 확인해 주세요."),
        ] {
            assert_eq!(refusal(Language::English, status), english);
            assert_eq!(refusal(Language::Korean, status), korean);
        }
    }
}
