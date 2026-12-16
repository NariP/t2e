use super::{error, Context, Result};
use crate::organizations::background::{handle, Action};
use serde_json::{json, Value};
use std::path::PathBuf;
fn program() -> Result<PathBuf> {
    if cfg!(test) {
        Ok("/usr/bin/true".into())
    } else {
        std::env::current_exe().map_err(error)
    }
}
fn state(ctx: &Context, action: Action) -> Result<Value> {
    handle(ctx.root, ctx.thread, action, &program()?)
}
pub(super) fn list(ctx: &Context) -> Result<Value> {
    let current = state(ctx, Action::List)?;
    Ok(json!({"jobs":current["jobs"],"scripts":current["recipes"]}))
}
pub(super) fn run(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot run background scripts.".into());
    }
    let scripts = state(ctx, Action::List)?["recipes"].clone();
    let name = args["command"].as_str().unwrap_or("").trim();
    let Some(script) = scripts[name].as_str() else {
        let names: Vec<_> = scripts
            .as_object()
            .into_iter()
            .flat_map(|all| all.keys().cloned())
            .collect();
        return Err(format!(
            "t2e runs only this project's package.json scripts in the background, by name. Scripts: {}.",
            if names.is_empty() {
                "none".to_owned()
            } else {
                names.join(", ")
            }
        ));
    };
    let id = args["requestId"].as_str().unwrap_or("");
    let action: Action = serde_json::from_value(json!({
        "expected":script,
        "id":id,
        "op":"submit",
        "recipe":name,
    }))
    .map_err(|_| "requestId must be a UUID.".to_owned())?;
    state(ctx, action)?;
    Ok(json!({
        "instruction":"End this turn. The result automatically resumes this conversation. Use wait_for only to specify a reason, group or deadline.",
        "jobId":id,
        "queued":true,
    }))
}
pub(super) fn stop(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot stop background scripts.".into());
    }
    let id = args["jobId"].as_str().unwrap_or("");
    let action: Action = serde_json::from_value(json!({"id":id,"op":"stop"}))
        .map_err(|_| "jobId must be the id background_run returned.".to_owned())?;
    state(ctx, action)?;
    Ok(json!({"jobId":id,"stopped":true}))
}
