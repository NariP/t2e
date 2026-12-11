use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Apps,
    Permission,
    Inspect {
        bundle: String,
    },
    Press {
        ticket: Uuid,
        control: String,
        confirmed: bool,
    },
}
fn bundle_id(id: &str) -> bool {
    (3..=255).contains(&id.len())
        && id.contains('.')
        && !id.starts_with('.')
        && !id.ends_with('.')
        && !id.contains("..")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}
pub fn handle(
    root: &Path,
    action: Action,
    mut host: impl FnMut(&Value) -> Result<Value>,
) -> Result<Value> {
    if matches!(action, Action::Apps | Action::Permission) {
        return host(&json!({"op":if matches!(action,Action::Apps){"apps"}else{"permission"}}));
    }
    let db = Connection::open(root.join("native-controls.sqlite")).map_err(err)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY,bundle TEXT NOT NULL,snapshot TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM reviews WHERE expires<unixepoch()").map_err(err)?;
    match action {
        Action::Inspect { bundle } => {
            if !bundle_id(&bundle) {
                return Err("Select a running Mac app.".into());
            }
            let mut s = host(&json!({"op":"inspect","bundle":bundle}))?;
            if s["pid"].as_i64().is_none()
                || s["window"].as_str().is_none()
                || !s["controls"].as_array().is_some_and(|v| v.len() <= 900)
            {
                return Err("Invalid native window snapshot.".into());
            }
            let ticket = Uuid::new_v4().to_string();
            db.execute(
                "INSERT INTO reviews VALUES(?,?,?,unixepoch()+120)",
                params![ticket, bundle, s.to_string()],
            )
            .map_err(err)?;
            s["ticket"] = json!(ticket);
            Ok(s)
        }
        Action::Press {
            ticket,
            control,
            confirmed,
        } => {
            if !confirmed {
                return Err("Review the selected control before pressing.".into());
            }
            let id = ticket.to_string();
            let (bundle, s): (String, String) = db
                .query_row(
                    "SELECT bundle,snapshot FROM reviews WHERE id=? AND expires>=unixepoch()",
                    [&id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(err)?
                .ok_or("Inspect the window again.")?;
            let s: Value = serde_json::from_str(&s).map_err(err)?;
            let button = s["controls"]
                .as_array()
                .and_then(|arr| {
                    arr.iter()
                        .find(|v| v["id"] == control && v["role"] == "AXButton")
                })
                .ok_or("Choose a control in the reviewed window.")?;
            if db
                .execute(
                    "DELETE FROM reviews WHERE id=? AND expires>=unixepoch()",
                    [&id],
                )
                .map_err(err)?
                != 1
            {
                return Err("This review is no longer available.".into());
            }
            host(
                &json!({"op":"press","pid":s["pid"],"window":s["window"],"bundle":bundle,"control":control,"label":button["label"]}),
            )
        }
        _ => unreachable!(),
    }
}
#[cfg(target_os = "macos")]
pub fn system(input: &Value) -> Result<Value> {
    use std::ffi::{c_char, CStr, CString};
    extern "C" {
        fn t2e_native_ax(input: *const c_char) -> *mut c_char;
        fn t2e_free_ax(ptr: *mut c_char);
    }
    let text = CString::new(input.to_string()).map_err(err)?;
    let output = unsafe { t2e_native_ax(text.as_ptr()) };
    if output.is_null() {
        return Err("Could not read the selected Mac app.".into());
    }
    let result: Result<Value> =
        serde_json::from_slice(unsafe { CStr::from_ptr(output) }.to_bytes()).map_err(err);
    unsafe { t2e_free_ax(output) };
    let reply = result?;
    if let Some(e) = reply["error"].as_str() {
        return Err(e.into());
    }
    Ok(reply["value"].clone())
}
#[cfg(not(target_os = "macos"))]
pub fn system(_: &Value) -> Result<Value> {
    Err("Mac app control requires macOS.".into())
}
fn package() -> Result<Value> {
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../addons/native-controls/artifact.json"
    ))
    .map_err(err)?;
    let panel: Value = serde_json::from_str(include_str!(
        "../../../addons/native-controls/panels/native.json"
    ))
    .map_err(err)?;
    Ok(json!({"manifest": manifest, "files": {"panels/native.json": panel}}))
}
pub fn require(root: &Path) -> Result<()> {
    crate::artifacts::require_installed(root, &package()?, "Native controls")
}
#[tauri::command]
pub async fn native_control(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    action: Action,
) -> Result<Value> {
    let root = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        require(&root)?;
        handle(&root, action, system)
    })
    .await
    .map_err(err)?
}
