use super::{error, organization, Context, Result, Scope};
use crate::artifacts::manifest::{Bundle, Content, Provider};
use crate::profile::ProfileRoot;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

const EXAMPLES: &str = include_str!("../../../declarations/generation-examples.json");

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let folder = crate::artifacts::templates::folder().ok();
    call_with(ctx, scope, args, folder)
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    templates: Option<&Path>,
) -> Result<Value> {
    if let Some(name) = args["example"].as_str() {
        let examples: Value = serde_json::from_str(EXAMPLES).map_err(error)?;
        let found = examples.get(name).ok_or("example is http or workflow.")?;
        return Ok(json!({"manifest": found}));
    }
    if args.get("template").is_none() && args.get("manifest").is_none() {
        let folder = templates.ok_or("Connector templates are unavailable.")?;
        let listed = crate::artifacts::templates::list(folder)?;
        let templates: Vec<Value> = listed
            .iter()
            .map(|t| {
                let actions: Vec<Value> = t["manifest"]["actions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|a| json!({"id": a["id"], "title": a["title"], "operation": a["operation"]}))
                    .collect();
                let mut entry = json!({"id": t["id"], "name": t["name"], "actions": actions});
                if t["regions"].is_array() {
                    entry["regions"] = t["regions"].clone();
                }
                if t["manifest"]["transport"].is_object() {
                    entry["peer"] = json!(true);
                    entry["names"] = t["manifest"]["names"].clone();
                }
                entry
            })
            .collect();
        return Ok(json!({"templates": templates}));
    }
    let org = organization(ctx.root, scope, args)?;
    let project = scope.project.then(|| scope.space.clone());
    let (bundle, template, region, hint) = match (args["template"].as_str(), args.get("manifest")) {
        (Some(id), None) => {
            let folder = templates.ok_or("Connector templates are unavailable.")?;
            let region = args["region"].as_str();
            let bundle = crate::artifacts::templates::bundle(folder, id, region)?;
            let listed = crate::artifacts::templates::list(folder)?;
            let entry = listed.iter().find(|t| t["id"] == id);
            let hint = entry
                .and_then(|t| t["authHint"].as_str())
                .map(str::to_owned);
            let region = region.map(str::to_owned).or_else(|| {
                entry
                    .and_then(|t| t["regions"][0].as_str())
                    .map(str::to_owned)
            });
            (bundle, Some(id.to_owned()), region, hint)
        }
        (None, Some(manifest)) => {
            let bundle: Bundle = serde_json::from_value(json!({"manifest": manifest}))
                .map_err(|e| format!("Invalid connector definition: {e}"))?;
            bundle.validate()?;
            (bundle, None, None, None)
        }
        _ => return Err("Give either template (with optional region) or manifest.".into()),
    };
    let Content::Connector {
        actions, provider, ..
    } = &bundle.manifest.content
    else {
        return Err("A connector draft must declare a connector.".into());
    };
    let project = project.filter(|_| *provider != Some(Provider::Generation));
    let target = args["connectorId"]
        .as_str()
        .map(|id| current(ctx.root, id, &org, project.as_deref()))
        .transpose()?;
    if let Some(item) = &target {
        if item["bundle"]["manifest"]["packageId"] != bundle.manifest.package_id.as_str() {
            return Err("Keep the package id of the connector you are changing.".into());
        }
    }
    let summary: Vec<Value> = actions
        .iter()
        .map(|a| json!({"id": a.id, "title": a.title, "operation": a.operation}))
        .collect();
    let id = uuid::Uuid::new_v4().to_string();
    ctx.db
        .execute(
            "INSERT INTO connector_drafts(id,thread_id,org,project_id,bundle,template,region,hint) VALUES(?,?,?,?,?,?,?,?)",
            params![
                id,
                ctx.thread,
                org,
                project,
                serde_json::to_string(&bundle).map_err(error)?,
                template,
                region,
                hint
            ],
        )
        .map_err(error)?;
    if let Some(item) = &target {
        ctx.db
            .execute(
                "INSERT INTO connector_draft_targets(draft,connector,revision) VALUES(?,?,?)",
                params![id, item["id"].as_str(), item["revision"].as_i64()],
            )
            .map_err(error)?;
    }
    Ok(json!({
        "draft": {"id": id, "name": bundle.manifest.name, "actions": summary},
        "show": format!("```t2e-connector-draft\n{}\n```", json!({"id": id})),
        "instruction": "Put the show block in your reply exactly as given. Nothing is registered until the user presses Register on that card; do not say it is connected.",
    }))
}

fn current(root: &Path, id: &str, org: &str, project: Option<&str>) -> Result<Value> {
    crate::artifacts::handle(
        root,
        json!({"op":"get","id":id,"context":{"organization":org,"project":project}}),
    )
    .map_err(|_| "Choose a connector of this organization to change.".into())
}

struct Draft {
    target: Option<(String, i64)>,
    org: String,
    project: Option<String>,
    bundle: Bundle,
    template: Option<String>,
    region: Option<String>,
    hint: Option<String>,
    state: String,
    artifact: Option<String>,
}

type DraftRow = (
    String,
    Option<String>,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
    Option<String>,
);

fn load(db: &Connection, id: &str) -> Result<Draft> {
    let row: Option<DraftRow> = db
        .query_row(
            "SELECT org,project_id AS project,bundle,template,region,hint,state,artifact FROM connector_drafts WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
        )
        .optional()
        .map_err(error)?;
    let (org, project, bundle, template, region, hint, state, artifact) =
        row.ok_or("Connector draft not found.")?;
    let target = db
        .query_row(
            "SELECT connector,revision FROM connector_draft_targets WHERE draft=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    Ok(Draft {
        target,
        org,
        project,
        bundle: serde_json::from_str(&bundle).map_err(error)?,
        template,
        region,
        hint,
        state,
        artifact,
    })
}

fn accounts(root: &Path, org: &str) -> Result<Vec<Value>> {
    let settings = ProfileRoot(root.to_path_buf())
        .read("organizations")
        .map_err(error)?
        .unwrap_or_else(|| json!({}));
    Ok(settings["accounts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| {
            a["archived"] != true
                && a["needsReconnect"] != true
                && a["scope"]
                    .as_array()
                    .is_some_and(|s| s.iter().any(|o| o == org))
        })
        .map(|a| json!({"id": a["id"], "name": a["label"], "service": a["service"]}))
        .collect())
}

fn view(root: &Path, id: &str, draft: &Draft) -> Result<Value> {
    let Content::Connector {
        base_url,
        requires_auth,
        engine,
        ..
    } = &draft.bundle.manifest.content
    else {
        return Err("A connector draft must declare a connector.".into());
    };
    let mut out = json!({
        "id": id,
        "bundle": draft.bundle,
        "requiresAuth": requires_auth,
        "origin": base_url,
        "accounts": accounts(root, &draft.org)?,
        "state": draft.state,
        "context": {"org": draft.org, "projectId": draft.project},
    });
    if let Some(engine) = engine {
        out["engine"] = engine.choices();
        out["engine"]["workflow"] = json!(engine.workflow.is_some());
    }
    if let Some((connector, _)) = &draft.target {
        let before = current(root, connector, &draft.org, draft.project.as_deref())?;
        out["changes"] = json!({
            "name": before["bundle"]["manifest"]["name"],
            "origin": before["bundle"]["manifest"]["baseUrl"],
        });
    }
    for (key, value) in [
        ("template", &draft.template),
        ("region", &draft.region),
        ("authHint", &draft.hint),
        ("artifactId", &draft.artifact),
    ] {
        if let Some(value) = value {
            out[key] = json!(value);
        }
    }
    Ok(out)
}

pub fn review(root: &Path, id: &str) -> Result<Value> {
    let db = crate::workspace::model::database(root)?;
    view(root, id, &load(&db, id)?)
}

fn bind(root: &Path, org: &str, artifact: &str, base_url: &str, account: &str) -> Result<()> {
    let profile = ProfileRoot(root.to_path_buf());
    let mut settings = profile
        .read("organizations")
        .map_err(error)?
        .unwrap_or_else(|| json!({}));
    let service = settings["accounts"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| {
            a["id"] == account
                && a["archived"] != true
                && a["needsReconnect"] != true
                && a["scope"]
                    .as_array()
                    .is_some_and(|s| s.iter().any(|o| o == org))
        })
        .and_then(|a| a["service"].as_str())
        .ok_or("Choose an account available in this organization.")?
        .to_owned();
    let origin = crate::artifacts::manifest::credential_url(base_url)?
        .origin()
        .ascii_serialization();
    let mut bindings: Vec<Value> = settings["connectorBindings"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(crate::organizations::connector::canonical_binding)
        .collect::<Result<Vec<_>>>()?;
    bindings.retain(|b| !(b["connectorId"] == artifact && b["org"] == org));
    bindings.push(json!({"connectorId": artifact, "org": org, "origin": origin, "service": service, "keyId": account}));
    settings["connectorBindings"] = json!(bindings);
    profile.write("organizations", &settings).map_err(error)
}

pub fn decide(
    root: &Path,
    id: &str,
    decision: &str,
    account: Option<&str>,
    context: &Value,
) -> Result<Value> {
    let db = crate::workspace::model::database(root)?;
    let draft = load(&db, id)?;
    if !serde_json::from_value::<crate::artifacts::ArtifactContext>(context.clone())
        .is_ok_and(|scope| scope.matches_scope(&draft.org, draft.project.as_deref()))
    {
        return Err("Register this draft in the conversation's own organization.".into());
    }
    match (decision, draft.state.as_str()) {
        ("register", "registered") | ("discard", "discarded") => return view(root, id, &draft),
        ("register", "discarded") => return Err("This draft was discarded.".into()),
        ("discard", "registered") => return Err("This draft is already registered.".into()),
        ("discard", _) => {
            db.execute(
                "UPDATE connector_drafts SET state='discarded' WHERE id=? AND state='draft'",
                [id],
            )
            .map_err(error)?;
            return view(root, id, &load(&db, id)?);
        }
        ("register", _) => (),
        _ => return Err("Choose register or discard.".into()),
    }
    let Content::Connector { base_url, .. } = &draft.bundle.manifest.content else {
        return Err("A connector draft must declare a connector.".into());
    };
    if let Some(account) = account {
        if !accounts(root, &draft.org)?
            .iter()
            .any(|a| a["id"] == account)
        {
            return Err("Choose an account available in this organization.".into());
        }
    }
    let context = json!({"org": draft.org, "projectId": draft.project});
    let created = crate::artifacts::handle(
        root,
        match &draft.target {
            Some((connector, revision)) => {
                json!({"op":"edit","id":connector,"revision":revision,"bundle":draft.bundle,"context":context})
            }
            None => {
                json!({"op": "create", "requestId": id, "bundle": draft.bundle, "context": context})
            }
        },
    )?;
    let artifact = created["id"]
        .as_str()
        .ok_or("Registration failed.")?
        .to_owned();
    if let Some(account) = account {
        bind(root, &draft.org, &artifact, base_url, account)?;
    }
    db.execute(
        "UPDATE connector_drafts SET state='registered',artifact=? WHERE id=? AND state='draft'",
        params![artifact, id],
    )
    .map_err(error)?;
    view(root, id, &load(&db, id)?)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct ConnectorDraftAccount {
    id: Option<String>,
    name: Option<String>,
    service: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct ConnectorChanges {
    name: String,
    origin: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectorDraftReply {
    id: String,
    bundle: Bundle,
    requires_auth: bool,
    origin: String,
    accounts: Vec<ConnectorDraftAccount>,
    state: String,
    context: crate::artifacts::ArtifactContext,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    engine: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    changes: Option<ConnectorChanges>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    template: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    region: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    auth_hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    artifact_id: Option<String>,
}

#[tauri::command]
pub async fn connector_draft_review(
    root: tauri::State<'_, ProfileRoot>,
    id: String,
) -> std::result::Result<ConnectorDraftReply, String> {
    let path = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || review(&path, &id))
        .await
        .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(error)
}

#[tauri::command]
pub async fn connector_draft_decide(
    root: tauri::State<'_, ProfileRoot>,
    id: String,
    decision: String,
    account: Option<String>,
    context: Value,
) -> std::result::Result<ConnectorDraftReply, String> {
    let path = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || {
        decide(&path, &id, &decision, account.as_deref(), &context)
    })
    .await
    .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(error)
}

#[cfg(test)]
#[path = "connector_drafts_tests.rs"]
mod tests;
