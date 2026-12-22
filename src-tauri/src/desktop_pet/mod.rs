use crate::{
    profile::{hidden_ids, ProfileRoot},
    workspace::model::database,
};
use rusqlite::params;
use serde_json::{json, Value};
use std::{collections::BTreeSet, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
type Result<T> = std::result::Result<T, String>;
use crate::err;
const LABEL: &str = "desktop-pet";
pub fn permits(label: &str, command: &str, url: &url::Url, development: bool) -> bool {
    crate::browser::shell_navigation(url, development)
        && (label == "main"
            || label == LABEL
                && matches!(
                    command,
                    "pet_status" | "pet_drag" | "pet_open" | "pet_close" | "change_events_active"
                ))
}
pub fn spec() -> Result<Value> {
    let manifest: Value =
        serde_json::from_str(include_str!("../../../addons/desktop-pet/artifact.json"))
            .map_err(err)?;
    let panel: Value =
        serde_json::from_str(include_str!("../../../addons/desktop-pet/panels/pet.json"))
            .map_err(err)?;
    Ok(json!({"manifest":manifest,"files":{"panels/pet.json":panel}}))
}
pub fn require(_root: &ProfileRoot) -> Result<()> {
    Ok(())
}
#[derive(Default)]
pub struct Pet(Mutex<BTreeSet<String>>, Mutex<Option<String>>);
impl Pet {
    pub fn track(&self, thread: &str, value: bool) -> Result<()> {
        if thread.is_empty() || thread.len() > 128 {
            return Err("Invalid conversation".into());
        }
        let mut set = self.0.lock().map_err(err)?;
        if value {
            set.insert(thread.into());
        } else {
            set.remove(thread);
        }
        Ok(())
    }
}
const VISIBLE:&str="t.archived=0 AND s.connected=1 AND s.kind!='overlay' AND (coalesce(json_extract(?1,'$.enabled'),0)=0 OR
 ((s.org!='' OR (json_array_length(?1,'$.organizations')=0 AND json_array_length(?1,'$.bots')=0)) AND NOT EXISTS(SELECT 1 FROM json_each(?1,'$.organizations') WHERE value=s.org)
 AND (s.kind!='bot' OR NOT EXISTS(SELECT 1 FROM json_each(?1,'$.bots') WHERE value=s.id))))";
pub fn snapshot(root: &ProfileRoot, state: &Pet) -> Result<Value> {
    let db = database(&root.0)?;
    let prefs = root
        .read("preferences")
        .map_err(err)?
        .unwrap_or(Value::Null);
    let privacy = json!({
        "enabled": prefs["privacy"]["enabled"] == true,
        "organizations": hidden_ids(&prefs, "organizations"),
        "bots": hidden_ids(&prefs, "bots"),
    })
    .to_string();
    let pending = serde_json::to_string(&*state.0.lock().map_err(err)?).map_err(err)?;
    let has_jobs = crate::workspace::model::table_exists(&db, "run_jobs")?;
    let working = if has_jobs {
        db.query_row(&format!("SELECT count(*) FROM run_jobs j JOIN threads t ON j.thread_id=t.id JOIN spaces s ON t.space_id=s.id WHERE {VISIBLE} AND j.state='running'"),[&privacy],|r|r.get::<_,i64>(0)).map_err(err)?
    } else {
        0
    };
    let mut stmt=db.prepare(&format!("SELECT t.id,s.id,s.org,t.title FROM threads t JOIN spaces s ON s.id=t.space_id WHERE {VISIBLE} AND (t.id IN(SELECT value FROM json_each(?2)) OR EXISTS(SELECT 1 FROM thread_decisions d WHERE d.thread_id=t.id AND d.state='pending')) ORDER BY t.id")).map_err(err)?;
    let waiting=stmt.query_map(params![privacy,pending],|r|Ok(json!({"id":r.get::<_,String>(0)?,"space":r.get::<_,String>(1)?,"org":r.get::<_,String>(2)?,"title":r.get::<_,String>(3)?}))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    Ok(json!({"working":working,"waiting":waiting}))
}
pub fn target(root: &ProfileRoot, state: &Pet, id: &str) -> Result<Value> {
    snapshot(root, state)?["waiting"]
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["id"] == id))
        .cloned()
        .ok_or_else(|| "This conversation is no longer waiting or visible.".into())
}
fn show(app: &AppHandle, root: &ProfileRoot) -> Result<()> {
    require(root)?;
    if let Some(window) = app.get_webview_window(LABEL) {
        return window.show().map_err(err);
    }
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html?pet=1".into()))
        .on_navigation(|url| crate::browser::shell_navigation(url, cfg!(debug_assertions)))
        .title("t2e Pet")
        .inner_size(208., 220.)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .focused(false)
        .data_store_identifier(root.webview_id())
        .build()
        .map_err(err)?;
    Ok(())
}
pub fn restore(app: &AppHandle, root: &ProfileRoot) {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return;
    }
    if root
        .read("desktop-pet")
        .ok()
        .flatten()
        .is_some_and(|s| s["enabled"] == true)
    {
        let _ = show(app, root);
    }
}
#[tauri::command(async)]
pub fn pet_track(app: AppHandle, state: State<Pet>, thread: String, active: bool) -> Result<()> {
    state.track(&thread, active)?;
    if app.get_webview_window(LABEL).is_some() {
        app.emit_to(LABEL, "t2e:pet-update", ()).map_err(err)?;
    }
    Ok(())
}
pub fn save_window_preference(root: &ProfileRoot, enabled: bool) -> Result<()> {
    root.write("desktop-pet", &json!({"enabled":enabled}))
        .map_err(err)
}
#[tauri::command]
pub async fn pet_set(app: AppHandle, root: State<'_, ProfileRoot>, enabled: bool) -> Result<bool> {
    if enabled {
        show(&app, &root)?;
    } else if let Some(w) = app.get_webview_window(LABEL) {
        w.close().map_err(err)?;
    }
    save_window_preference(&root, enabled)?;
    Ok(enabled)
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WaitingConversation {
    id: String,
    space: String,
    org: String,
    title: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct PetStatus {
    working: i64,
    waiting: Vec<WaitingConversation>,
    motion: Option<String>,
    enabled: bool,
    language: String,
}

#[tauri::command(async)]
pub fn pet_status(
    app: AppHandle,
    root: State<ProfileRoot>,
    state: State<Pet>,
) -> Result<PetStatus> {
    require(&root)?;
    let mut value = snapshot(&root, &state)?;
    value["motion"] = json!(state.1.lock().map_err(err)?.clone());
    value["enabled"] = json!(app.get_webview_window(LABEL).is_some());
    value["language"] = root
        .read("onboarding")
        .map_err(err)?
        .and_then(|s| s["language"].as_str().map(|v| json!(v)))
        .unwrap_or(json!("en"));
    serde_json::from_value(value).map_err(err)
}
#[tauri::command]
pub fn pet_drag(window: WebviewWindow) -> Result<()> {
    if window.label() != LABEL {
        return Err("Drag the pet window".into());
    }
    window.start_dragging().map_err(err)
}
#[tauri::command(async)]
pub fn pet_open(
    app: AppHandle,
    root: State<ProfileRoot>,
    state: State<Pet>,
    thread: Option<String>,
) -> Result<()> {
    require(&root)?;
    let thread = thread.map(|id| target(&root, &state, &id)).transpose()?;
    let window = app
        .get_webview_window("main")
        .ok_or("Desktop window unavailable")?;
    window.show().map_err(err)?;
    window.unminimize().map_err(err)?;
    window.set_focus().map_err(err)?;
    if let Some(thread) = thread {
        app.emit_to("main", "t2e:pet-open", thread).map_err(err)?;
    }
    Ok(())
}
#[tauri::command(async)]
pub fn pet_motion(state: State<Pet>, motion: String) -> Result<()> {
    if !matches!(motion.as_str(), "wave" | "talk" | "work" | "idle" | "dance") {
        return Err("Unknown pet motion".into());
    }
    *state.1.lock().map_err(err)? = Some(motion);
    Ok(())
}
#[tauri::command]
pub async fn pet_close(app: AppHandle, root: State<'_, ProfileRoot>) -> Result<bool> {
    pet_set(app, root, false).await
}
#[cfg(test)]
mod tests;
