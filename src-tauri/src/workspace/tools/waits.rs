use super::{Context, Result};
use serde_json::{json, Value};
fn parse_single_wait(item: &Value, default_timer_at: i64) -> Result<crate::jobs::WaitFor> {
    use crate::jobs::WaitFor;
    let target = || {
        item["target"]
            .as_str()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
            .ok_or("target is required for this kind.")
    };
    let at = || match item.get("at") {
        None | Some(Value::Null) => Ok(default_timer_at),
        Some(Value::Number(n)) => n
            .as_i64()
            .ok_or_else(|| "at must be a valid timestamp.".to_owned()),
        Some(Value::String(s)) => chrono::DateTime::parse_from_rfc3339(s.trim())
            .map(|dt| dt.timestamp())
            .map_err(|_| "at must be an RFC3339 timestamp or unix seconds.".to_owned()),
        Some(_) => Err("at must be a timestamp.".into()),
    };
    match item["kind"].as_str() {
        Some("session") => Ok(WaitFor::Conversation { id: target()? }),
        Some("background") => Ok(WaitFor::Background { id: target()? }),
        Some("generation") => Ok(WaitFor::Generation { id: target()? }),
        Some("board" | "swarm_board" | "swarmBoard") => Ok(WaitFor::SwarmBoard { id: target()? }),
        Some("time") => Ok(WaitFor::Timer { at: at()? }),
        _ => Err("kind must be session, background, generation, board or time.".into()),
    }
}
fn parse_until(value: Option<&Value>) -> Result<Option<i64>> {
    let Some(val) = value.filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let ts = match val {
        Value::Number(n) => n.as_i64().ok_or("until must be a valid timestamp.")?,
        Value::String(s) => chrono::DateTime::parse_from_rfc3339(s.trim())
            .map(|dt| dt.timestamp())
            .map_err(|_| "until must be an RFC3339 timestamp or unix seconds.")?,
        _ => return Err("until must be an RFC3339 timestamp or unix seconds.".into()),
    };
    Ok(Some(ts))
}
pub(super) fn wait_for(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot register wait_for.".into());
    }
    use crate::jobs::{WaitFor, WaitPolicy};
    let reason = args["reason"].as_str().unwrap_or("").trim();
    if reason.is_empty() || reason.chars().count() > 200 {
        return Err("reason must be 1 to 200 characters.".into());
    }
    let until = parse_until(args.get("until"))?;
    let minutes = match args["timeoutMinutes"].as_i64() {
        Some(value) if !(1..=720).contains(&value) => {
            return Err("timeoutMinutes must be between 1 and 720.".into())
        }
        other => other,
    };
    if minutes.is_some() && until.is_some() {
        return Err("Provide either timeoutMinutes or until, not both.".into());
    }
    let default_timer_at =
        until.unwrap_or_else(|| crate::jobs::clock() + minutes.unwrap_or(60) * 60);
    let subject = if let Some(list) = args.get("targets").filter(|v| !v.is_null()) {
        let items = list
            .as_array()
            .ok_or("targets must be an array of wait objects.")?;
        if !(1..=16).contains(&items.len()) {
            return Err("targets must contain 1 to 16 entries.".into());
        }
        let policy = match args["policy"].as_str().unwrap_or("allSettled") {
            "allSettled" => WaitPolicy::AllSettled,
            "failFast" => WaitPolicy::FailFast,
            "any" => WaitPolicy::Any,
            _ => return Err("policy must be allSettled, failFast or any.".into()),
        };
        let mut targets = Vec::with_capacity(items.len());
        for item in items {
            targets.push(parse_single_wait(item, default_timer_at)?);
        }
        WaitFor::Group { policy, targets }
    } else {
        parse_single_wait(args, default_timer_at)?
    };
    crate::jobs::park_conversation_until(
        ctx.root,
        ctx.thread,
        &subject,
        minutes,
        until,
        ctx.options,
        reason,
    )?;
    Ok(json!({
        "instruction":"End your turn now. t2e starts this conversation again with the result.",
        "waiting":true,
    }))
}
