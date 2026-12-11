use super::{Context, Result};
use serde_json::{json, Value};
pub(super) fn wait_for(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot register wait_for.".into());
    }
    use crate::jobs::WaitFor;
    let reason = args["reason"].as_str().unwrap_or("").trim();
    if reason.is_empty() || reason.chars().count() > 200 {
        return Err("reason must be 1 to 200 characters.".into());
    }
    let minutes = match args["timeoutMinutes"].as_i64() {
        Some(value) if !(1..=720).contains(&value) => {
            return Err("timeoutMinutes must be between 1 and 720.".into())
        }
        other => other,
    };
    let target = || {
        args["target"]
            .as_str()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
            .ok_or("target is required for this kind.")
    };
    let subject = match args["kind"].as_str() {
        Some("session") => WaitFor::Conversation { id: target()? },
        Some("background") => WaitFor::Background { id: target()? },
        Some("generation") => WaitFor::Generation { id: target()? },
        Some("time") => WaitFor::Timer {
            at: crate::jobs::clock() + minutes.unwrap_or(60) * 60,
        },
        _ => return Err("kind must be session, background, generation or time.".into()),
    };
    crate::jobs::park_conversation(ctx.root, ctx.thread, &subject, minutes, ctx.options)?;
    Ok(json!({
        "instruction":"End your turn now. t2e starts this conversation again with the result.",
        "waiting":true,
    }))
}
