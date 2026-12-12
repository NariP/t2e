use super::{error, number, word, Context, Result, Scope};
use crate::onboarding::RunnerId;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::{path::Path, str::FromStr};

const APPROVAL_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS external_session_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM external_session_approvals WHERE expires<unixepoch()";

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if !scope.project {
        return Err("external_sessions is only available in a project conversation.".into());
    }
    match word(args, "action").as_str() {
        "" | "list" => {
            let sessions = crate::external_logs::list(ctx.root, &scope.space)?;
            Ok(json!({
                "projectId": scope.space,
                "sessions": sessions,
            }))
        }
        "search" => search(ctx, scope, args),
        "import" => import(ctx, scope, args),
        "sync" => sync(ctx, scope, args),
        "stop" => stop(ctx, scope, args),
        _ => Err("Choose action: list, search, import, sync or stop.".into()),
    }
}

fn search(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let query = args["query"].as_str().unwrap_or("");
    let limit = number(args, "limit", 50, 50).max(1) as usize;
    let cursor = args["cursor"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let provider = word(args, "provider");
    if !provider.is_empty() {
        let supported = RunnerId::from_str(&provider)
            .ok()
            .is_some_and(|id| id.adapter().supports_external_sessions());
        if !supported {
            return Err("provider must be claude or codex.".into());
        }
        let mut page =
            crate::external_logs::search(ctx.root, &scope.space, &provider, query, cursor)?;
        if let Some(rows) = page["sessions"].as_array_mut() {
            rows.truncate(limit);
        }
        return Ok(json!({
            "projectId": scope.space,
            "sessions": page["sessions"],
            "cursor": page["cursor"],
        }));
    }
    if cursor.is_some() {
        return Err("Specify provider (claude or codex) when using cursor.".into());
    }
    let mut rows = Vec::new();
    for runner in RunnerId::ALL
        .into_iter()
        .filter(|id| id.adapter().supports_external_sessions())
        .map(RunnerId::name)
    {
        let mut page = crate::external_logs::search(ctx.root, &scope.space, runner, query, None)?;
        if let Some(items) = page["sessions"].as_array_mut() {
            rows.append(items);
        }
    }
    rows.sort_by(|a, b| {
        b["updatedAt"]
            .as_str()
            .unwrap_or("")
            .cmp(a["updatedAt"].as_str().unwrap_or(""))
            .then_with(|| {
                a["id"]
                    .as_str()
                    .unwrap_or("")
                    .cmp(b["id"].as_str().unwrap_or(""))
            })
    });
    rows.truncate(limit);
    Ok(json!({
        "projectId": scope.space,
        "sessions": rows,
        "cursor": Value::Null,
    }))
}

fn import(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot import external sessions.".into());
    }
    let raw_path = args["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the path to an external JSONL conversation file.")?;
    let path = Path::new(raw_path);
    if !path.is_absolute() {
        return Err("Specify an absolute path to the conversation file.".into());
    }
    let meta = std::fs::symlink_metadata(path).map_err(|_| "Conversation file not found.")?;
    if meta.file_type().is_symlink() {
        return Err("Choose the conversation file directly.".into());
    }
    let canonical = path.canonicalize().map_err(error)?;
    if !canonical.is_file() || canonical.extension().and_then(|e| e.to_str()) != Some("jsonl") {
        return Err("Select a Claude or Codex JSONL conversation.".into());
    }
    if let Ok(profile_root) = ctx.root.canonicalize() {
        if canonical.starts_with(&profile_root) {
            return Err(
                "Choose an external conversation log outside the profile directory.".into(),
            );
        }
    }
    let canonical_str = canonical.to_str().ok_or("Unsupported file path.")?;
    ctx.db.execute_batch(APPROVAL_SCHEMA).map_err(error)?;
    let call_key = json!({
        "project": scope.space,
        "path": canonical_str,
    })
    .to_string();
    if let Some(token) = args["confirmToken"].as_str() {
        let used: Option<String> = ctx
            .db
            .query_row(
                "DELETE FROM external_session_approvals WHERE token=? AND thread=? AND call=? AND expires>=unixepoch() RETURNING token",
                params![token, ctx.thread, call_key],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        if used.is_none() {
            return Err("This approval expired or does not match the request. Ask again.".into());
        }
        let thread = crate::external_logs::attach(ctx.root, &scope.space, &canonical)?;
        return Ok(json!({
            "projectId": scope.space,
            "thread": thread,
            "path": canonical_str,
            "imported": true,
        }));
    }
    let token = uuid::Uuid::new_v4().to_string();
    ctx.db
        .execute(
            "INSERT INTO external_session_approvals(token,thread,call,expires) VALUES(?,?,?,unixepoch()+600)",
            params![token, ctx.thread, call_key],
        )
        .map_err(error)?;
    Ok(json!({
        "approvalRequired": {
            "title": format!("외부 대화 가져오기 · {}", scope.name),
            "details": format!("프로젝트: {}\n파일: {canonical_str}", scope.space),
            "operation": "create",
            "token": token,
        }
    }))
}

fn ensure_project_external_thread(ctx: &Context, scope: &Scope, thread: &str) -> Result<()> {
    let belongs: bool = ctx
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM external_logs WHERE thread=? AND project=?)",
            params![thread, scope.space],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !belongs {
        return Err("That external conversation is not linked to this project.".into());
    }
    Ok(())
}

fn sync(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot sync external sessions.".into());
    }
    let thread = args["sessionId"]
        .as_str()
        .or_else(|| args["thread"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify sessionId (or thread) to sync.")?;
    ensure_project_external_thread(ctx, scope, thread)?;
    let result = crate::external_logs::sync_one(ctx.root, thread)?;
    Ok(json!({
        "projectId": scope.space,
        "thread": thread,
        "status": result["status"],
    }))
}

fn stop(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot stop external sessions.".into());
    }
    let thread = args["thread"]
        .as_str()
        .or_else(|| args["sessionId"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify thread (or sessionId) to stop syncing.")?;
    ensure_project_external_thread(ctx, scope, thread)?;
    crate::external_logs::stop(ctx.root, &scope.space, thread)?;
    Ok(json!({
        "projectId": scope.space,
        "thread": thread,
        "stopped": true,
    }))
}

#[cfg(test)]
#[path = "external_tests.rs"]
mod tests;
