use super::{error, Context, Result, Scope};
use crate::artifacts::manifest::Bundle;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

const KINDS: [&str; 3] = ["addon", "workflow", "script"];

fn context(org: &str, project: Option<&str>) -> Value {
    json!({"org": org, "projectId": project})
}

fn editable(root: &Path, context: &Value) -> Result<Vec<Value>> {
    let listed = crate::artifacts::handle(root, json!({"op":"list","context":context}))?;
    Ok(listed
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| {
            item["origin"].is_null()
                && KINDS
                    .iter()
                    .any(|k| item["bundle"]["manifest"]["kind"] == *k)
        })
        .cloned()
        .collect())
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let org = super::organization(ctx.root, scope, args)?;
    let project = scope.project.then(|| scope.space.clone());
    let here = context(&org, project.as_deref());
    if args.get("manifest").is_none() {
        if args.get("artifactId").is_some() {
            return Err("Give the full revised manifest and files with artifactId.".into());
        }
        let packages: Vec<Value> = editable(ctx.root, &here)?
            .iter()
            .map(|item| {
                json!({
                    "artifactId": item["id"],
                    "name": item["bundle"]["manifest"]["name"],
                    "kind": item["bundle"]["manifest"]["kind"],
                    "revision": item["revision"],
                })
            })
            .collect();
        return Ok(json!({ "packages": packages }));
    }
    let mut bundle: Bundle = serde_json::from_value(
        json!({"manifest": args["manifest"], "files": args.get("files").cloned().unwrap_or_else(|| json!({}))}),
    )
    .map_err(|e| format!("Invalid package definition: {e}"))?;
    let kind = bundle.manifest.folder();
    if kind == "connectors" {
        return Err("Make connectors with connector_draft.".into());
    }
    let base = match args["artifactId"].as_str() {
        Some(id) => {
            let item = editable(ctx.root, &here)?
                .into_iter()
                .find(|item| item["id"] == id)
                .ok_or("That package is not an original you can change in this conversation.")?;
            let manifest = &item["bundle"]["manifest"];
            if manifest["kind"] != args["manifest"]["kind"] {
                return Err("A revision must keep the package kind.".into());
            }
            bundle.manifest.package_id = manifest["packageId"].as_str().unwrap_or("").to_owned();
            Some((
                id.to_owned(),
                item["revision"].as_i64().unwrap_or(0),
                manifest["name"].as_str().unwrap_or("").to_owned(),
            ))
        }
        None => None,
    };
    bundle.validate()?;
    let id = uuid::Uuid::new_v4().to_string();
    ctx.db
        .execute(
            "INSERT INTO addon_drafts(id,thread_id,org,project_id,bundle,base,base_revision,base_name) VALUES(?,?,?,?,?,?,?,?)",
            params![
                id,
                ctx.thread,
                org,
                project,
                serde_json::to_string(&bundle).map_err(error)?,
                base.as_ref().map(|b| &b.0),
                base.as_ref().map(|b| b.1),
                base.as_ref().map(|b| &b.2),
            ],
        )
        .map_err(error)?;
    let mut draft = json!({
        "id": id,
        "name": bundle.manifest.name,
        "kind": args["manifest"]["kind"],
        "files": bundle.files.keys().collect::<Vec<_>>(),
    });
    if let Some((artifact, revision, name)) = &base {
        draft["base"] = json!({"artifactId": artifact, "revision": revision, "name": name});
    }
    Ok(json!({
        "draft": draft,
        "show": format!("```t2e-addon-draft\n{}\n```", json!({"id": id})),
        "instruction": "Put the show block in your reply exactly as given. Nothing is saved until the user presses Save on that card; do not say it is saved or installed.",
    }))
}

struct Draft {
    org: String,
    project: Option<String>,
    bundle: Bundle,
    base: Option<(String, i64, String)>,
    state: String,
    artifact: Option<String>,
}

type DraftRow = (
    String,
    Option<String>,
    String,
    Option<String>,
    Option<i64>,
    Option<String>,
    String,
    Option<String>,
);

fn load(db: &Connection, id: &str) -> Result<Draft> {
    let row: Option<DraftRow> = db
        .query_row(
            "SELECT org,project_id AS project,bundle,base,base_revision,base_name,state,artifact FROM addon_drafts WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
        )
        .optional()
        .map_err(error)?;
    let (org, project, bundle, base, revision, name, state, artifact) =
        row.ok_or("Package draft not found.")?;
    Ok(Draft {
        org,
        project,
        bundle: serde_json::from_str(&bundle).map_err(error)?,
        base: base.map(|b| (b, revision.unwrap_or(0), name.unwrap_or_default())),
        state,
        artifact,
    })
}

fn current(root: &Path, draft: &Draft, artifact: &str) -> Option<Value> {
    crate::artifacts::handle(
        root,
        json!({"op":"get","id":artifact,"context":context(&draft.org, draft.project.as_deref())}),
    )
    .ok()
}

fn view(root: &Path, id: &str, draft: &Draft) -> Result<Value> {
    let mut out = json!({
        "id": id,
        "bundle": draft.bundle,
        "kind": serde_json::to_value(&draft.bundle.manifest).map_err(error)?["kind"],
        "state": draft.state,
        "context": context(&draft.org, draft.project.as_deref()),
    });
    if let Some((artifact, revision, name)) = &draft.base {
        out["base"] = json!({"artifactId": artifact, "revision": revision, "name": name});
        if draft.state == "draft" {
            if let Some(item) = current(root, draft, artifact) {
                out["previous"] = item["bundle"].clone();
            }
        }
    }
    if let Some(artifact) = &draft.artifact {
        out["artifactId"] = json!(artifact);
    }
    Ok(out)
}

pub fn review(root: &Path, id: &str) -> Result<Value> {
    let db = crate::workspace::model::database(root)?;
    view(root, id, &load(&db, id)?)
}

pub fn decide(root: &Path, id: &str, decision: &str, context: &Value) -> Result<Value> {
    let db = crate::workspace::model::database(root)?;
    let draft = load(&db, id)?;
    if !serde_json::from_value::<crate::artifacts::ArtifactContext>(context.clone())
        .is_ok_and(|scope| scope.matches_scope(&draft.org, draft.project.as_deref()))
    {
        return Err("Save this draft in the conversation's own organization.".into());
    }
    match (decision, draft.state.as_str()) {
        ("save", "saved") | ("discard", "discarded") => return view(root, id, &draft),
        ("save", "discarded") => return Err("This draft was discarded.".into()),
        ("discard", "saved") => return Err("This draft is already saved.".into()),
        ("discard", _) => {
            db.execute(
                "UPDATE addon_drafts SET state='discarded' WHERE id=? AND state='draft'",
                [id],
            )
            .map_err(error)?;
            return view(root, id, &load(&db, id)?);
        }
        ("save", _) => (),
        _ => return Err("Choose save or discard.".into()),
    }
    let here = self::context(&draft.org, draft.project.as_deref());
    let artifact = match &draft.base {
        Some((artifact, revision, _)) => {
            let language = crate::language::Language::read(root);
            let now = current(root, &draft, artifact).ok_or_else(|| {
                language.text(
                    "The original can no longer be found in this chat.",
                    "원본을 이 대화에서 더 이상 찾을 수 없어요.",
                )
            })?;
            if now["revision"].as_i64() != Some(*revision) {
                return Err(language
                    .text(
                        "The original changed in the meantime. Make the draft again from the latest original.",
                        "그사이 원본이 바뀌었어요. 최신 원본으로 초안을 다시 만들어 주세요.",
                    )
                    .into());
            }
            crate::artifacts::handle(
                root,
                json!({"op":"edit","id":artifact,"revision":revision,"bundle":draft.bundle,"context":here}),
            )?;
            artifact.clone()
        }
        None => crate::artifacts::handle(
            root,
            json!({"op":"create","requestId":id,"bundle":draft.bundle,"context":here}),
        )?["id"]
            .as_str()
            .ok_or("Saving failed.")?
            .to_owned(),
    };
    db.execute(
        "UPDATE addon_drafts SET state='saved',artifact=? WHERE id=? AND state='draft'",
        params![artifact, id],
    )
    .map_err(error)?;
    view(root, id, &load(&db, id)?)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AddonBase {
    artifact_id: String,
    revision: i64,
    name: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AddonDraftReply {
    id: String,
    bundle: Bundle,
    kind: String,
    state: String,
    context: crate::artifacts::ArtifactContext,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    base: Option<AddonBase>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    previous: Option<Bundle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    artifact_id: Option<String>,
}

#[tauri::command]
pub async fn addon_draft_review(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    id: String,
) -> std::result::Result<AddonDraftReply, String> {
    let path = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || review(&path, &id))
        .await
        .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(error)
}

#[tauri::command]
pub async fn addon_draft_decide(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    id: String,
    decision: String,
    context: Value,
) -> std::result::Result<AddonDraftReply, String> {
    let path = root.0.clone();
    let value =
        tauri::async_runtime::spawn_blocking(move || decide(&path, &id, &decision, &context))
            .await
            .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(error)
}

#[cfg(test)]
#[path = "addon_drafts_tests.rs"]
mod tests;
