use crate::language::Language;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    path::Path,
    process::{Command, Stdio},
};

static HELPER: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

pub fn use_helper(path: std::path::PathBuf) {
    let _ = HELPER.set(path);
}

pub fn manage(
    root: &Path,
    helper: &Path,
    thread: &str,
    action: &str,
    id: Option<&str>,
) -> Result<Value, String> {
    if !matches!(action, "list" | "stop" | "remove") {
        return Err(Language::read(root)
            .text(
                "Choose the development server again.",
                "개발 서버를 다시 선택해 주세요.",
            )
            .into());
    }
    request(root, helper, thread, action, id, "", "")
}

pub(crate) fn chat(
    root: &Path,
    thread: &str,
    read_only: bool,
    args: &Value,
) -> Result<Value, String> {
    let helper = HELPER
        .get()
        .ok_or("The development server helper is missing. Rebuild the app.")?;
    chat_with(root, helper, thread, read_only, args)
}

fn chat_with(
    root: &Path,
    helper: &Path,
    thread: &str,
    read_only: bool,
    args: &Value,
) -> Result<Value, String> {
    let action = args["action"].as_str().unwrap_or("list");
    if !matches!(action, "list" | "start" | "stop" | "remove") {
        return Err("dev_servers action is list, start, stop or remove.".into());
    }
    if action != "list" && read_only {
        return Err("This conversation is read-only; it can only list development servers.".into());
    }
    let id = args["id"].as_str();
    if action != "start" {
        return request(root, helper, thread, action, id, "", "");
    }
    let command = args["command"]
        .as_str()
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .ok_or("Give the one development server command to start.")?;
    let db = super::model::database(root)?;
    let project: String = db
        .query_row(
            "SELECT s.path FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=?1 AND t.archived=0 AND s.connected=1 AND s.kind='project'",
            [thread],
            |r| r.get(0),
        )
        .map_err(|_| "Start development servers from a project conversation.")?;
    let cwd = crate::organizations::project_git::run_directory(&db, thread, Some(project))?
        .ok_or("No project folder.")?;
    request(root, helper, thread, "start", id, command, &cwd)
}

fn request(
    root: &Path,
    helper: &Path,
    thread: &str,
    action: &str,
    id: Option<&str>,
    command: &str,
    cwd: &str,
) -> Result<Value, String> {
    if thread.len() != 32 || !thread.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Language::read(root)
            .text("Choose the chat again.", "대화를 다시 선택해 주세요.")
            .into());
    }
    let mut request = json!({
        "action": action,
        "root": root.join("dev-servers"),
        "sessionId": thread,
        "id": id.unwrap_or_default(),
        "command": command,
        "cwd": cwd,
        "language": crate::language::Language::read(root).code(),
    });
    crate::language::packs::attach_bridge_pack(root, &mut request);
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
            Language::read(root)
                .text(
                    "The development server status couldn't be checked.",
                    "개발 서버 상태를 확인하지 못했어요.",
                )
                .into()
        } else {
            reason
        });
    }
    serde_json::from_slice(&out.stdout).map_err(|_| {
        Language::read(root)
            .text(
                "The development server reply couldn't be read.",
                "개발 서버 응답을 읽지 못했어요.",
            )
            .into()
    })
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

#[cfg(test)]
#[path = "dev_servers_tests.rs"]
mod tests;
