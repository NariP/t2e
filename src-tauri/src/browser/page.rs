use super::{scope, tab_label, web_url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use uuid::Uuid;
#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Receipts {},
    Link { started: f64, target: String },
    Button { started: f64, label: String },
    ChooseFile { started: f64 },
    Publish { started: f64, ticket: Uuid },
    Inspect {},
    Scroll { started: f64, direction: Direction },
    Search { started: f64, text: String },
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Up,
    Down,
}
#[tauri::command]
pub async fn browser_page(
    app: AppHandle,
    org: String,
    tab: Uuid,
    url: String,
    action: Action,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let expected = web_url(&url)?;
        if expected.scheme() != "https" {
            return Err("Open an HTTPS page".into());
        }
        let view = app
            .get_webview(&tab_label(scope(&app, &org)?, tab))
            .ok_or("Open the organization tab")?;
        if view.url().map_err(|_| "Page unavailable")? != expected {
            return Err("Review the current address".into());
        }
        if matches!(&action,Action::Search{text,..} if text.len()>1024) {
            return Err("Search text exceeds limit".into());
        }
        if matches!(action, Action::Receipts {}) {
            let db =
                crate::workspace::model::database(&app.state::<crate::profile::ProfileRoot>().0)?;
            return receipts(&db, &org);
        }
        let ticket = match &action {
            Action::Publish { ticket, .. } => Some(*ticket),
            _ => None,
        };
        let destination = match &action {
            Action::Link { target, .. } => {
                let next = web_url(target)?;
                if next.origin() != expected.origin() || target.len() > 1024 {
                    return Err("Choose a reviewed link on this site.".into());
                }
                Some(next)
            }
            _ => None,
        };
        let mut call = serde_json::to_value(action).map_err(|_| "Invalid page action")?;
        call["url"] = json!(expected.as_str());
        let perform = || {
            super::isolated::evaluate(
                &view,
                include_str!("../../../integrations/chrome-extension/page-actions.mjs"),
                call.to_string(),
            )
        };
        if let Some(url) = destination {
            let verified = perform()?;
            if verified["href"].as_str() != Some(url.as_str())
                || view.url().map_err(|_| "Page unavailable")? != expected
            {
                return Err("Review the current address.".into());
            }
            view.navigate(url).map_err(|e| e.to_string())?;
            return Ok(json!({"ok":true}));
        }
        match ticket {
            Some(ticket) => publish(
                &crate::workspace::model::database(&app.state::<crate::profile::ProfileRoot>().0)?,
                &org,
                ticket,
                &expected.origin().ascii_serialization(),
                perform,
            ),
            None => perform(),
        }
    })
    .await
    .map_err(|_| "Page action failed")?
}

fn table(db: &rusqlite::Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS browser_publications(ticket TEXT PRIMARY KEY,org TEXT NOT NULL,origin TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL DEFAULT(unixepoch()));CREATE INDEX IF NOT EXISTS browser_pub_org ON browser_publications(org,created)").map_err(|e|e.to_string())
}
pub(super) fn receipts(db: &rusqlite::Connection, org: &str) -> Result<Value, String> {
    table(db)?;
    let mut q=db.prepare("SELECT origin,state,created FROM browser_publications WHERE org=? ORDER BY created DESC,rowid DESC LIMIT 30").map_err(|e|e.to_string())?;
    let list=q.query_map([org],|r|Ok(json!({"origin":r.get::<_,String>(0)?,"state":r.get::<_,String>(1)?,"at":r.get::<_,i64>(2)?}))).map_err(|e|e.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|e|e.to_string())?;
    Ok(json!(list))
}
pub(super) fn publish(
    db: &rusqlite::Connection,
    org: &str,
    ticket: Uuid,
    origin: &str,
    send: impl FnOnce() -> Result<Value, String>,
) -> Result<Value, String> {
    use rusqlite::{params, OptionalExtension};
    table(db)?;
    let id = ticket.to_string();
    db.execute(
        "DELETE FROM browser_publications WHERE created<unixepoch()-2592000",
        [],
    )
    .map_err(|e| e.to_string())?;
    let reserved=db.execute("INSERT OR IGNORE INTO browser_publications(ticket,org,origin,state)VALUES(?,?,?,'uncertain')",params![id,org,origin]).map_err(|e|e.to_string())?;
    if reserved == 1 && send().is_ok_and(|v| v["submitted"] == true) {
        db.execute(
            "UPDATE browser_publications SET state='dispatched' WHERE ticket=?",
            [&id],
        )
        .map_err(|e| e.to_string())?;
    }
    let state: String = db
        .query_row(
            "SELECT state FROM browser_publications WHERE ticket=? AND org=? AND origin=?",
            params![id, org, origin],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or("Receipt is unavailable")?;
    Ok(json!({"state":state}))
}
