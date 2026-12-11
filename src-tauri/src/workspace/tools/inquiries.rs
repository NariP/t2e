use super::{error, word, Context, Effect, Result, Scope};
use crate::workspace::model::relay;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

fn message_body(db: &Connection, thread: &str, value: &Value) -> Result<Option<String>> {
    if value.is_null() {
        return Ok(None);
    }
    let id = value
        .as_i64()
        .or_else(|| value.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
        .ok_or("Provide a real user message ID from this conversation.")?;
    let body: Option<String> = db
        .query_row(
            "SELECT body FROM messages WHERE thread=? AND id=? AND role='user'",
            params![thread, id],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    let Some(body) = body else {
        return Err("Provide a real user message ID from this conversation.".into());
    };
    Ok(Some(body))
}

fn find(ctx: &Context, args: &Value) -> Result<Value> {
    let _ = message_body(ctx.db, ctx.thread, &args["messageId"])?;
    let hint = word(args, "targetHint");
    let listed = relay::targets(ctx.db, ctx.thread)?;
    let mut candidates: Vec<Value> = listed
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| {
            hint.is_empty()
                || row["title"]
                    .as_str()
                    .is_some_and(|t| t.to_lowercase().contains(&hint))
                || row["spaceName"]
                    .as_str()
                    .is_some_and(|n| n.to_lowercase().contains(&hint))
        })
        .cloned()
        .collect();
    if !hint.is_empty() {
        candidates.sort_by_key(|row| {
            let exact = row["title"]
                .as_str()
                .is_some_and(|t| t.eq_ignore_ascii_case(&hint))
                || row["spaceName"]
                    .as_str()
                    .is_some_and(|n| n.eq_ignore_ascii_case(&hint));
            (!exact, row["title"].as_str().unwrap_or("").to_owned())
        });
    }
    let recommended = if !hint.is_empty() {
        candidates
            .first()
            .and_then(|row| row["id"].as_str())
            .map(|id| json!(id))
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    Ok(json!({
        "candidates": candidates,
        "recommended": recommended,
    }))
}

fn send(ctx: &Context, action: &str, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot send inquiries.".into());
    }
    let target = args["targetId"]
        .as_str()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .ok_or("Choose a target conversation ID (targetId).")?;
    let from_message = message_body(ctx.db, ctx.thread, &args["messageId"])?;
    let instruction = args["instruction"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or(from_message)
        .ok_or("Provide an instruction or a valid user messageId.")?;
    let request = args["requestId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    relay::send_action(
        ctx.db,
        ctx.thread,
        target,
        action,
        &instruction,
        &request,
        ctx.options.clone(),
    )?;
    if action == "ask" {
        (ctx.notify)(Effect::Drain(target));
    }
    Ok(json!({
        "id": request,
        "target": target,
        "state": if action == "notify" { "done" } else { "queued" },
    }))
}

pub(super) fn call(ctx: &Context, _scope: &Scope, args: &Value) -> Result<Value> {
    match word(args, "operation").as_str() {
        "find" => find(ctx, args),
        "ask" => send(ctx, "ask", args),
        "notify" => send(ctx, "notify", args),
        "status" => Ok(json!({ "inquiries": relay::receipts(ctx.db, ctx.thread)? })),
        "cancel" => {
            if ctx.read_only {
                return Err("This conversation is read-only; it cannot cancel inquiries.".into());
            }
            let id = args["id"]
                .as_str()
                .or_else(|| args["requestId"].as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("Provide the inquiry id to cancel.")?;
            relay::cancel(ctx.db, ctx.thread, id)
        }
        _ => Err("Choose operation find, ask, notify, status or cancel.".into()),
    }
}

#[cfg(test)]
#[path = "inquiries_tests.rs"]
mod tests;
