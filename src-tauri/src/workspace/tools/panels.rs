use super::{Context, Result, Scope};
use crate::renderer::terminals::Terminals;
use serde_json::{json, Value};

pub(super) const PANELS: [&str; 28] = [
    "deployments",
    "terminal",
    "chrome",
    "gmail",
    "google-calendar",
    "vault-add",
    "vault-import",
    "vault-transfer",
    "figma-login",
    "browser",
    "usage",
    "polish",
    "skills",
    "review",
    "weather",
    "changes",
    "memory",
    "artifacts",
    "settings",
    "todo",
    "journal",
    "create",
    "simulator",
    "mcp",
    "remote-control",
    "status",
    "tasks",
    "bot",
];

pub(super) fn opened(scope: &Scope, args: &Value, panel: &str, ui: Value) -> Value {
    let org = if scope.org.is_empty() {
        args["org"]
            .as_str()
            .filter(|o| !o.is_empty() && o.len() <= 64 && !o.chars().any(char::is_control))
            .map_or(Value::Null, |o| json!(o))
    } else {
        json!(scope.org)
    };
    json!({"panel": panel, "targetOrg": org, "ui": ui})
}

fn addon_panel(ctx: &Context, name: &str) -> Result<()> {
    let unknown = || format!("{name} is not a panel of an installed addon.");
    let mut parts = name.splitn(3, ':').skip(1);
    let (Some(addon), Some(panel)) = (parts.next(), parts.next()) else {
        return Err(unknown());
    };
    if addon.is_empty() || panel.is_empty() || panel.contains(':') {
        return Err(unknown());
    }
    let listed = crate::artifacts::handle(ctx.root, json!({"op":"list","context":null}))?;
    let found = listed.as_array().into_iter().flatten().any(|item| {
        item["id"] == addon
            && !item["origin"].is_null()
            && item["bundle"]["manifest"]["kind"] == "addon"
            && item["bundle"]["manifest"]["panels"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|p| p["id"] == panel)
    });
    if found {
        Ok(())
    } else {
        Err(unknown())
    }
}

pub(super) fn terminal_ui(scope: &Scope, terminals: &Terminals, id: &str) -> Result<Value> {
    if !scope.project || terminals.project(id).ok().as_deref() != Some(scope.space.as_str()) {
        return Err("Use a terminal of this conversation's project. Call terminal:{action:\"list\"} for its ids.".into());
    }
    Ok(json!({"projectId": scope.space, "id": id}))
}

pub(super) fn open(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    terminals: &Terminals,
) -> Result<Value> {
    if scope.org.is_empty() {
        if let Some(org) = args["org"]
            .as_str()
            .map(str::trim)
            .filter(|o| !o.is_empty())
        {
            crate::today::dialogue::privacy(ctx.root, org)?;
        }
    } else {
        crate::today::dialogue::privacy(ctx.root, &scope.org)?;
    }
    let panel = args["panel"].as_str().unwrap_or("").trim();
    if panel.starts_with("addon:") {
        addon_panel(ctx, panel)?;
    } else if !PANELS.contains(&panel) {
        return Err(format!(
            "Unknown panel. Panels: {}, or addon:<addon>:<panel> for an installed addon.",
            PANELS.join(", ")
        ));
    }
    let ui = args.get("ui").filter(|v| !v.is_null());
    let ui = match (panel, ui) {
        ("terminal", Some(ui)) => terminal_ui(scope, terminals, ui["id"].as_str().unwrap_or(""))?,
        (_, None) => Value::Null,
        (_, Some(_)) => return Err("ui is only for the terminal panel.".into()),
    };
    Ok(opened(scope, args, panel, ui))
}

#[cfg(test)]
#[path = "panels_tests.rs"]
mod tests;
