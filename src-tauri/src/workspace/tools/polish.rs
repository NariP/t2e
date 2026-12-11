use super::{error, organization, Context, Result, Scope};
use crate::profile::ProfileRoot;
use serde_json::{json, Value};

const MAX_TEXT_CHARS: usize = 20_000;
const MAX_OPTION_CHARS: usize = 500;

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let root = ProfileRoot(ctx.root.to_path_buf());
    call_with(ctx, scope, args, &mut |c| {
        crate::artifacts::run_local_action(&root, c)
    })
}

fn validate_text(args: &Value) -> Result<String> {
    let text = args["text"].as_str().ok_or("Provide text to polish.")?;
    if text.trim().is_empty() {
        return Err("Provide non-empty text to polish.".into());
    }
    if text.chars().count() > MAX_TEXT_CHARS {
        return Err(format!(
            "Text exceeds the {MAX_TEXT_CHARS} character limit for polish_text."
        ));
    }
    Ok(text.to_owned())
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

fn find_polish_connector<'a>(
    items: &'a [Value],
    requested_id: Option<&str>,
) -> Result<(&'a Value, &'static str)> {
    let connectors: Vec<&Value> = items
        .iter()
        .filter(|item| item["bundle"]["manifest"]["kind"] == "connector")
        .collect();
    if let Some(id) = requested_id {
        let item = connectors
            .into_iter()
            .find(|item| item["id"] == id)
            .ok_or("Requested polish connector is not installed in this conversation.")?;
        let manifest = &item["bundle"]["manifest"];
        let has_polish = manifest["actions"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|a| a["id"] == "polish");
        if manifest["provider"] == "geminiText" || has_polish {
            return Ok((item, "polish"));
        }
        return Err("Selected connector does not support polish_text.".into());
    }
    let item = connectors
        .into_iter()
        .find(|item| {
            let manifest = &item["bundle"]["manifest"];
            manifest["provider"] == "geminiText"
                || manifest["actions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|a| a["id"] == "polish")
        })
        .ok_or("Install the Gemini text editing (polish) connector first.")?;
    Ok((item, "polish"))
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    run: &mut dyn FnMut(Value) -> Result<Value>,
) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot run polish_text.".into());
    }
    let org = organization(ctx.root, scope, args)?;
    let text = validate_text(args)?;
    let style = optional_option(args, "style")?;
    let goal = optional_option(args, "goal")?;
    let requested_connector = optional_option(args, "connectorId")?;
    let humanize = args["humanize"].as_bool().unwrap_or_else(|| {
        style.as_deref().is_some_and(|s| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "humanize" | "natural" | "conversational"
            )
        })
    });

    let context = json!({
        "organization": org,
        "project": scope.project.then(|| scope.space.clone()),
    });
    let listed = crate::artifacts::handle(ctx.root, json!({"op": "list", "context": context}))?;
    let items = listed.as_array().map(Vec::as_slice).unwrap_or(&[]);
    let (item, action_id) = find_polish_connector(items, requested_connector.as_deref())?;
    let connector_id = item["id"]
        .as_str()
        .ok_or("Invalid polish connector entry.")?;
    let revision = item["revision"]
        .as_u64()
        .ok_or("Invalid polish connector revision.")?;

    let settings = ProfileRoot(ctx.root.to_path_buf())
        .read("organizations")
        .map_err(error)?
        .unwrap_or_else(|| json!({}));
    let secret_refs: Vec<String> = settings["accounts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| a["secretRef"].as_str().map(str::to_owned))
        .collect();

    let account = match args["account"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(chosen) => Some(chosen.to_owned()),
        None => {
            match crate::organizations::connector::account_choice(&settings, &org, connector_id)? {
                None => None,
                Some(choice) => match choice.chosen {
                    Some(chosen) => Some(chosen),
                    None if choice.candidates.is_empty() => None,
                    None => {
                        return Err(
                            "Choose an account for the polish connector by passing account.".into(),
                        )
                    }
                },
            }
        }
    };

    let safe_text = redact_secrets(&text, &secret_refs);
    let mut request = json!({
        "id": connector_id,
        "revision": revision,
        "action": action_id,
        "requestId": uuid::Uuid::new_v4(),
        "threadId": ctx.thread,
        "context": context,
        "mode": "allow",
        "confirmed": true,
        "body": {
            "text": safe_text,
            "humanize": humanize,
        },
    });
    if let Some(account) = &account {
        request["account"] = json!(account);
    }

    let result = run(request).map_err(|e| redact_secrets(&e, &secret_refs))?;
    let raw_polished = result["text"]
        .as_str()
        .ok_or("The polish connector did not return edited text.")?;
    let polished = redact_secrets(raw_polished, &secret_refs);
    Ok(json!({
        "text": polished,
        "model": result.get("model").cloned().unwrap_or(Value::Null),
        "tokens": result.get("tokens").cloned().unwrap_or(Value::Null),
        "org": org,
        "connectorId": connector_id,
        "humanize": humanize,
        "style": style,
        "goal": goal,
    }))
}

#[cfg(test)]
#[path = "polish_tests.rs"]
mod tests;
