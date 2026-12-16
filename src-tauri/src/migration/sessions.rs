use crate::workspace::{validate_model, Options};
use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

#[derive(Default)]
struct Session {
    updated: Option<DateTime<Utc>>,
    permission: Option<&'static str>,
    settings: Option<Value>,
    missing: Vec<&'static str>,
}

fn read(body: &Value) -> Session {
    let mut session = Session::default();
    if !body["updatedAt"].is_null() {
        session.updated = body["updatedAt"].as_str().and_then(|s| s.parse().ok());
        if session.updated.is_none() {
            session.missing.push("updatedAt");
        }
    }
    session.permission = match body["permissionMode"].as_str() {
        Some("ask") => Some("ask"),
        Some("guarded") => Some("risky"),
        Some("bypass") => Some("allow"),
        _ if body["permissionMode"].is_null() => None,
        _ => {
            session.missing.push("permissionMode");
            Some("ask")
        }
    };
    if serde_json::from_value::<crate::onboarding::RunnerId>(body["provider"].clone()).is_err() {
        for field in ["provider", "model", "effort"] {
            if !body[field].is_null() {
                session.missing.push(field);
            }
        }
        return session;
    }
    let model = match body["model"].as_str() {
        None if body["model"].is_null() => "",
        Some(model) if validate_model(model).is_ok() => model,
        _ => {
            session.missing.push("model");
            ""
        }
    };
    let mut settings = json!({"runner":body["provider"],"model":model,"effort":body["effort"]});
    if serde_json::from_value::<Options>(settings.clone()).is_err() {
        session.missing.push("effort");
        settings["effort"] = Value::Null;
    }
    session.settings = Some(settings);
    session
}

pub(super) fn preview(source: &Connection, deferred: &mut Vec<String>) -> Result<(), String> {
    let mut statement = source
        .prepare("SELECT id,body FROM workspace_entities WHERE kind='session'")
        .map_err(|e| e.to_string())?;
    let sessions = statement
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    for row in sessions {
        let (id, raw) = row.map_err(|e| e.to_string())?;
        let body: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        let session = read(&body);
        if !session.missing.is_empty() {
            deferred.push(format!(
                "Conversation {id} — review fields that could not be imported: {}.",
                session.missing.join(", ")
            ));
        }
    }
    Ok(())
}

pub(super) fn restore(db: &Connection, thread: &str, body: &Value) -> Result<(), String> {
    let session = read(body);
    if let Some(updated) = session.updated {
        db.execute(
            "UPDATE thread_activity SET updated=? WHERE thread=?",
            params![updated.to_rfc3339_opts(SecondsFormat::Millis, true), thread],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(mode) = session.permission {
        db.execute(
            "INSERT INTO permissions(thread,mode) VALUES(?,?)",
            params![thread, mode],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(mut settings) = session.settings {
        let request = format!("import-{thread}");
        settings["request"] = json!(request);
        db.execute(
            "INSERT INTO thread_run_settings(thread,request,settings) VALUES(?,?,?)",
            params![thread, request, settings.to_string()],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}
