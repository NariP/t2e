use serde_json::{json, Value};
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
