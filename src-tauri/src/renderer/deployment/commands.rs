use super::{
    cloud_builds, cloud_releases, deployments, github_actions, local_data::LocalData, vault::Vault,
};
use crate::language::Language;
use crate::profile::ProfileRoot;
use serde_json::Value;
#[path = "wire.rs"]
pub mod wire;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct DashboardAccount {
    id: String,
    org: String,
    service: String,
    label: String,
    kind: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
pub struct DashboardInventory {
    account: DashboardAccount,
    target: String,
    stale: bool,
    #[serde(flatten)]
    inventory: std::collections::BTreeMap<String, Value>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DashboardOverview {
    org: String,
    accounts: Vec<DashboardInventory>,
    read_only: bool,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum DeploymentDashboard {
    Overview(DashboardOverview),
    Inventory(DashboardInventory),
}

#[tauri::command]
pub async fn deployment_dashboard(
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: Option<String>,
    target: Option<String>,
    refresh: Option<bool>,
) -> Result<DeploymentDashboard, String> {
    let language = Language::read(&root.0);
    let root = ProfileRoot(root.0.clone());
    let value = tauri::async_runtime::spawn_blocking(move || {
        dashboard(
            &root,
            &org,
            account_id.as_deref(),
            target.as_deref().unwrap_or(""),
            refresh.unwrap_or(false),
            None,
        )
    })
    .await
    .map_err(|_| {
        language.text(
            "The deployment dashboard could not be loaded.",
            "배포 대시보드 조회 실패",
        )
    })??;
    serde_json::from_value(value).map_err(crate::err)
}
pub type Probe<'a> = &'a dyn Fn(&Value, &str) -> Result<Value, String>;
pub fn dashboard(
    root: &ProfileRoot,
    org: &str,
    account_id: Option<&str>,
    target: &str,
    refresh: bool,
    probe: Option<Probe>,
) -> Result<Value, String> {
    let d = LocalData::profile(&root.0);
    let v = Vault::deployments(root, org)?;
    match (account_id, probe) {
        (Some(id), Some(probe)) => {
            deployments::query_with(&d, &v, org, id, target, refresh, &|_, a, t| {
                probe(&deployments::account_info(a), t)
            })
        }
        (Some(id), None) => deployments::query(&d, &v, org, id, target, refresh),
        (None, _) => deployments::overview(&d, &v, org),
    }
}
#[tauri::command]
pub async fn cloud_build_regions(
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: String,
    project: String,
) -> Result<wire::BuildRegions, String> {
    let language = Language::read(&root.0);
    let v = Vault::deployments(&root, &org)?;
    let reply = tauri::async_runtime::spawn_blocking(move || {
        cloud_builds::regions(&v, &org, &account_id, &project)
    })
    .await
    .map_err(|_| language.text("The regions could not be loaded.", "리전 조회 실패"))??;
    wire::decode(reply)
}
#[tauri::command]
pub async fn cloud_build_list(
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: String,
    project: String,
    region: String,
) -> Result<wire::CloudBuildQueue, String> {
    let language = Language::read(&root.0);
    let d = LocalData::profile(&root.0);
    let v = Vault::deployments(&root, &org)?;
    let reply = tauri::async_runtime::spawn_blocking(move || {
        cloud_builds::list(&d, &v, &org, &account_id, &project, &region)
    })
    .await
    .map_err(|_| language.text("The builds could not be loaded.", "빌드 조회 실패"))??;
    wire::decode(reply)
}
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn cloud_build_prepare<R: tauri::Runtime>(
    window: tauri::Webview<R>,
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: String,
    project: String,
    region: String,
    build_id: String,
    decision: String,
) -> Result<wire::PreparedBuildDecision, String> {
    let language = Language::read(&root.0);
    if window.label() != "main" {
        return Err(language
            .text(
                "Use the build approval screen in T2E.",
                "티투이의 빌드 승인 화면에서 실행해 주세요.",
            )
            .into());
    }
    let d = LocalData::profile(&root.0);
    let v = Vault::deployments(&root, &org)?;
    let reply = tauri::async_runtime::spawn_blocking(move || {
        cloud_builds::prepare(
            &d,
            &v,
            &org,
            &account_id,
            cloud_builds::BuildDecision {
                project: &project,
                region: &region,
                build_id: &build_id,
                decision: &decision,
            },
        )
    })
    .await
    .map_err(|_| {
        language.text(
            "The approval dialog could not be opened.",
            "승인 확인창 준비 실패",
        )
    })??;
    wire::decode(reply)
}
#[tauri::command]
pub async fn cloud_build_commit<R: tauri::Runtime>(
    window: tauri::Webview<R>,
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: String,
    ticket: String,
) -> Result<wire::BuildDecisionReceipt, String> {
    let language = Language::read(&root.0);
    if window.label() != "main" {
        return Err(language
            .text(
                "Use the build approval screen in T2E.",
                "티투이의 빌드 승인 화면에서 실행해 주세요.",
            )
            .into());
    }
    let d = LocalData::profile(&root.0);
    let v = Vault::deployments(&root, &org)?;
    let reply = tauri::async_runtime::spawn_blocking(move || {
        cloud_builds::commit(&d, &v, &org, &account_id, &ticket)
    })
    .await
    .map_err(|_| language.text("Check the console without resending because the approval result could not be verified.", "승인 처리 결과를 확인하지 못했어요. 재전송하지 말고 콘솔에서 확인해 주세요."))??;
    wire::decode(reply)
}
#[tauri::command]
pub async fn cloud_release_list(
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: String,
    deployment_id: Option<String>,
) -> Result<wire::CloudReleaseList, String> {
    let language = Language::read(&root.0);
    let v = Vault::deployments(&root, &org)?;
    let reply = tauri::async_runtime::spawn_blocking(move || {
        cloud_releases::list(&v, &org, &account_id, deployment_id.as_deref())
    })
    .await
    .map_err(|_| language.text("The deployments could not be loaded.", "배포 조회 실패"))??;
    wire::decode_cloud_release_list(reply)
}
#[tauri::command]
pub async fn cloud_release_prepare<R: tauri::Runtime>(
    window: tauri::Webview<R>,
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: String,
    request: cloud_releases::Action,
) -> Result<wire::PreparedRelease, String> {
    let language = Language::read(&root.0);
    if window.label() != "main" {
        return Err(language
            .text(
                "Use the confirmation dialog in T2E.",
                "티투이 확인창에서 실행해 주세요.",
            )
            .into());
    }
    let d = LocalData::profile(&root.0);
    let v = Vault::deployments(&root, &org)?;
    let reply = tauri::async_runtime::spawn_blocking(move || {
        cloud_releases::prepare(&d, &v, &org, &account_id, request)
    })
    .await
    .map_err(|_| {
        language.text(
            "The confirmation dialog could not be opened.",
            "확인창 준비 실패",
        )
    })??;
    wire::decode(reply)
}
#[tauri::command]
pub async fn cloud_release_commit<R: tauri::Runtime>(
    window: tauri::Webview<R>,
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: String,
    ticket: String,
) -> Result<wire::CloudReleaseReceipt, String> {
    let language = Language::read(&root.0);
    if window.label() != "main" {
        return Err(language
            .text(
                "Use the confirmation dialog in T2E.",
                "티투이 확인창에서 실행해 주세요.",
            )
            .into());
    }
    let d = LocalData::profile(&root.0);
    let v = Vault::deployments(&root, &org)?;
    let reply = tauri::async_runtime::spawn_blocking(move || {
        cloud_releases::commit(&d, &v, &org, &account_id, &ticket)
    })
    .await
    .map_err(|_| {
        language.text(
            "Check the console without resending because the result is uncertain.",
            "전송 결과 불명확. 재전송하지 말고 콘솔에서 확인해 주세요.",
        )
    })??;
    wire::decode(reply)
}
#[tauri::command]
pub async fn github_actions_list(
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: String,
    repo: String,
) -> Result<wire::GitHubWorkflows, String> {
    let language = Language::read(&root.0);
    let v = Vault::deployments(&root, &org)?;
    let reply = tauri::async_runtime::spawn_blocking(move || {
        github_actions::list(&v, &org, &account_id, &repo)
    })
    .await
    .map_err(|_| {
        language.text(
            "The workflow and run information could not be loaded.",
            "GitHub 조회 실패",
        )
    })??;
    wire::decode(reply)
}
#[tauri::command]
pub async fn github_actions_schema(
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: String,
    repo: String,
    workflow_id: u64,
    reference: String,
) -> Result<wire::GitHubWorkflowSchema, String> {
    let language = Language::read(&root.0);
    let v = Vault::deployments(&root, &org)?;
    let reply = tauri::async_runtime::spawn_blocking(move || {
        github_actions::schema(&v, &org, &account_id, &repo, workflow_id, &reference)
    })
    .await
    .map_err(|_| language.text("The workflow could not be loaded.", "워크플로 조회 실패"))??;
    wire::decode(reply)
}
#[tauri::command]
pub async fn github_actions_prepare<R: tauri::Runtime>(
    window: tauri::Webview<R>,
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: String,
    request: github_actions::Action,
) -> Result<wire::PreparedGitHubAction, String> {
    let language = Language::read(&root.0);
    if window.label() != "main" {
        return Err(language
            .text(
                "Use the confirmation dialog in the T2E Mac app.",
                "티투이 Mac 앱 확인창에서 실행해 주세요.",
            )
            .into());
    }
    let d = LocalData::profile(&root.0);
    let v = Vault::deployments(&root, &org)?;
    let reply = tauri::async_runtime::spawn_blocking(move || {
        github_actions::prepare(&d, &v, &org, &account_id, request)
    })
    .await
    .map_err(|_| {
        language.text(
            "The confirmation dialog could not be opened.",
            "확인창 준비 실패",
        )
    })??;
    wire::decode(reply)
}
#[tauri::command]
pub async fn github_actions_commit<R: tauri::Runtime>(
    window: tauri::Webview<R>,
    root: tauri::State<'_, ProfileRoot>,
    org: String,
    account_id: String,
    ticket: String,
) -> Result<wire::GitHubActionReceipt, String> {
    let language = Language::read(&root.0);
    if window.label() != "main" {
        return Err(language
            .text(
                "Use the confirmation dialog in the T2E Mac app.",
                "티투이 Mac 앱 확인창에서 실행해 주세요.",
            )
            .into());
    }
    let d = LocalData::profile(&root.0);
    let v = Vault::deployments(&root, &org)?;
    let reply = tauri::async_runtime::spawn_blocking(move || {
        github_actions::commit(&d, &v, &org, &account_id, &ticket)
    })
    .await
    .map_err(|_| {
        language.text(
            "Check the run list without sending the request again because the result is uncertain.",
            "전송 결과 불명확. 재시도하지 말고 GitHub에서 확인해 주세요.",
        )
    })??;
    wire::decode(reply)
}
pub enum ChatRead<'a> {
    Actions { repo: &'a str },
    Builds { project: &'a str, region: &'a str },
    Releases,
}
pub fn chat_read(
    root: &ProfileRoot,
    org: &str,
    account_id: &str,
    request: ChatRead,
    probe: Option<Probe>,
) -> Result<Value, String> {
    let v = Vault::deployments(root, org)?;
    let a = v.account(org, account_id)?;
    let (services, label): (&[&str], _) = match &request {
        ChatRead::Actions { repo } => (&["github"], format!("github_actions {repo}")),
        ChatRead::Builds { project, region } => {
            (&["gcp"], format!("cloud_builds {project} {region}"))
        }
        ChatRead::Releases => (&["vercel", "oci"], "cloud_releases".to_owned()),
    };
    if !services.contains(&a.service.as_str()) {
        return Err(format!(
            "Account {account_id} is a {} account; this read needs {}.",
            a.service,
            services.join(" or ")
        ));
    }
    if let Some(probe) = probe {
        return probe(&deployments::account_info(&a), &label);
    }
    match request {
        ChatRead::Actions { repo } => github_actions::list(&v, org, account_id, repo),
        ChatRead::Builds { project, region } => {
            let d = LocalData::profile(&root.0);
            cloud_builds::list(&d, &v, org, account_id, project, region)
        }
        ChatRead::Releases => cloud_releases::list(&v, org, account_id, None),
    }
}

fn chat_vault(root: &ProfileRoot, org: &str) -> Result<(LocalData, Vault), String> {
    Ok((LocalData::profile(&root.0), Vault::deployments(root, org)?))
}
pub fn chat_prepare(
    root: &ProfileRoot,
    org: &str,
    account: &str,
    service: &str,
    request: &Value,
) -> Result<Value, String> {
    let (d, v) = chat_vault(root, org)?;
    let text = |key: &str| request[key].as_str().unwrap_or("");
    match service {
        "github_actions" => github_actions::prepare(
            &d,
            &v,
            org,
            account,
            serde_json::from_value(request.clone()).map_err(|e| e.to_string())?,
        ),
        "cloud_builds" => cloud_builds::prepare(
            &d,
            &v,
            org,
            account,
            cloud_builds::BuildDecision {
                project: text("project"),
                region: if text("region").is_empty() {
                    "global"
                } else {
                    text("region")
                },
                build_id: text("buildId"),
                decision: text("decision"),
            },
        ),
        "cloud_releases" => cloud_releases::prepare(
            &d,
            &v,
            org,
            account,
            serde_json::from_value(request.clone()).map_err(|e| e.to_string())?,
        ),
        _ => Err(format!("{service} has no deployment change.")),
    }
}
pub fn chat_commit(
    root: &ProfileRoot,
    org: &str,
    account: &str,
    service: &str,
    ticket: &str,
) -> Result<Value, String> {
    let (d, v) = chat_vault(root, org)?;
    match service {
        "github_actions" => github_actions::commit(&d, &v, org, account, ticket),
        "cloud_builds" => cloud_builds::commit(&d, &v, org, account, ticket),
        "cloud_releases" => cloud_releases::commit(&d, &v, org, account, ticket),
        _ => Err(format!("{service} has no deployment change.")),
    }
}
