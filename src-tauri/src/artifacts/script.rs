use super::{
    dirs, dispatch,
    manifest::{Bundle, Content, Document, ToolStep},
    workflow_definition::Steps,
    Context, Request,
};
use crate::profile::ProfileRoot;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs::OpenOptions, io::Write, path::Path};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Run {
    op: Phase,
    id: Uuid,
    revision: u64,
    context: Context,
    entry: Option<String>,
    #[serde(default)]
    inputs: BTreeMap<String, Value>,
    #[serde(default)]
    accounts: BTreeMap<Uuid, String>,
    ticket: Option<String>,
    run_id: Option<Uuid>,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Review,
    Run,
}
fn registered(root: &Path, id: Uuid, context: &Context, revision: u64) -> Result<Bundle, String> {
    let row = dispatch(
        root,
        Request::Get {
            id,
            context: Some(context.clone()),
        },
    )?;
    if row["revision"].as_u64() != Some(revision) {
        return Err("The saved script or connector was revised. Review it again.".into());
    }
    serde_json::from_value(row["bundle"].clone()).map_err(|e| e.to_string())
}
fn steps(root: &Path, req: &Run) -> Result<Vec<ToolStep>, String> {
    let package = registered(root, req.id, &req.context, req.revision)?;
    let defined = match (package.manifest.content, req.entry.as_deref()) {
        (
            Content::Script { calls, .. }
            | Content::Workflow {
                steps: Steps::Legacy(_),
                calls,
                ..
            },
            None,
        ) => calls,
        (Content::Addon { scripts, .. }, Some(entry)) if scripts.iter().any(|s| s == entry) => {
            match package.files.get(entry) {
                Some(Document::Steps { calls, .. }) => calls.clone(),
                _ => return Err("Missing add-on script".into()),
            }
        }
        _ => return Err("Choose a saved script or a registered add-on script.".into()),
    };
    if defined.is_empty() {
        return Err("Assign a connector action to each step before running the script.".into());
    }
    Ok(defined)
}
fn plan(root: &ProfileRoot, req: &Run, defined: &[ToolStep]) -> Result<Vec<Value>, String> {
    if serde_json::to_vec(&req.inputs)
        .map_err(|e| e.to_string())?
        .len()
        > 64000
    {
        return Err("Script inputs exceed 64 KB.".into());
    }
    let settings = root
        .read("organizations")
        .map_err(|e| e.to_string())?
        .unwrap_or(json!({}));
    let mut rows = vec![];
    for step in defined {
        let c = registered(&root.0, step.connector, &req.context, step.revision)?;
        let Content::Connector {
            actions,
            base_url,
            requires_auth,
            ..
        } = c.manifest.content
        else {
            return Err("A script step must target a connector.".into());
        };
        let a = actions
            .iter()
            .find(|a| a.id == step.action)
            .ok_or("A referenced connector action is unavailable.")?;
        let url = url::Url::parse(&base_url)
            .and_then(|u| u.join(&a.path))
            .map_err(|_| "Invalid connector endpoint")?;
        let account = req.accounts.get(&step.connector);
        crate::organizations::connector::authorize_reference(
            &settings,
            &req.context.organization,
            &step.connector.to_string(),
            &url,
            account.map(String::as_str),
            requires_auth,
        )?;
        let input = step
            .input
            .as_ref()
            .map(|key| {
                req.inputs
                    .get(key)
                    .ok_or_else(|| format!("Missing script input: {key}"))
            })
            .transpose()?;
        rows.push(json!({"connector":step.connector,"name":c.manifest.name,"revision":step.revision,"action":a.id,"title":a.title,"operation":a.operation,"endpoint":url.as_str(),"account":account,"input":input}));
    }
    Ok(rows)
}
pub fn handle(
    root: &ProfileRoot,
    req: Run,
    mut send: impl FnMut(Value) -> Result<Value, String>,
) -> Result<Value, String> {
    let defined = steps(&root.0, &req)?;
    let rows = plan(root, &req, &defined)?;
    let bytes = serde_json::to_vec(&json!([
        req.id,
        req.revision,
        req.context,
        req.entry,
        &rows
    ]))
    .map_err(|e| e.to_string())?;
    let digest = crate::sha256_hex(bytes);
    if matches!(req.op, Phase::Review) {
        return Ok(json!({"ticket":digest,"runId":Uuid::new_v4(),"steps":rows}));
    }
    if req.ticket.as_ref() != Some(&digest) {
        return Err("The reviewed sequence changed. Review the steps again.".into());
    }
    let run = req.run_id.ok_or("Missing reviewed run ID")?;
    let mut receipt = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dirs(&root.0, Path::new("script-runs"), true)?.join(run.to_string()))
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                "This script run was already attempted.".into()
            } else {
                e.to_string()
            }
        })?;
    writeln!(receipt, "started {}", req.id)
        .and_then(|_| receipt.sync_all())
        .map_err(|e| e.to_string())?;
    let mut results = vec![];
    for (i, row) in rows.iter().enumerate() {
        let mut call = json!({"id":row["connector"],"revision":row["revision"],"action":row["action"],"context":req.context,"requestId":Uuid::new_v4(),"confirmed":true,"mode":"ask","account":row["account"]});
        if !row["input"].is_null() {
            call["body"] = row["input"].clone();
        }
        let res = steps(&root.0, &req).and_then(|_| send(call));
        match res {
            Ok(result) => {
                results.push(result);
                writeln!(receipt, "completed {}", i + 1)
                    .and_then(|_| receipt.sync_all())
                    .map_err(|e| e.to_string())?;
            }
            Err(error) => {
                writeln!(receipt, "failed {}", i + 1).map_err(|e| e.to_string())?;
                return Ok(
                    json!({"completed":i,"total":rows.len(),"failedStep":i+1,"error":error,"results":results}),
                );
            }
        }
    }
    Ok(json!({"completed":results.len(),"total":rows.len(),"results":results}))
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct ScriptStep {
    connector: Uuid,
    name: String,
    revision: u64,
    action: String,
    title: String,
    operation: crate::artifacts::manifest::Operation,
    endpoint: String,
    account: Option<String>,
    input: Value,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScriptReview {
    ticket: String,
    run_id: Uuid,
    steps: Vec<ScriptStep>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScriptResult {
    completed: usize,
    total: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    failed_step: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    error: Option<String>,
    results: Vec<Value>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum ScriptReply {
    Review(ScriptReview),
    Result(ScriptResult),
}

#[tauri::command]
pub async fn artifact_script(
    root: tauri::State<'_, ProfileRoot>,
    request: Run,
) -> Result<ScriptReply, String> {
    let root = ProfileRoot(root.0.clone());
    let value = tauri::async_runtime::spawn_blocking(move || {
        handle(&root, request, |call| {
            crate::artifacts::run_local_action(&root, call)
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(crate::err)
}
