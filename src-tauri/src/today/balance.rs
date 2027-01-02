use super::{database, err, Result};
use crate::profile::ProfileRoot;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;
#[cfg(test)]
#[path = "balance_tests.rs"]
mod tests;
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Binding {
    connector: Uuid,
    revision: u64,
    action: String,
    account: Option<String>,
    pointer: String,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    List,
    Record {
        service: String,
        value: String,
        unit: String,
    },
    Connect {
        service: String,
        binding: Binding,
    },
    Refresh {
        service: String,
    },
    Disconnect {
        service: String,
    },
}
fn number(input: &str) -> Result<&str> {
    let value = input.trim();
    if value.len() > 48
        || value.is_empty()
        || !value.parse::<f64>().is_ok_and(f64::is_finite)
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'+' | b'e' | b'E'))
    {
        return Err("Choose a finite numeric balance.".into());
    }
    Ok(value)
}
fn list(db: &Connection, org: &str) -> Result<Value> {
    let mut q=db.prepare("SELECT b.service,b.value,b.unit,s.config FROM today_balances b LEFT JOIN balance_sources s USING(org,service) WHERE b.org=? ORDER BY b.service").map_err(err)?;
    let mut out = vec![];
    let rows = q
        .query_map([org], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(err)?;
    for row in rows {
        let (service, value, unit, binding) = row.map_err(err)?;
        out.push(json!({"service":service,"value":value,"unit":unit,"binding":binding.map(|b|serde_json::from_str::<Binding>(&b)).transpose().map_err(err)?}));
    }
    Ok(Value::Array(out))
}
fn edit(db: &mut Connection, org: &str, action: Action) -> Result<Value> {
    match action {
        Action::Record {
            service,
            value,
            unit,
        } => {
            let service = service.trim();
            let unit = unit.trim();
            if service.is_empty()
                || service.chars().count() > 100
                || unit.is_empty()
                || unit.len() > 24
                || !unit.chars().all(|c| c.is_alphanumeric() || c == ' ')
            {
                return Err("Choose a service and currency or unit.".into());
            }
            db.execute("INSERT INTO today_balances(org,service,value,unit) VALUES(?,?,?,?) ON CONFLICT(org,service) DO UPDATE SET value=excluded.value,unit=excluded.unit",params![org,service,number(&value)?,unit]).map_err(err)?;
        }
        Action::Disconnect { service } => {
            db.execute(
                "DELETE FROM balance_sources WHERE org=? AND service=?",
                params![org, service],
            )
            .map_err(err)?;
        }
        Action::List => (),
        _ => return Err("Unsupported balance change.".into()),
    }
    list(db, org)
}
fn verify(root: &ProfileRoot, org: &str, b: &Binding) -> Result<()> {
    if (!b.pointer.is_empty() && !b.pointer.starts_with('/')) || b.pointer.len() > 250 {
        return Err("Enter a JSON pointer, such as /balance.".into());
    }
    let row = crate::artifacts::handle(
        &root.0,
        json!({"op":"get","id":b.connector,"context":{"organization":org}}),
    )?;
    if row["revision"].as_u64() != Some(b.revision) {
        return Err("The connector changed. Review and reconnect it.".into());
    }
    let m = &row["bundle"]["manifest"];
    if m["kind"] != "connector"
        || !m["actions"].as_array().is_some_and(|aa| {
            aa.iter()
                .any(|a| a["id"] == b.action && a["operation"] == "read")
        })
    {
        return Err("Choose a read action on this connector.".into());
    }
    Ok(())
}
fn bind(root: &ProfileRoot, db: &Connection, org: &str, service: &str, b: &Binding) -> Result<()> {
    verify(root, org, b)?;
    db.execute("INSERT INTO balance_sources(org,service,config) VALUES(?,?,?) ON CONFLICT(org,service) DO UPDATE SET config=excluded.config",params![org,service,serde_json::to_string(b).map_err(err)?]).map_err(|_|"Save the service balance before connecting its source.")?;
    Ok(())
}
fn refresh(
    root: &ProfileRoot,
    db: &mut Connection,
    org: &str,
    service: &str,
    send: impl FnOnce(Value) -> Result<Value>,
) -> Result<Value> {
    let raw: String = db
        .query_row(
            "SELECT config FROM balance_sources WHERE org=? AND service=?",
            params![org, service],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .ok_or("No read connector linked to this balance.")?;
    let b: Binding = serde_json::from_str(&raw).map_err(err)?;
    verify(root, org, &b)?;
    let response = send(
        json!({"id":b.connector,"revision":b.revision,"action":b.action,"account":b.account,"requestId":Uuid::new_v4(),"context":{"organization":org},"mode":"ask","confirmed":true}),
    )?;
    let item = response
        .pointer(&b.pointer)
        .ok_or("The connector response does not contain the selected amount.")?;
    let value = match item {
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        _ => return Err("The selected amount must be numeric.".into()),
    };
    let n=db.execute("UPDATE today_balances SET value=?1 WHERE org=?2 AND service=?3 AND EXISTS(SELECT 1 FROM balance_sources s WHERE s.org=?2 AND s.service=?3 AND s.config=?4)",params![number(&value)?,org,service,raw]).map_err(err)?;
    if n != 1 {
        return Err("The connection changed while reading its balance.".into());
    }
    list(db, org)
}
pub fn run(
    root: &ProfileRoot,
    org: &str,
    action: Action,
    send: impl FnOnce(Value) -> Result<Value>,
) -> Result<Value> {
    if org.trim().is_empty() {
        return Err("Choose an organization.".into());
    }
    let mut db = database(&root.0)?;
    match action {
        Action::Connect { service, binding } => {
            bind(root, &db, org, &service, &binding)?;
            list(&db, org)
        }
        Action::Refresh { service } => refresh(root, &mut db, org, &service, send),
        other => edit(&mut db, org, other),
    }
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ServiceBalance {
    service: String,
    value: String,
    unit: String,
    binding: Option<Binding>,
}

#[tauri::command(async)]
pub fn usage_balances(
    root: State<ProfileRoot>,
    organization: String,
    action: Action,
) -> Result<Vec<ServiceBalance>> {
    let reply = run(&root, &organization, action, |call| {
        if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
            return Err("Online balances are disabled in isolated profiles.".into());
        }
        crate::artifacts::run_local_action(&root, call)
    })?;
    serde_json::from_value(reply).map_err(err)
}
