use super::{error, Context, Result, Scope};
use crate::artifacts::manifest::{Bundle, Content};
use crate::profile::ProfileRoot;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS connector_drafts(id TEXT PRIMARY KEY,thread TEXT NOT NULL,org TEXT NOT NULL,project TEXT,bundle TEXT NOT NULL,template TEXT,region TEXT,hint TEXT,state TEXT NOT NULL DEFAULT 'draft',artifact TEXT,created INTEGER NOT NULL DEFAULT(unixepoch()))";

fn organization(scope: &Scope, args: &Value) -> Result<String> {
    if scope.org.is_empty() {
        args["org"]
            .as_str()
            .filter(|o| !o.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| "Choose the account tag (org) for this connector.".into())
    } else {
        Ok(scope.org.clone())
    }
}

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
                entry
            })
            .collect();
        return Ok(json!({"templates": templates}));
    }
    let org = organization(scope, args)?;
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
    let Content::Connector { actions, .. } = &bundle.manifest.content else {
        return Err("A connector draft must declare a connector.".into());
    };
    let summary: Vec<Value> = actions
        .iter()
        .map(|a| json!({"id": a.id, "title": a.title, "operation": a.operation}))
        .collect();
    ctx.db.execute_batch(SCHEMA).map_err(error)?;
    let id = uuid::Uuid::new_v4().to_string();
    ctx.db
        .execute(
            "INSERT INTO connector_drafts(id,thread,org,project,bundle,template,region,hint) VALUES(?,?,?,?,?,?,?,?)",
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
    Ok(json!({
        "draft": {"id": id, "name": bundle.manifest.name, "actions": summary},
        "show": format!("```t2e-connector-draft\n{}\n```", json!({"id": id})),
        "instruction": "Put the show block in your reply exactly as given. Nothing is registered until the user presses Register on that card; do not say it is connected.",
    }))
}

struct Draft {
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
    db.execute_batch(SCHEMA).map_err(error)?;
    let row: Option<DraftRow> = db
        .query_row(
            "SELECT org,project,bundle,template,region,hint,state,artifact FROM connector_drafts WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
        )
        .optional()
        .map_err(error)?;
    let (org, project, bundle, template, region, hint, state, artifact) =
        row.ok_or("Connector draft not found.")?;
    Ok(Draft {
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
    let requires_auth = matches!(
        &draft.bundle.manifest.content,
        Content::Connector {
            requires_auth: true,
            ..
        }
    );
    let mut out = json!({
        "id": id,
        "bundle": draft.bundle,
        "requiresAuth": requires_auth,
        "accounts": accounts(root, &draft.org)?,
        "state": draft.state,
        "context": {"organization": draft.org, "project": draft.project},
    });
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
    let origin = url::Url::parse(base_url)
        .map_err(|_| "Invalid connector base URL")?
        .origin()
        .ascii_serialization();
    let mut bindings: Vec<Value> = settings["connectorBindings"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|b| !(b["connectorId"] == artifact && b["organization"] == org))
        .collect();
    bindings.push(json!({"connectorId": artifact, "organization": org, "origin": origin, "service": service, "keyId": account}));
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
    if context["organization"] != draft.org.as_str()
        || context["project"].as_str() != draft.project.as_deref()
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
    let created = crate::artifacts::handle(
        root,
        json!({"op": "create", "requestId": id, "bundle": draft.bundle, "context": {"organization": draft.org, "project": draft.project}}),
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

#[tauri::command]
pub async fn connector_draft_review(
    root: tauri::State<'_, ProfileRoot>,
    id: String,
) -> std::result::Result<Value, String> {
    let path = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || review(&path, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn connector_draft_decide(
    root: tauri::State<'_, ProfileRoot>,
    id: String,
    decision: String,
    account: Option<String>,
    context: Value,
) -> std::result::Result<Value, String> {
    let path = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        decide(&path, &id, &decision, account.as_deref(), &context)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
#[path = "connector_drafts_tests.rs"]
mod tests;
