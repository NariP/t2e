use super::{Context, Result};
use crate::profile::ProfileRoot;
use crate::workspace::{model::RunContext, Options};
use serde_json::{json, Value};

const MAX_OPTION_CHARS: usize = 500;

pub(super) fn call(ctx: &Context, args: &Value) -> Result<Value> {
    call_with(ctx, args, |run, options| {
        crate::workspace::run_one_shot_reporting(ctx.root, run, options)
    })
}

fn optional_option(args: &Value, key: &str) -> Result<Option<String>> {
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
    if s.chars().count() > MAX_OPTION_CHARS
        || s.chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err(format!(
            "{key} must be at most {MAX_OPTION_CHARS} characters without control characters."
        ));
    }
    Ok(Some(s.to_owned()))
}

fn redact_token_prefix(input: &str, prefix: &str, min_total_len: usize) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(idx) = rest.find(prefix) {
        out.push_str(&rest[..idx]);
        let after = &rest[idx..];
        let end = after
            .as_bytes()
            .iter()
            .position(|&b| !b.is_ascii_alphanumeric() && !matches!(b, b'-' | b'_' | b'.'))
            .unwrap_or(after.len());
        if end >= min_total_len {
            out.push_str("[REDACTED]");
        } else {
            out.push_str(&after[..end]);
        }
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

fn redact_bearer(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(idx) = rest.find("Bearer ") {
        out.push_str(&rest[..idx]);
        let after = &rest[idx + "Bearer ".len()..];
        let end = after
            .as_bytes()
            .iter()
            .position(|&b| b.is_ascii_whitespace() || !b.is_ascii())
            .unwrap_or(after.len());
        if end >= 4 {
            out.push_str("Bearer [REDACTED]");
        } else {
            out.push_str("Bearer ");
            out.push_str(&after[..end]);
        }
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

fn redact_secrets(input: &str, secret_refs: &[String]) -> String {
    let mut out = input.to_owned();
    for secret in secret_refs {
        if secret.len() >= 8 {
            out = out.replace(secret, "[REDACTED]");
        }
    }
    for (prefix, min_len) in [
        ("AIza", 16),
        ("sk-", 16),
        ("ghp_", 16),
        ("github_pat_", 16),
        ("xoxb-", 12),
        ("xoxp-", 12),
    ] {
        out = redact_token_prefix(&out, prefix, min_len);
    }
    redact_bearer(&out)
}

pub(super) fn call_with(
    ctx: &Context,
    args: &Value,
    run: impl FnOnce(RunContext, Options) -> Result<(String, String)>,
) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot run polish_text.".into());
    }
    let text = args["text"].as_str().unwrap_or_default();
    let style = optional_option(args, "style")?;
    let goal = optional_option(args, "goal")?;
    let humanize = args["humanize"].as_bool().unwrap_or_else(|| {
        style.as_deref().is_some_and(|s| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "humanize" | "natural" | "conversational"
            )
        })
    });
    let settings = ProfileRoot(ctx.root.to_path_buf())
        .read("organizations")
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|| json!({}));
    let secret_refs: Vec<String> = settings["accounts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| a["secretRef"].as_str().map(str::to_owned))
        .collect();
    let safe_text = redact_secrets(text, &secret_refs);
    let done = crate::text_polish::polish_with(ctx.root, &safe_text, humanize, run)
        .map_err(|e| redact_secrets(&e, &secret_refs))?;
    Ok(json!({
        "text": redact_secrets(&done.text, &secret_refs),
        "runner": done.runner,
        "model": done.model,
        "humanize": humanize,
        "style": style,
        "goal": goal,
    }))
}

#[cfg(test)]
#[path = "polish_tests.rs"]
mod tests;
