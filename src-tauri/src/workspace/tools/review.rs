use super::{error, word, Context, Result, Scope};
use crate::onboarding::RunnerId;
use crate::organizations::project_git;
use crate::workspace::model::{RunContext, Turn};
use crate::workspace::review;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::str::FromStr;

const APPROVAL_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS mutual_review_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM mutual_review_approvals WHERE expires<unixepoch()";

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let claude = args["claudeModel"]
        .as_str()
        .map(str::trim)
        .unwrap_or("")
        .to_owned();
    let codex = args["codexModel"]
        .as_str()
        .map(str::trim)
        .unwrap_or("")
        .to_owned();
    call_with(ctx, scope, args, &mut |turn, run_ctx, runner| {
        if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
            return Err("Personal AI is disabled in isolated profiles.".into());
        }
        let models = [
            (RunnerId::Claude, claude.clone()),
            (RunnerId::Codex, codex.clone()),
        ];
        let options = crate::workspace::Options {
            model: models
                .iter()
                .find(|(id, _)| *id == runner)
                .map(|(_, model)| model.clone())
                .unwrap_or_default(),
            effort: Some(crate::workspace::Effort::High),
            ..crate::workspace::Options::builtin(runner)
        };
        let mut answer = None;
        crate::jobs::with_slot(ctx.root, &turn, runner, false, || {
            answer = Some(crate::workspace::run_one_shot(ctx.root, run_ctx, options)?);
            Ok(())
        })?;
        answer.ok_or_else(|| "This review already has a recorded execution.".to_owned())
    })
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    runner: &mut dyn FnMut(Turn, RunContext, RunnerId) -> Result<String>,
) -> Result<Value> {
    if !scope.project {
        return Err("Mutual review belongs to a project conversation.".into());
    }
    let raw = word(args, "action");
    let action = if raw.is_empty() {
        "changes"
    } else {
        raw.as_str()
    };
    match action {
        "changes" => {
            let changes = project_git::handle(ctx.root, ctx.thread, "changes", None)?;
            Ok(json!({ "changes": changes }))
        }
        "start" => start(ctx, args, runner),
        _ => Err("mutual_review action is changes or start.".into()),
    }
}

fn validate_model(args: &Value, key: &str) -> Result<Option<String>> {
    let Some(val) = args.get(key).filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let s = val
        .as_str()
        .map(str::trim)
        .ok_or_else(|| format!("{key} must be a string."))?;
    if s.is_empty() {
        return Ok(None);
    }
    if s.len() > 150
        || !s
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.:/".contains(&c))
    {
        return Err("Invalid model identifier.".into());
    }
    Ok(Some(s.to_owned()))
}

fn start(
    ctx: &Context,
    args: &Value,
    runner: &mut dyn FnMut(Turn, RunContext, RunnerId) -> Result<String>,
) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot start a mutual review.".into());
    }
    let raw_paths = args["paths"]
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= 32)
        .ok_or("Select between 1 and 32 changed files in paths.")?;
    let mut paths = Vec::with_capacity(raw_paths.len());
    for item in raw_paths {
        let path = item
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("Each entry in paths must be a non-empty string.")?;
        paths.push(path.to_owned());
    }
    let instruction = match args.get("instruction") {
        None | Some(Value::Null) => "",
        Some(Value::String(s)) => s.as_str(),
        Some(_) => return Err("instruction must be a string.".into()),
    };
    if instruction.len() > 8000 {
        return Err("Review instruction must be at most 8000 characters.".into());
    }
    let first: Option<&str> = match args.get("first") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            let trimmed = s.trim().to_ascii_lowercase();
            if trimmed.is_empty() {
                None
            } else if let Ok(id) = RunnerId::from_str(&trimmed) {
                if !id.adapter().supports_peer_review() {
                    return Err(
                        "Mutual review only supports claude or codex as first reviewer.".into(),
                    );
                }
                Some(id.name())
            } else {
                return Err("first must be claude or codex.".into());
            }
        }
        Some(_) => return Err("first must be claude or codex.".into()),
    };
    let claude_model = validate_model(args, "claudeModel")?;
    let codex_model = validate_model(args, "codexModel")?;
    ctx.db.execute_batch(APPROVAL_SCHEMA).map_err(error)?;
    let call_key = json!({
        "thread": ctx.thread,
        "paths": paths,
        "instruction": instruction,
        "first": first,
        "claudeModel": claude_model,
        "codexModel": codex_model,
    })
    .to_string();
    if let Some(token) = args["confirmToken"].as_str() {
        let used: Option<String> = ctx
            .db
            .query_row(
                "DELETE FROM mutual_review_approvals WHERE token=? AND thread=? AND call=? AND expires>=unixepoch() RETURNING token",
                params![token, ctx.thread, call_key],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        if used.is_none() {
            return Err("This approval expired or does not match the request. Ask again.".into());
        }
        let req_id = uuid::Uuid::new_v4().to_string();
        let req: review::Request = serde_json::from_value(json!({
            "thread": ctx.thread,
            "request": req_id,
            "paths": paths,
            "first": first,
            "instruction": instruction,
            "claudeModel": claude_model,
            "codexModel": codex_model,
        }))
        .map_err(error)?;
        review::run(ctx.root, req, runner)?;
        let stage: String = ctx
            .db
            .query_row(
                "SELECT stage FROM peer_reviews WHERE request=?",
                [&req_id],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| "complete".to_owned());
        return Ok(json!({
            "request": req_id,
            "stage": stage,
            "paths": paths,
        }));
    }
    let token = uuid::Uuid::new_v4().to_string();
    ctx.db
        .execute(
            "INSERT INTO mutual_review_approvals(token,thread,call,expires) VALUES(?,?,?,unixepoch()+600)",
            params![token, ctx.thread, call_key],
        )
        .map_err(error)?;
    Ok(json!({
        "approvalRequired": {
            "title": format!("상호 리뷰 시작 · {}개 파일", paths.len()),
            "details": format!(
                "대상 파일: {}\n첫 리뷰어: {}\n지시사항: {}",
                paths.join(", "),
                first.unwrap_or("기본값"),
                if instruction.is_empty() {
                    "(없음)"
                } else {
                    instruction
                }
            ),
            "operation": "create",
            "token": token,
        }
    }))
}

#[cfg(test)]
#[path = "review_tests.rs"]
mod tests;
