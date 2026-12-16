use super::{Context, Result, Scope};
use serde_json::{json, Value};
use std::path::Path;

pub(super) trait MobileHost {
    fn human(&self, root: &Path, request: Value) -> Result<Value>;
    fn agent(&self, root: &Path, scope: &str, id: &str, request: Value) -> Result<Value>;
}

struct LiveMobile;

impl MobileHost for LiveMobile {
    fn human(&self, root: &Path, request: Value) -> Result<Value> {
        crate::simulator::request_human(root, request)
    }
    fn agent(&self, root: &Path, scope: &str, id: &str, request: Value) -> Result<Value> {
        crate::simulator::request_agent(root, scope, id, request)
    }
}

fn require_unit_coord(args: &Value, key: &str) -> Result<f64> {
    args[key]
        .as_f64()
        .filter(|v| v.is_finite() && (0.0..=1.0).contains(v))
        .ok_or_else(|| format!("Provide normalized {key} coordinate between 0 and 1."))
}

fn require_epoch(args: &Value) -> Result<i64> {
    args["epoch"]
        .as_i64()
        .or_else(|| args["epoch"].as_u64().and_then(|v| i64::try_from(v).ok()))
        .ok_or("Provide current session epoch.".into())
}

fn require_request_id(args: &Value) -> Result<&str> {
    args["requestId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128 && !s.chars().any(char::is_control))
        .ok_or("Provide unique requestId.".into())
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    call_with(ctx, scope, args, &LiveMobile)
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    host: &dyn MobileHost,
) -> Result<Value> {
    if !scope.org.is_empty() || args.get("org").is_some() {
        super::organization(ctx.root, scope, args)?;
    }
    let raw_op = super::word(args, "operation");
    let op = if raw_op.is_empty() {
        "status"
    } else {
        raw_op.as_str()
    };
    match op {
        "list" => host.human(ctx.root, json!({"action": "list"})),
        "status" => host.human(ctx.root, json!({"action": "sessions", "scope": ctx.thread})),
        "request" => {
            let id = args["id"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("Provide simulator session id.")?;
            let action = super::word(args, "action");
            if !matches!(
                action.as_str(),
                "frame" | "tap" | "swipe" | "text" | "home" | "back"
            ) {
                return Err(
                    "Choose mobile request action frame, tap, swipe, text, home, or back.".into(),
                );
            }
            if action != "frame" && ctx.read_only {
                return Err(
                    "This conversation is read-only; it can only list devices, check status, or read frames."
                        .into(),
                );
            }
            let payload = match action.as_str() {
                "frame" => json!({"action": "frame"}),
                "tap" => {
                    let x = require_unit_coord(args, "x")?;
                    let y = require_unit_coord(args, "y")?;
                    let epoch = require_epoch(args)?;
                    let request_id = require_request_id(args)?;
                    json!({
                        "action": "tap",
                        "x": x,
                        "y": y,
                        "epoch": epoch,
                        "requestId": request_id,
                    })
                }
                "swipe" => {
                    let x = require_unit_coord(args, "x")?;
                    let y = require_unit_coord(args, "y")?;
                    let to_x = require_unit_coord(args, "toX")?;
                    let to_y = require_unit_coord(args, "toY")?;
                    let epoch = require_epoch(args)?;
                    let request_id = require_request_id(args)?;
                    json!({
                        "action": "swipe",
                        "x": x,
                        "y": y,
                        "toX": to_x,
                        "toY": to_y,
                        "epoch": epoch,
                        "requestId": request_id,
                    })
                }
                "text" => {
                    let text = args["text"]
                        .as_str()
                        .filter(|s| !s.is_empty() && s.chars().count() <= 4000)
                        .ok_or("Provide text to enter on the simulator.")?;
                    let epoch = require_epoch(args)?;
                    let request_id = require_request_id(args)?;
                    json!({
                        "action": "text",
                        "text": text,
                        "epoch": epoch,
                        "requestId": request_id,
                    })
                }
                "home" | "back" => {
                    let epoch = require_epoch(args)?;
                    let request_id = require_request_id(args)?;
                    json!({
                        "action": action,
                        "epoch": epoch,
                        "requestId": request_id,
                    })
                }
                _ => unreachable!(),
            };
            let mut result = host.agent(ctx.root, ctx.thread, id, payload)?;
            if action == "frame" {
                let source = result
                    .as_object_mut()
                    .and_then(|object| object.remove("src"));
                let (mime, data) = source
                    .as_ref()
                    .and_then(Value::as_str)
                    .and_then(|src| src.strip_prefix("data:"))
                    .and_then(|src| src.split_once(";base64,"))
                    .filter(|(mime, data)| {
                        matches!(*mime, "image/png" | "image/jpeg") && !data.is_empty()
                    })
                    .ok_or("Invalid simulator frame.")?;
                result["image"] = json!({"mimeType": mime, "data": data});
            }
            Ok(result)
        }
        _ => Err("Choose mobile operation status, list, or request.".into()),
    }
}

#[cfg(test)]
#[path = "mobile_tests.rs"]
mod tests;
