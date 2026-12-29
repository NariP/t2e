use super::{approval, error, word, Context, Result, Scope};
use crate::onboarding::RunnerId;
use crate::organizations::project_git;
use crate::workspace::model::{RunContext, Turn};
use crate::workspace::review;
use serde_json::{json, Value};
use std::str::FromStr;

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
    let gemini = args["geminiModel"]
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
            (RunnerId::Gemini, gemini.clone()),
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
    let parse_reviewer = |key: &str| -> Result<Option<&'static str>> {
        match args.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(s)) => {
                let trimmed = s.trim().to_ascii_lowercase();
                if trimmed.is_empty() {
                    Ok(None)
                } else if let Ok(id) = RunnerId::from_str(&trimmed) {
                    if !id.adapter().supports_peer_review() {
                        return Err(format!(
                            "Mutual review only supports claude, codex, or gemini as {key} reviewer."
                        ));
                    }
                    Ok(Some(id.name()))
                } else {
                    Err(format!("{key} must be claude, codex, or gemini."))
                }
            }
            Some(_) => Err(format!("{key} must be claude, codex, or gemini.")),
        }
    };
    let mut first = parse_reviewer("first")?;
    let second = parse_reviewer("second")?;
    if let (None, Some(peer)) = (first, second) {
        let current = ctx.options.runner.name();
        first = Some(
            if current != peer && ctx.options.runner.adapter().supports_peer_review() {
                current
            } else {
                RunnerId::from_str(peer)?.definition().first_reviewer.name()
            },
        );
    }
    if first.zip(second).is_some_and(|(a, b)| a == b) {
        return Err("first and second reviewers must be different.".into());
    }
    let claude_model = validate_model(args, "claudeModel")?;
    let codex_model = validate_model(args, "codexModel")?;
    let gemini_model = validate_model(args, "geminiModel")?;
    let call_key = json!({
        "thread": ctx.thread,
        "paths": paths,
        "instruction": instruction,
        "first": first,
        "second": second,
        "claudeModel": claude_model,
        "codexModel": codex_model,
        "geminiModel": gemini_model,
    })
    .to_string();
    if let Some(token) = args["confirmToken"].as_str() {
        approval::check(ctx, "review", token, &call_key)?;
        let req_id = uuid::Uuid::new_v4().to_string();
        let req: review::Request = serde_json::from_value(json!({
            "thread": ctx.thread,
            "request": req_id,
            "paths": paths,
            "first": first,
            "second": second,
            "instruction": instruction,
            "claudeModel": claude_model,
            "codexModel": codex_model,
            "geminiModel": gemini_model,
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
    let language = crate::language::Language::read(ctx.root);
    let count = paths.len();
    let files = paths.join(", ");
    let default = language.text("Default", "기본값");
    let (first, second) = (first.unwrap_or(default), second.unwrap_or(default));
    let instruction = if instruction.is_empty() {
        language.text("(none)", "(없음)")
    } else {
        instruction
    };
    approval::ask(
        ctx,
        approval::Ask {
            tool: "review",
            call: &call_key,
            title: if count == 1 { language.fill("Start cross-review · {count} file","상호 리뷰 시작 · {count}개 파일",&[
("count", &count),
],
) } else { language.fill("Start cross-review · {count} files","상호 리뷰 시작 · {count}개 파일",&[
("count", &count),
],
) },
            details: language.fill(
"Files: {files}\nFirst reviewer: {first}\nSecond reviewer: {second}\nInstructions: {instruction}",
"대상 파일: {files}\n첫 리뷰어: {first}\n두 번째 리뷰어: {second}\n지시사항: {instruction}",
&[
("files", &files),
("first", &first),
("second", &second),
("instruction", &instruction),
],
),
            operation: "create",
        },
        None,
    )
}

#[cfg(test)]
#[path = "review_tests.rs"]
mod tests;
