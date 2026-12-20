use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Map, Value};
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
        r.at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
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
#[tauri::command(async)]
pub fn reply_snapshot(state: tauri::State<Replies>, session_id: String) -> Result<Value, String> {
    let rows = state.0.lock().map_err(|_| "응답 상태를 읽지 못했어요.")?;
    Ok(rows.get(&session_id).map(|r|json!({"sessionId":session_id,"runId":r.request,"updatedAt":r.at,"sequence":r.sequence,"messages":[{"id":format!("live:{}",r.request),"text":r.text,"role":"assistant"}]})).unwrap_or(Value::Null))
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

pub fn progress(db: &Connection, replies: &Replies, ids: &[String]) -> Result<Value, String> {
    let mut out = Map::new();
    for id in ids.iter().take(12) {
        let said = replies
            .0
            .lock()
            .map_err(|_| "응답 상태를 읽지 못했어요.")?
            .get(id)
            .and_then(|reply| saying(&reply.text));
        let row: Option<Value> = db
            .query_row(
                "SELECT json_object('text',substr(text,1,400),'detail',substr(detail,1,400),'at',at,
                 'steps',(SELECT count(*) FROM run_activities b WHERE b.request=a.request AND b.detail<>'실행 중'))
                 FROM run_activities a WHERE thread_id=?1
                 AND request=(SELECT id FROM run_jobs WHERE thread_id=?1 ORDER BY rowid DESC LIMIT 1)
                 AND text<>'Runner diagnostic' ORDER BY id DESC LIMIT 1",
                [id],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(crate::err)?
            .and_then(|text| serde_json::from_str(&text).ok());
        let mut entry = row.unwrap_or_else(|| json!({"steps":0}));
        entry["said"] = json!(said);
        entry["error"] = db
            .query_row(
                "SELECT CASE WHEN role='error' THEN substr(body,1,400) END FROM messages
                 WHERE thread_id=? AND role IN ('assistant','error') ORDER BY id DESC LIMIT 1",
                [id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(crate::err)?
            .flatten()
            .map_or(Value::Null, Value::String);
        out.insert(id.clone(), entry);
    }
    Ok(Value::Object(out))
}

#[tauri::command(async)]
pub fn task_progress(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    state: tauri::State<'_, Replies>,
    ids: Vec<String>,
) -> Result<Value, String> {
    progress(&crate::workspace::model::database(&root.0)?, &state, &ids)
}

#[cfg(test)]
mod tests {
    use super::saying;

    #[test]
    fn the_latest_finished_thought_is_shown_without_code() {
        let text = "I will read the plan.\n\nNow I compare the cuts.\n\n\x60\x60\x60js\nlet a";
        assert_eq!(saying(text).as_deref(), Some("Now I compare the cuts."));
        assert_eq!(saying("\x60\x60\x60js\nlet a"), None);
        assert_eq!(saying(&"a".repeat(900)).unwrap().len(), 240);
    }
}
