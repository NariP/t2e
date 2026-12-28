pub(crate) mod alerts;
mod analysis;
mod calendar;
pub mod collector;
pub mod model;
mod wire;
pub use wire::InboxResponse;
#[cfg(test)]
mod tests;

use crate::{artifacts, profile::ProfileRoot, workspace};
use model::{Action, Result, Source};
use serde_json::{json, Value};
use std::path::Path;
use tauri::State;
use uuid::Uuid;

pub(crate) fn database(root: &Path) -> Result<rusqlite::Connection> {
    workspace::model::database(root)
}
pub(crate) fn provider_service(provider: &str) -> Option<&str> {
    if let Some(format) = artifacts::services::inbox_service(provider) {
        return Some(format);
    }
    match provider {
        "googleGmail" => Some("gmail"),
        "googleCalendar" => Some("calendar"),
        "slack" | "telegram" => Some(provider),
        _ => None,
    }
}

fn validate_connector(root: &Path, org: &str, src: &Source) -> Result<Value> {
    let entry = artifacts::handle(
        root,
        json!({"op":"get","id":src.connector,"context":{"organization":org}}),
    )?;
    if entry["revision"].as_u64() != Some(src.revision) {
        return Err("Source connector changed. Reconnect it.".into());
    }
    let manifest = &entry["bundle"]["manifest"];
    let format = manifest["service"]
        .as_str()
        .or_else(|| manifest["provider"].as_str())
        .map(|provider| {
            provider_service(provider).ok_or("This connector does not provide notifications")
        })
        .transpose()?;
    if format.is_some_and(|expected| expected != src.service)
        || (src.service == "calendar" && format != Some("calendar"))
    {
        return Err("The notification format does not match this service".into());
    }
    let actions = manifest["actions"].as_array().ok_or("Select a connector")?;
    if !actions
        .iter()
        .any(|a| a["id"] == src.read_action && a["operation"] == "read")
    {
        return Err("Select a read action for notification sync".into());
    }
    if let Some(action) = &src.reply_action {
        if !actions
            .iter()
            .any(|a| a["id"] == *action && a["operation"] == "create")
        {
            return Err("Select a create action for replies".into());
        }
    }
    Ok(manifest.clone())
}
#[tauri::command(async)]
pub fn inbox_action(root: State<ProfileRoot>, request: Action) -> Result<InboxResponse> {
    let decode = wire::response_for(&request);
    decode(act(&root, request)?)
}
pub fn act(root: &ProfileRoot, request: Action) -> Result<Value> {
    if let Action::SaveSource {
        organization,
        source,
    } = &request
    {
        let manifest = validate_connector(&root.0, organization, source)?;
        let auth = manifest["requiresAuth"].as_bool().unwrap_or(false);
        if auth || source.account.is_some() {
            let settings = root
                .read("organizations")
                .map_err(|e| e.to_string())?
                .unwrap_or(Value::Null);
            let origin = url::Url::parse(
                manifest["baseUrl"]
                    .as_str()
                    .ok_or("Connector endpoint is missing")?,
            )
            .map_err(|_| "Invalid connector URL")?;
            crate::organizations::connector::authorize_reference(
                &settings,
                organization,
                &source.connector,
                &origin,
                source.account.as_deref(),
                auth,
            )?;
        }
    }
    model::dispatch(&mut database(&root.0)?, request)
}
pub fn sync_with(
    root: &ProfileRoot,
    org: &str,
    id: &str,
    send: impl FnMut(Value) -> Result<Value>,
) -> Result<usize> {
    let count = collect_source(root, org, id, send)?;
    analysis::schedule(root);
    Ok(count)
}

fn collect_source(
    root: &ProfileRoot,
    org: &str,
    id: &str,
    mut send: impl FnMut(Value) -> Result<Value>,
) -> Result<usize> {
    let mut db = database(&root.0)?;
    let src = model::source(&db, org, id)?;
    let _sync = collector::source_lock(&root.0, id)?;
    if db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM inbox_sources WHERE id=? AND paused=1)",
            [id],
            |r| r.get::<_, bool>(0),
        )
        .map_err(|e| e.to_string())?
    {
        return Err("This collection source is paused.".into());
    }
    collector::checked(&db, id, chrono::Utc::now().timestamp())?;
    let zone = crate::clock::user_zone(&root.0);
    let requested_day = crate::clock::today(&root.0);
    let snapshot = (|| {
        let manifest = validate_connector(&root.0, org, &src)?;
        let input = match (manifest["provider"].as_str(), src.service.as_str()) {
            (_, kind)
                if artifacts::services::notification(kind).is_some_and(|s| s.asks_target()) =>
            {
                Some(json!({"target":src.target}))
            }
            (Some("googleCalendar"), "calendar") => Some(calendar::bounds(requested_day, zone)?),
            (Some(_), "slack" | "telegram") => Some(json!({"target":src.target})),
            _ => None,
        };
        let call = model::connector_call(
            org,
            &src,
            &src.read_action,
            &Uuid::new_v4().to_string(),
            input,
        );
        let response = send(call)?;
        let count = model::ingest_on(&mut db, org, id, &response, requested_day)?;
        Ok::<_, String>(count)
    })();
    let count = match snapshot {
        Ok(result) => result,
        Err(err) => {
            if src.service == "calendar" {
                calendar::status(&db, id, requested_day, false)?;
            }
            return Err(err);
        }
    };
    Ok(count)
}
pub fn reply_with(
    root: &ProfileRoot,
    org: &str,
    ticket: &str,
    send: impl FnOnce(Value) -> Result<Value>,
) -> Result<()> {
    let mut db = database(&root.0)?;
    model::submit_reply(&mut db, org, ticket, send)
}
#[tauri::command(async)]
pub fn inbox_sync(root: State<ProfileRoot>, organization: String, id: String) -> Result<usize> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Live notification sync is disabled for an isolated profile".into());
    }
    sync_with(&root, &organization, &id, |call| {
        artifacts::run_local_action(&root, call)
    })
}
#[tauri::command(async)]
pub fn inbox_reply(root: State<ProfileRoot>, organization: String, ticket: String) -> Result<()> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Live notification sending is disabled for an isolated profile".into());
    }
    reply_with(&root, &organization, &ticket, |call| {
        artifacts::run_local_action(&root, call)
    })
}
