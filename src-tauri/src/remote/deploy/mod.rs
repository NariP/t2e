use super::store;
use crate::{
    artifacts, organizations::connector::authorize_reference, profile::ProfileRoot,
    workspace::model::database,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use tauri::State;
use uuid::Uuid;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Choice {
    connector: Uuid,
    revision: u64,
    account: String,
    account_label: String,
    repository: String,
    run_id: String,
    environment: u64,
}
fn repo(base: &str, path: &str) -> Option<String> {
    let parts = path.strip_prefix('/')?.split('/').collect::<Vec<_>>();
    if base != "https://api.github.com"
        || parts.len() != 4
        || parts[0] != "repos"
        || parts[3] != "actions"
    {
        return None;
    }
    if !parts[1..3].iter().all(|s| {
        !s.is_empty()
            && s.len() <= 100
            && s.as_bytes()[0].is_ascii_alphanumeric()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
    }) {
        return None;
    }
    Some(format!("{}/{}", parts[1], parts[2]))
}
pub(super) fn require(root: &Path) -> Result<()> {
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../../addons/deployment-dashboard/artifact.json"
    ))
    .map_err(err)?;
    let panel: Value = serde_json::from_str(include_str!(
        "../../../../addons/deployment-dashboard/panels/deployments.json"
    ))
    .map_err(err)?;
    artifacts::require_installed(
        root,
        &json!({"manifest":manifest,"files":{"panels/deployments.json":panel}}),
        "Deployment dashboard",
    )
}
fn check(root: &ProfileRoot, org: &str, choice: &Choice) -> Result<()> {
    require(&root.0)?;
    let entry = artifacts::handle(
        &root.0,
        json!({"op":"get","id":choice.connector,"context":{"organization":org}}),
    )?;
    let m = &entry["bundle"]["manifest"];
    if entry["revision"] != choice.revision
        || m["kind"] != "connector"
        || m["provider"] != "deployment"
        || m["requiresAuth"] != true
    {
        return Err("Review the connected deployment integration again".into());
    }
    let base = m["baseUrl"].as_str().ok_or("Missing service")?;
    let action = m["actions"]
        .as_array()
        .and_then(|v| {
            v.iter()
                .find(|a| a["id"] == "approve-environment" && a["operation"] == "create")
        })
        .ok_or("Missing environment approval action")?;
    let path = action["path"].as_str().ok_or("Missing repository")?;
    if repo(base, path).as_deref() != Some(&choice.repository) {
        return Err("Deployment repository changed".into());
    }
    let settings = root
        .read("organizations")
        .map_err(err)?
        .ok_or("Choose a connected account")?;
    let url = url::Url::parse(base)
        .and_then(|url| url.join(path))
        .map_err(err)?;
    authorize_reference(
        &settings,
        org,
        &choice.connector.to_string(),
        &url,
        Some(&choice.account),
        true,
    )?
    .ok_or("Deployment account is disconnected")?;
    Ok(())
}
fn schema(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS remote_deployments(id TEXT PRIMARY KEY,device TEXT NOT NULL REFERENCES remote_devices(id) ON DELETE CASCADE,org TEXT NOT NULL,plan TEXT NOT NULL,version TEXT NOT NULL,expires INTEGER NOT NULL,state TEXT NOT NULL); CREATE INDEX IF NOT EXISTS remote_deployments_device ON remote_deployments(device,expires)").map_err(err)
}
fn issue(
    db: &mut Connection,
    org: &str,
    device: &str,
    choice: &Choice,
    commit: &str,
    now: i64,
) -> Result<Uuid> {
    if commit.len() != 40
        || !commit.bytes().all(|b| b.is_ascii_hexdigit())
        || choice
            .run_id
            .parse::<u64>()
            .ok()
            .filter(|v| *v > 0)
            .is_none()
        || choice.environment == 0
    {
        return Err("Choose a waiting run and environment with an immutable commit".into());
    }
    schema(db)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let scope: Option<String> = tx
        .query_row(
            "SELECT org FROM remote_devices WHERE id=? AND writable=1 AND expires>?",
            params![device, now],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    if !scope.is_some_and(|raw| store::allows(&tx, &raw, org)) {
        return Err("Choose an active writable device belonging to this organization".into());
    }
    tx.execute(
        "DELETE FROM remote_deployments WHERE expires<?",
        [now - 86400 * 7],
    )
    .map_err(err)?;
    let plan = serde_json::to_string(choice).map_err(err)?;
    let previous: Option<String> = tx
        .query_row(
            "SELECT id FROM remote_deployments WHERE device=?1 AND plan=?2 AND version=?3
         AND expires>?4 AND org=?5 AND state='pending' LIMIT 1",
            params![device, plan, commit, now, org],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let id = if let Some(old) = previous {
        Uuid::parse_str(&old).map_err(err)?
    } else {
        let id = Uuid::new_v4();
        tx.execute(
            "INSERT INTO remote_deployments VALUES(?,?,?,?,?,?,'pending')",
            params![id.to_string(), device, org, plan, commit, now + 300],
        )
        .map_err(err)?;
        id
    };
    tx.commit().map_err(err)?;
    Ok(id)
}
pub(super) fn tickets(db: &Connection, token: &str, now: i64) -> Result<Value> {
    schema(db)?;
    let mut stmt = db
        .prepare(
            "SELECT d.id,d.plan,d.version,d.state,d.expires,d.org,p.org
         FROM remote_deployments d JOIN remote_devices p ON d.device=p.id
         WHERE p.digest=?1 AND p.writable=1 AND p.expires>?2
         AND (d.state<>'pending' OR d.expires>?2) ORDER BY d.rowid DESC",
        )
        .map_err(err)?;
    let mut items = Vec::new();
    let mut allowed = None;
    let mut rows = stmt.query(params![store::hash(token), now]).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        let org: String = row.get(5).map_err(err)?;
        let scope = row.get_ref(6).map_err(err)?.as_str().map_err(err)?;
        if !allowed
            .get_or_insert_with(|| store::visible_orgs(db, scope))
            .contains(&org)
        {
            continue;
        }
        let plan: Choice =
            serde_json::from_str(&row.get::<_, String>(1).map_err(err)?).map_err(err)?;
        items.push(json!({"organization":org,"id":row.get::<_,String>(0).map_err(err)?,"repository":plan.repository,"account":plan.account_label,"run":plan.run_id,"environment":plan.environment,"commit":row.get::<_,String>(2).map_err(err)?,"state":row.get::<_,String>(3).map_err(err)?,"expires":row.get::<_,i64>(4).map_err(err)?}));
        if items.len() == 40 {
            break;
        }
    }
    Ok(json!(items))
}
fn confirm(
    db: &mut Connection,
    token: &str,
    id: Uuid,
    approved: bool,
    now: i64,
    verify: impl FnOnce((&str, &Choice)) -> Result<()>,
    send: impl FnOnce(Value) -> Result<Value>,
) -> Result<Value> {
    if token.len() != 64 {
        return Err("Device disconnected".into());
    }
    schema(db)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let (org,raw,version,expires,state,scope):(String,String,String,i64,String,String)=tx.query_row(
        "SELECT d.org,d.plan,d.version,d.expires,d.state,p.org FROM remote_deployments d
        JOIN remote_devices p ON d.device=p.id WHERE d.id=? AND p.digest=? AND p.writable=1 AND p.expires>?",
        params![id.to_string(),store::hash(token),now],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)))
        .optional().map_err(err)?.ok_or("Deployment ticket unavailable on this device")?;
    if !store::allows(&tx, &scope, &org) {
        return Err("Deployment ticket unavailable on this device".into());
    }
    if state != "pending" {
        return Ok(json!({"state":state}));
    }
    if expires <= now {
        return Err("Deployment ticket has expired".into());
    }
    let plan: Choice = serde_json::from_str(&raw).map_err(err)?;
    if approved {
        verify((&org, &plan))?;
    }
    let phase = if approved { "sending" } else { "denied" };
    tx.execute(
        "UPDATE remote_deployments SET state=? WHERE id=? AND state='pending'",
        params![phase, id.to_string()],
    )
    .map_err(err)?;
    tx.execute(
        "UPDATE remote_devices SET expires=? WHERE digest=?",
        params![now + store::TTL, store::hash(token)],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    if !approved {
        return Ok(json!({"state":"denied"}));
    }
    let outcome = send(
        json!({"id":plan.connector,"revision":plan.revision,"action":"approve-environment","requestId":id,"context":{"organization":org},"mode":"ask","confirmed":true,"account":plan.account,"body":{"id":plan.run_id,"version":version,"environment":plan.environment}}),
    );
    let state = if outcome.is_ok() {
        "succeeded"
    } else {
        "unconfirmed"
    };
    db.execute(
        "UPDATE remote_deployments SET state=? WHERE id=? AND state='sending'",
        params![state, id.to_string()],
    )
    .map_err(err)?;
    Ok(json!({"state":state}))
}
pub(super) fn resolve(root: &Path, token: &str, id: Uuid, approved: bool) -> Result<Value> {
    let root = ProfileRoot(root.to_owned());
    let mut db = database(&root.0)?;
    confirm(
        &mut db,
        token,
        id,
        approved,
        store::unix_now(),
        |(org, plan)| check(&root, org, plan),
        |call| artifacts::run_local_action(&root, call),
    )
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    org: String,
    device: String,
    connector_id: Uuid,
    revision: u64,
    account: String,
    run_id: String,
    version: String,
    environment: u64,
}
#[tauri::command]
pub async fn remote_deployment_ticket(
    profile: State<'_, ProfileRoot>,
    remote: State<'_, super::Remote>,
    request: Request,
) -> Result<Uuid> {
    if remote
        .0
        .lock()
        .map_err(|_| "Remote service unavailable")?
        .is_none()
    {
        return Err("Enable private remote access first".into());
    }
    let root = ProfileRoot(profile.0.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let entry = artifacts::handle(
            &root.0,
            json!({"op":"get","id":request.connector_id,"context":{"organization":request.org}}),
        )?;
        let m = &entry["bundle"]["manifest"];
        let action = m["actions"]
            .as_array()
            .and_then(|v| v.iter().find(|a| a["id"] == "approve-environment"))
            .ok_or("Choose a deployment approval connector")?;
        let repository = repo(
            m["baseUrl"].as_str().unwrap_or_default(),
            action["path"].as_str().unwrap_or_default(),
        )
        .ok_or("Choose GitHub Actions")?;
        let settings = root
            .read("organizations")
            .map_err(err)?
            .ok_or("Choose a connected account")?;
        let label = settings["accounts"]
            .as_array()
            .and_then(|v| v.iter().find(|a| a["id"] == request.account))
            .and_then(|a| a["label"].as_str())
            .ok_or("Choose an account")?
            .to_owned();
        let choice = Choice {
            connector: request.connector_id,
            revision: request.revision,
            account: request.account,
            account_label: label,
            repository,
            run_id: request.run_id,
            environment: request.environment,
        };
        check(&root, &request.org, &choice)?;
        issue(
            &mut database(&root.0)?,
            &request.org,
            &request.device,
            &choice,
            &request.version,
            store::unix_now(),
        )
    })
    .await
    .map_err(err)?
}
#[cfg(test)]
mod tests;
