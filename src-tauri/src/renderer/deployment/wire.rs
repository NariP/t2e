use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;

pub(super) fn decode<T: DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(crate::err)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BuildRegions {
    options: Vec<RegionChoice>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RegionChoice {
    value: String,
    label: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct DeploymentAccount {
    id: String,
    label: String,
    identity: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Build {
    id: String,
    project: String,
    region: String,
    status: String,
    approval_state: String,
    created_at: String,
    trigger: String,
    repository: String,
    branch: String,
    tag: String,
    commit: String,
    url: String,
    decision: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
struct QueuedBuild {
    #[serde(flatten)]
    build: Build,
    attempt: Value,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudBuildQueue {
    kind: String,
    org: String,
    account: DeploymentAccount,
    project: String,
    region: String,
    rows: Vec<QueuedBuild>,
    can_approve: bool,
    permission_error: Option<String>,
    checked_at: String,
    limited: bool,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreparedBuildDecision {
    ticket: String,
    expires_at: i64,
    decision: String,
    build: Build,
    account: DeploymentAccount,
    org: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BuildDecisionReceipt {
    confirmed: bool,
    decision: String,
    build: Build,
    attempt: Value,
    message: String,
    error: Option<String>,
    audit_saved: bool,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ReleaseAccount {
    id: String,
    label: String,
    service: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ActionAccount {
    id: String,
    label: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudReleaseQueue {
    kind: String,
    org: String,
    account: ReleaseAccount,
    rows: Vec<Value>,
    pipelines: Vec<Value>,
    authentication: String,
    limited: bool,
    checked_at: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct OracleApprovalStage {
    id: Option<String>,
    name: Option<String>,
    state: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CloudReleaseDetail {
    id: String,
    name: Option<String>,
    state: Option<String>,
    pipeline: Option<String>,
    stages: Vec<OracleApprovalStage>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub enum CloudReleaseList {
    Queue(CloudReleaseQueue),
    Detail(CloudReleaseDetail),
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreparedRelease {
    ticket: String,
    expires_at: i64,
    org: String,
    account: ActionAccount,
    summary: Value,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudReleaseReceipt {
    accepted: bool,
    result: Value,
    audit_saved: bool,
    error: Option<String>,
    message: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct GitHubWorkflow {
    id: Value,
    name: String,
    path: String,
    state: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GitHubRun {
    id: Value,
    name: String,
    title: String,
    status: String,
    conclusion: String,
    branch: String,
    sha: String,
    attempt: Value,
    event: String,
    updated_at: String,
    url: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GitHubApprovalEnvironment {
    id: Value,
    name: String,
    can_approve: Value,
    wait_minutes: Value,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct GitHubApproval {
    run: GitHubRun,
    environments: Vec<GitHubApprovalEnvironment>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GitHubWorkflows {
    kind: String,
    org: String,
    account: DeploymentAccount,
    repo: String,
    default_branch: Value,
    can_dispatch: bool,
    workflows: Vec<GitHubWorkflow>,
    runs: Vec<GitHubRun>,
    approvals: Vec<GitHubApproval>,
    errors: Vec<String>,
    limited: bool,
    checked_at: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct GitHubInput {
    name: String,
    #[serde(rename = "type")]
    kind: String,
    description: String,
    required: bool,
    default: Value,
    options: Value,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GitHubWorkflowSchema {
    workflow_id: u64,
    name: String,
    path: String,
    #[serde(rename = "ref")]
    reference: String,
    sha: String,
    inputs: Vec<GitHubInput>,
    content_hash: String,
    default_hash: String,
    can_dispatch: bool,
    url: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreparedGitHubAction {
    ticket: String,
    expires_at: i64,
    account: DeploymentAccount,
    org: String,
    repo: String,
    action: String,
    preview: Value,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GitHubActionReceipt {
    accepted: bool,
    action: String,
    run: Option<GitHubRun>,
    audit_saved: bool,
    url: String,
    message: String,
    error: Option<String>,
}

pub(in crate::renderer::deployment) fn decode_cloud_release_list(
    value: Value,
) -> Result<CloudReleaseList, String> {
    decode(value)
}

#[cfg(test)]
mod wire_contract {
    use super::*;
    use serde_json::json;

    fn same_reply<T: DeserializeOwned + Serialize>(value: Value) {
        assert_eq!(
            serde_json::to_value(decode::<T>(value.clone()).unwrap()).unwrap(),
            value
        );
    }

    #[test]
    fn cloud_build_commands_preserve_approval_shapes() {
        let account = json!({"id":"fixture","label":"Fixture","identity":"fixture"});
        let build = json!({"id":"fixture","project":"fixture","region":"fixture","status":"PENDING","approvalState":"PENDING","createdAt":"","trigger":"","repository":"","branch":"","tag":"","commit":"","url":"","decision":""});
        let mut queued = build.clone();
        queued["attempt"] = Value::Null;
        same_reply::<BuildRegions>(json!({"options":[{"value":"fixture","label":"Fixture"}]}));
        same_reply::<CloudBuildQueue>(
            json!({"kind":"gcp-builds","org":"personal","account":account,"project":"fixture","region":"fixture","rows":[queued],"canApprove":false,"permissionError":null,"checkedAt":"","limited":false}),
        );
        same_reply::<PreparedBuildDecision>(
            json!({"ticket":"fixture","expiresAt":123,"decision":"approve","build":build,"account":account,"org":"personal"}),
        );
        same_reply::<BuildDecisionReceipt>(
            json!({"confirmed":false,"decision":"approve","build":build,"attempt":null,"message":"Fixture","error":"Fixture","auditSaved":false}),
        );
    }

    #[test]
    fn cloud_release_commands_preserve_provider_details() {
        same_reply::<CloudReleaseQueue>(
            json!({"kind":"releases","org":"personal","account":{"id":"fixture","label":"Fixture","service":"fixture"},"rows":[{"providerField":"fixture"}],"pipelines":[],"authentication":"fixture","limited":false,"checkedAt":""}),
        );
        same_reply::<PreparedRelease>(
            json!({"ticket":"fixture","expiresAt":123,"org":"personal","account":{"id":"fixture","label":"Fixture"},"summary":{"fixture":1}}),
        );
        same_reply::<CloudReleaseReceipt>(
            json!({"accepted":true,"result":{"fixture":"fixture"},"auditSaved":true,"error":null,"message":"Fixture"}),
        );
    }

    #[test]
    fn github_actions_commands_preserve_null_fields_and_workflow_input_names() {
        let account = json!({"id":"fixture","label":"Fixture","identity":"fixture"});
        same_reply::<GitHubWorkflows>(
            json!({"kind":"github-actions","org":"personal","account":account,"repo":"fixture/fixture","defaultBranch":null,"canDispatch":false,"workflows":[],"runs":[],"approvals":[],"errors":[],"limited":false,"checkedAt":""}),
        );
        same_reply::<GitHubWorkflowSchema>(
            json!({"workflowId":11,"name":"Fixture","path":"fixture","ref":"main","sha":"fixture","inputs":[{"name":"fixture","type":"boolean","description":"","required":false,"default":false,"options":null}],"contentHash":"fixture","defaultHash":"fixture","canDispatch":false,"url":""}),
        );
        same_reply::<PreparedGitHubAction>(
            json!({"ticket":"fixture","expiresAt":123,"account":account,"org":"personal","repo":"fixture/fixture","action":"dispatch","preview":{}}),
        );
        same_reply::<GitHubActionReceipt>(
            json!({"accepted":false,"action":"dispatch","run":null,"auditSaved":false,"url":"","message":"Fixture","error":"Fixture"}),
        );
    }
}
