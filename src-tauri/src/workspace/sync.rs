use super::{error, Result};
use rusqlite::Connection;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
};

pub(super) fn install(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS detail_versions(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE, controls INTEGER NOT NULL DEFAULT 0, reset INTEGER NOT NULL DEFAULT 0);").map_err(error)?;
    db.execute_batch("CREATE TRIGGER IF NOT EXISTS detail_message_edit
        AFTER UPDATE OF body,role,request ON messages
        WHEN new.edit_version=old.edit_version AND (new.body IS NOT old.body OR new.role IS NOT old.role OR new.request IS NOT old.request)
        BEGIN UPDATE messages SET edit_version=1+(SELECT max(edit_version) FROM messages WHERE thread=new.thread) WHERE id=new.id; END;").map_err(error)?;
    for action in ["INSERT", "UPDATE OF state,answer"] {
        let name = action
            .split_whitespace()
            .next()
            .unwrap_or(action)
            .to_lowercase();
        db.execute_batch(&format!("CREATE TRIGGER IF NOT EXISTS detail_thread_decisions_{name} AFTER {action} ON thread_decisions
            BEGIN INSERT INTO detail_versions(thread,controls) SELECT id,1 FROM threads WHERE id IN(new.thread,
                (SELECT parent FROM tasks WHERE child=new.thread),
                (SELECT p.parent FROM tasks p WHERE p.child=(SELECT parent FROM tasks WHERE child=new.thread)))
            ON CONFLICT(thread) DO UPDATE SET controls=controls+1; END;"))
        .map_err(error)?;
    }
    for (table, column, actions) in [
        ("conversation_context", "controls", "insert update delete"),
        ("followups", "controls", "insert update delete"),
        ("run_activities", "controls", "insert update delete"),
        ("messages", "reset", "delete"),
        ("message_attachments", "reset", "insert update delete"),
    ] {
        for action in actions.split_whitespace() {
            let row = if action == "delete" { "old" } else { "new" };
            let key = if table == "message_attachments" {
                format!("(SELECT thread FROM messages WHERE id={row}.message)")
            } else {
                format!("{row}.thread")
            };
            db.execute_batch(&format!(
                "CREATE TRIGGER IF NOT EXISTS detail_{table}_{action} AFTER {action} ON {table}
            WHEN EXISTS(SELECT 1 FROM threads WHERE id={key})
            BEGIN INSERT INTO detail_versions(thread,{column}) VALUES({key},1)
            ON CONFLICT(thread) DO UPDATE SET {column}={column}+1; END;"
            ))
            .map_err(error)?;
        }
    }
    Ok(())
}

pub(crate) fn mark_details(
    db: &Connection,
    sessions: &mut [Value],
    selected: &HashSet<&str>,
) -> Result<()> {
    if selected.is_empty() {
        return Ok(());
    }
    let mut stmt = db
        .prepare(
            "SELECT coalesce((SELECT max(id) FROM messages WHERE thread=?1),0),
      coalesce((SELECT max(edit_version) FROM messages WHERE thread=?1),0),
      coalesce((SELECT controls FROM detail_versions WHERE thread=?1),0),
      coalesce((SELECT reset FROM detail_versions WHERE thread=?1),0)",
        )
        .map_err(error)?;
    for s in sessions {
        let id = s["id"].as_str().ok_or("Missing thread")?;
        if selected.contains(id) {
            let (last, edit, controls, reset): (i64, i64, i64, i64) = stmt
                .query_row([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .map_err(error)?;
            s["detailKey"] = json!(format!("{last}:{edit}:{controls}"));
            s["historyKey"] = json!(reset);
        }
    }
    Ok(())
}

pub(crate) fn fingerprint(value: &Value) -> u64 {
    let mut hash = Sha256::new();
    serde_json::to_writer(&mut hash, value).expect("JSON value");
    let bytes = hash.finalize();
    u64::from_be_bytes(bytes[..8].try_into().unwrap()) >> 12
}

pub(crate) fn suggestion_key(db: &Connection) -> Result<Value> {
    let ids:String=db.query_row("SELECT group_concat(id,',') FROM (SELECT id FROM bot_proposals WHERE state='pending' ORDER BY id)",[],|r|r.get::<_,Option<String>>(0)).map_err(error)?.unwrap_or_default();
    Ok(json!(fingerprint(&Value::String(ids))))
}

type Marks = HashMap<String, u64>;

#[derive(Default)]
pub(crate) struct Index {
    scope: String,
    pub revision: u64,
    pub sessions: Marks,
    projects: Marks,
    order: u64,
    pub bots: u64,
    approvals: u64,
}

fn marks(list: &Value) -> Marks {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| Some((row["id"].as_str()?.to_owned(), fingerprint(row))))
        .collect()
}
fn changed(list: &mut Value, old: &Marks, current: &Marks) {
    if let Some(rows) = list.as_array_mut() {
        rows.retain(|row| {
            row["id"]
                .as_str()
                .is_none_or(|id| old.get(id) != current.get(id))
        });
    }
}

static RECENT: Mutex<VecDeque<Arc<Index>>> = Mutex::new(VecDeque::new());
pub(crate) fn previous(revision: u64, scope: &str) -> Option<Arc<Index>> {
    RECENT
        .lock()
        .ok()?
        .iter()
        .find(|item| item.revision == revision && item.scope == scope)
        .cloned()
}

pub(crate) fn delta(
    rows: &mut Value,
    prior: Option<&Index>,
    scope: &str,
) -> Result<(Arc<Index>, Option<Value>)> {
    let ids = |key: &str| {
        rows[key]
            .as_array()
            .into_iter()
            .flatten()
            .map(|row| &row["id"])
            .collect::<Vec<_>>()
    };
    let order = json!({"projects":ids("projects"),"sessions":ids("sessions")});
    let revision = fingerprint(&json!([scope, fingerprint(rows)]));
    let current = Arc::new(Index {
        scope: scope.into(),
        revision,
        order: fingerprint(&order),
        bots: fingerprint(&json!([fingerprint(&rows["bots"]), rows["suggestionKey"]])),
        approvals: fingerprint(&rows["approvals"]),
        projects: marks(&rows["projects"]),
        sessions: marks(&rows["sessions"]),
    });
    if let Some(before) = prior {
        changed(&mut rows["projects"], &before.projects, &current.projects);
        changed(&mut rows["sessions"], &before.sessions, &current.sessions);
        if let Some(obj) = rows.as_object_mut() {
            if before.bots == current.bots {
                obj.remove("bots");
            }
            if before.approvals == current.approvals {
                obj.remove("approvals");
            }
        }
    }
    let send_order = prior.is_none_or(|p| p.order != current.order);
    let mut history = RECENT.lock().map_err(error)?;
    history.retain(|item| item.revision != revision);
    history.push_front(current.clone());
    history.truncate(16);
    Ok((current, send_order.then_some(order)))
}

pub(super) fn conditional(db: &Connection, mut rows: Value, known: Option<&str>) -> Result<Value> {
    let decoded = known
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .unwrap_or_default();
    let key = decoded["revision"]
        .as_str()
        .or(known)
        .and_then(|s| s.parse::<u64>().ok());
    let selected = decoded["details"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    mark_details(
        db,
        rows["sessions"].as_array_mut().ok_or("Missing sessions")?,
        &selected,
    )?;
    rows["suggestionKey"] = suggestion_key(db)?;
    let prior = key.and_then(|rev| previous(rev, "desktop"));
    let (next, order) = delta(&mut rows, prior.as_deref(), "desktop")?;
    let mut response = json!({"revision":next.revision.to_string()});
    if key != Some(next.revision) || prior.is_none() {
        response["rows"] = rows;
        if prior.is_some() {
            response["patch"] = json!(true);
            if let Some(ids) = order {
                response["order"] = ids;
            }
        }
    }
    Ok(response)
}
