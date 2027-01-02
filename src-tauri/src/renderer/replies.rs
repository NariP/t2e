use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::HashMap, sync::Mutex};
use tauri::{Emitter, Manager};

#[derive(Default)]
pub struct Replies(Mutex<HashMap<String, Reply>>);
#[derive(Default)]
struct Reply {
    request: String,
    sequence: u64,
    text: String,
    at: String,
}

pub fn update(
    app: &tauri::AppHandle,
    thread: &str,
    request: &str,
    reset: bool,
    text: &str,
    done: bool,
) {
    let Some(state) = app.try_state::<Replies>() else {
        return;
    };
    if let Ok(mut rows) = state.0.lock() {
        let r = rows.entry(thread.to_string()).or_default();
        if r.request != request || reset {
            r.text.clear();
        }
        r.request = request.to_owned();
        r.sequence += 1;
        r.at = crate::clock::moment().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        if !done {
            r.text.push_str(text);
        }
        let event = json!({"sessionId":thread,"runId":request,"sequence":r.sequence,"updatedAt":r.at,"text":text,"reset":reset,"done":done});
        let _ = app.emit_to("main", "t2e:renderer-reply", event);
        if done {
            rows.remove(thread);
        }
    };
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplySnapshot {
    session_id: String,
    run_id: String,
    updated_at: String,
    sequence: u64,
    messages: [ReplyMessage; 1],
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
struct ReplyMessage {
    id: String,
    text: String,
    role: ReplyRole,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum ReplyRole {
    Assistant,
}

fn snapshot(state: &Replies, session_id: String) -> Result<Option<ReplySnapshot>, String> {
    let rows = state
        .0
        .lock()
        .map_err(|_| "The live reply state couldn't be read.")?;
    Ok(rows.get(&session_id).map(|reply| ReplySnapshot {
        session_id: session_id.clone(),
        run_id: reply.request.clone(),
        updated_at: reply.at.clone(),
        sequence: reply.sequence,
        messages: [ReplyMessage {
            id: format!("live:{}", reply.request),
            text: reply.text.clone(),
            role: ReplyRole::Assistant,
        }],
    }))
}

#[tauri::command(async)]
pub fn reply_snapshot(
    state: tauri::State<Replies>,
    session_id: String,
) -> Result<Option<ReplySnapshot>, String> {
    snapshot(&state, session_id)
}

fn saying(text: &str) -> Option<String> {
    let open_fence = text.matches("\x60\x60\x60").count() % 2 == 1;
    let visible = if open_fence {
        text.rsplit_once("\x60\x60\x60")
            .map_or("", |(before, _)| before)
    } else {
        text
    };
    visible
        .rsplit("\n\n")
        .map(str::trim)
        .find(|part| !part.is_empty() && !part.contains("\x60\x60\x60"))
        .map(|part| part.chars().take(240).collect())
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskProgress {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    at: Option<i64>,
    steps: i64,
    #[serde(default)]
    said: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

pub fn progress(
    db: &Connection,
    replies: &Replies,
    ids: &[String],
) -> Result<HashMap<String, TaskProgress>, String> {
    let mut out = HashMap::new();
    for id in ids.iter().take(12) {
        let said = replies
            .0
            .lock()
            .map_err(|_| "The live reply state couldn't be read.")?
            .get(id)
            .and_then(|reply| saying(&reply.text));
        let row: Option<TaskProgress> = db
            .query_row(
                "SELECT json_object('text',substr(text,1,400),'detail',substr(detail,1,400),'at',at,
                 'steps',(SELECT count(*) FROM run_activities b WHERE b.request=a.request AND b.detail NOT IN (?2,?3)))
                 FROM run_activities a WHERE thread_id=?1
                 AND request=(SELECT id FROM run_jobs WHERE thread_id=?1 ORDER BY rowid DESC LIMIT 1)
                 AND text<>'Runner diagnostic' ORDER BY id DESC LIMIT 1",
                rusqlite::params![
                    id,
                    crate::workspace::model::COMMAND_START,
                    crate::workspace::model::LEGACY_COMMAND_START
                ],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(crate::err)?
            .and_then(|text| serde_json::from_str(&text).ok());
        let mut entry = row.unwrap_or_default();
        entry.said = said;
        entry.error = db
            .query_row(
                "SELECT CASE WHEN role='error' THEN substr(body,1,400) END FROM messages
                 WHERE thread_id=? AND role IN ('assistant','error') ORDER BY id DESC LIMIT 1",
                [id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(crate::err)?
            .flatten();
        out.insert(id.clone(), entry);
    }
    Ok(out)
}

#[tauri::command(async)]
pub fn task_progress(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    state: tauri::State<'_, Replies>,
    ids: Vec<String>,
) -> Result<HashMap<String, TaskProgress>, String> {
    progress(&crate::workspace::model::database(&root.0)?, &state, &ids)
}

#[cfg(test)]
mod tests {
    use super::saying;

    #[test]
    fn reply_snapshot_wire_keeps_live_message_and_null_shapes() {
        let replies = super::Replies::default();
        assert_eq!(
            serde_json::to_value(super::snapshot(&replies, "missing".into()).unwrap()).unwrap(),
            serde_json::Value::Null
        );
        replies.0.lock().unwrap().insert(
            "chat".into(),
            super::Reply {
                request: "run".into(),
                sequence: 2,
                at: "time".into(),
                text: "Draft".into(),
            },
        );
        assert_eq!(
            serde_json::to_value(super::snapshot(&replies, "chat".into()).unwrap()).unwrap(),
            serde_json::json!({
                "sessionId": "chat", "runId": "run", "updatedAt": "time", "sequence": 2,
                "messages": [{"id": "live:run", "text": "Draft", "role": "assistant"}]
            })
        );
    }

    #[test]
    fn task_progress_wire_keeps_sql_keys_and_absent_activity_fields() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("../../schema.sql")).unwrap();
        db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Fixture','team');
            INSERT INTO threads(id,space_id,title) VALUES('chat','p','Chat'),('idle','p','Idle');
            INSERT INTO run_jobs(id,thread_id,record) VALUES('run','chat','{\"state\":\"running\",\"nextAt\":0}');
            INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES('chat','run','Testing','Finished',1);").unwrap();
        let result = super::progress(
            &db,
            &super::Replies::default(),
            &["chat".into(), "idle".into()],
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::json!({
                "chat":{"text":"Testing","detail":"Finished","at":1,"steps":1,"error":null,"said":null},
                "idle":{"steps":0,"error":null,"said":null}
            })
        );
    }

    #[test]
    fn running_command_lines_are_not_counted_as_steps_whichever_version_stored_them() {
        let home = tempfile::tempdir().unwrap();
        let db = crate::workspace::model::database(home.path()).unwrap();
        db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Fixture','team');
            INSERT INTO threads(id,space_id,title) VALUES('chat','p','Chat');
            INSERT INTO run_jobs(id,thread_id,record) VALUES('run','chat','{\"state\":\"running\",\"nextAt\":0}');").unwrap();
        for (text, detail) in [
            ("pnpm test", crate::workspace::model::COMMAND_START),
            ("pnpm test", "48 passed"),
            ("pnpm lint", crate::workspace::model::LEGACY_COMMAND_START),
            ("pnpm lint", "clean"),
        ] {
            db.execute(
                "INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES('chat','run',?,?,1)",
                [text, detail],
            )
            .unwrap();
        }
        let result = super::progress(&db, &super::Replies::default(), &["chat".into()]).unwrap();
        assert_eq!(serde_json::to_value(result).unwrap()["chat"]["steps"], 2);
    }

    #[test]
    fn the_latest_finished_thought_is_shown_without_code() {
        let text = "I will read the plan.\n\nNow I compare the cuts.\n\n\x60\x60\x60js\nlet a";
        assert_eq!(saying(text).as_deref(), Some("Now I compare the cuts."));
        assert_eq!(saying("\x60\x60\x60js\nlet a"), None);
        assert_eq!(saying(&"a".repeat(900)).unwrap().len(), 240);
    }
}
