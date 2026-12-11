use super::{Context, Result};
use serde_json::Value;

pub(super) fn call(ctx: &Context, args: &Value) -> Result<Value> {
    let operation = args["operation"].as_str().unwrap_or("").trim();
    match operation {
        "state" => crate::organizations::renderer_git::chat_state(ctx.root, ctx.thread),
        "diff" | "changes" => crate::organizations::renderer_git::chat_diff(ctx.root, ctx.thread),
        _ if ctx.read_only => {
            Err("This conversation is read-only; git can only read state and diff here.".into())
        }
        _ => crate::organizations::git_actions::chat_step(ctx.root, ctx.thread, operation, args),
    }
}

#[cfg(test)]
#[path = "git_tests.rs"]
mod tests;
