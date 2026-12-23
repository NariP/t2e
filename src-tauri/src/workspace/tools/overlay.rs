use super::{error, word, Context, Result};
use crate::command_bar::{self, Change, Forget, WindowRef};
use crate::profile::ProfileRoot;
use serde_json::{json, Value};

const READ_ONLY: &str =
    "This conversation is read-only; it can only list the Tii Overlay settings.";

fn shown(root: &ProfileRoot, ctx: &Context) -> Result<Value> {
    serde_json::to_value(command_bar::read(root, ctx.db)?).map_err(error)
}

fn window(listed: &Value, args: &Value) -> Result<WindowRef> {
    let app = word(args, "appName");
    let title = args["windowTitle"].as_str();
    let mut matches = listed["settings"]["windows"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|kept| {
            kept["appName"]
                .as_str()
                .is_some_and(|name| name.to_lowercase() == app)
        })
        .filter(|kept| title.is_none_or(|title| kept["windowTitle"] == title));
    let found = matches
        .next()
        .ok_or("No such selected window. Call list to see the selected windows.")?;
    if matches.next().is_some() {
        return Err("Several selected windows match; name windowTitle too.".into());
    }
    serde_json::from_value(found.clone()).map_err(error)
}

pub(super) fn call(ctx: &Context, args: &Value) -> Result<Value> {
    let root = ProfileRoot(ctx.root.to_path_buf());
    let action = word(args, "action");
    if matches!(action.as_str(), "" | "list") {
        return shown(&root, ctx);
    }
    if ctx.read_only {
        return Err(READ_ONLY.into());
    }
    let everything = args["all"] == true;
    let forgotten = match action.as_str() {
        "set" => {
            let mut fields = args.as_object().cloned().unwrap_or_default();
            fields.remove("action");
            fields.remove("confirmToken");
            if fields.is_empty() {
                return Err(
                    "Name at least one of enabled, shortcut, attachFrontmostWindow, remember, allowSecretApps, allowSelf."
                        .into(),
                );
            }
            let change: Change = serde_json::from_value(Value::Object(fields)).map_err(|_| {
                "set takes enabled, attachFrontmostWindow, remember, allowSecretApps, allowSelf (booleans) and shortcut (\"Alt+Space\" or \"Alt+Shift+Space\")."
            })?;
            command_bar::change(&root, change)?;
            None
        }
        "forget_window" if everything => Some(command_bar::forget(&root, ctx.db, Forget::Windows)?),
        "forget_window" => {
            let window = window(&shown(&root, ctx)?, args)?;
            Some(command_bar::forget(&root, ctx.db, Forget::Window(window))?)
        }
        "forget_request" if everything => {
            Some(command_bar::forget(&root, ctx.db, Forget::Requests)?)
        }
        "forget_request" => {
            let request = args["request"]
                .as_str()
                .filter(|request| !request.trim().is_empty())
                .ok_or("Name the request text from list, or pass all: true.")?;
            let removed = command_bar::forget(&root, ctx.db, Forget::Request(request.into()))?;
            if removed == 0 {
                return Err("No such remembered request. Call list to see them.".into());
            }
            Some(removed)
        }
        _ => return Err("Choose action: list, set, forget_window or forget_request.".into()),
    };
    command_bar::applied(&root);
    let mut result = shown(&root, ctx)?;
    result["updated"] = json!(true);
    if let Some(count) = forgotten {
        result["forgotten"] = json!(count);
    }
    Ok(result)
}

#[cfg(test)]
#[path = "overlay_tests.rs"]
mod tests;
