use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    path::Path,
    process::{Command, Stdio},
};

pub fn manage(
    root: &Path,
    helper: &Path,
    thread: &str,
    action: &str,
    id: Option<&str>,
) -> Result<Value, String> {
    if !matches!(action, "list" | "stop" | "remove") {
        return Err("개발 서버를 다시 선택해 주세요.".into());
    }
    if thread.len() != 32 || !thread.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("대화를 다시 선택해 주세요.".into());
    }
    let request = json!({
        "action": action,
        "root": root.join("dev-servers"),
        "sessionId": thread,
        "id": id.unwrap_or_default(),
        "command": "",
        "cwd": "",
    });
    let node = crate::onboarding::find_program("node", &[])?;
    let out = Command::new(node)
        .arg(helper)
        .arg(STANDARD.encode(request.to_string()))
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        let reason = String::from_utf8_lossy(&out.stderr).trim().to_owned();
        return Err(if reason.is_empty() {
            "개발 서버 상태를 확인하지 못했어요.".into()
        } else {
            reason
        });
    }
    serde_json::from_slice(&out.stdout).map_err(|_| "개발 서버 응답을 읽지 못했어요.".into())
}

#[tauri::command(async)]
pub fn dev_servers<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    root: tauri::State<crate::profile::ProfileRoot>,
    thread: String,
    action: String,
    id: Option<String>,
) -> Result<Value, String> {
    let helper = super::bridge::bundle(&app)?.with_file_name("dev-servers.mjs");
    manage(&root.0, &helper, &thread, &action, id.as_deref())
}
