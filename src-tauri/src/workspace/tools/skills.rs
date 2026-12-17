use super::{Context, Result, Scope};
use crate::external_logs::skills;
use crate::profile::ProfileRoot;
use serde_json::{json, Value};

fn runner(ctx: &Context, args: &Value) -> Result<String> {
    if let Some(name) = args["runner"].as_str() {
        return Ok(name.to_owned());
    }
    serde_json::to_value(ctx.options.runner)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .ok_or_else(|| "Choose the runner whose skills to use.".into())
}

fn placed(mut row: Value) -> Value {
    row["scope"] = json!(if row["scope"] == "Project" {
        "project"
    } else {
        "global"
    });
    row
}

fn matching(rows: Vec<Value>, query: &str) -> Vec<Value> {
    let words: Vec<String> = query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty() && *word != "skill")
        .map(str::to_owned)
        .collect();
    if words.is_empty() {
        return rows;
    }
    let hits = |row: &Value| {
        let name = row["name"].as_str().unwrap_or("").to_lowercase();
        words.iter().filter(|word| name.contains(*word)).count()
    };
    let best = rows.iter().map(hits).max().unwrap_or(0);
    rows.into_iter()
        .filter(|row| best > 0 && hits(row) == best)
        .collect()
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let action = args["action"].as_str().unwrap_or("list");
    if matches!(action, "observe" | "proposals" | "verify" | "rank") {
        if matches!(action, "observe" | "verify") {
            if ctx.read_only {
                return Err("Read-only conversations cannot change proposals.".into());
            }
            super::bot_calls::writable(ctx.db, ctx.thread)?;
        }
        if scope.org.is_empty()
            || crate::today::dialogue::privacy(ctx.root, &scope.org)?.contains(&scope.space)
        {
            return Err("Choose a visible organization and conversation.".into());
        }
        return crate::skill_delivery::improvement::handle(
            ctx.db,
            &scope.org,
            &scope.space,
            ctx.thread,
            args,
        );
    }
    let runner = runner(ctx, args)?;
    let profile = ProfileRoot(ctx.root.to_path_buf());
    let project = scope.project.then(|| scope.space.clone());
    if action == "list" {
        let rows = skills::list_for(&profile, project.clone(), runner.clone())?;
        let query = args["query"].as_str().unwrap_or("");
        let mut result = json!({"runner": runner});
        if args["runner"].is_null() {
            let others = matching(skills::elsewhere(&profile, project, &runner, &rows)?, query);
            result["otherRunners"] = json!(others.into_iter().map(placed).collect::<Vec<_>>());
        }
        result["skills"] = json!(matching(rows, query)
            .into_iter()
            .map(placed)
            .collect::<Vec<_>>());
        return Ok(result);
    }
    if !matches!(action, "read" | "create" | "save" | "enable" | "disable") {
        return Err("skills action is list, read, create, save, enable, disable, observe, proposals, verify or rank.".into());
    }
    if action != "read" && ctx.read_only {
        return Err("This conversation is read-only; it can only list and read skills.".into());
    }
    let place = match args["scope"].as_str() {
        Some("project") => "Project",
        Some("global") | None => "User",
        _ => return Err("scope is project or global.".into()),
    };
    let change = serde_json::from_value(json!({
        "op": action,
        "scope": place,
        "folder": args["folder"].as_str().unwrap_or(""),
        "content": args["content"].as_str().unwrap_or(""),
        "revision": args["revision"].as_str().unwrap_or(""),
    }))
    .map_err(|e| e.to_string())?;
    skills::handle(&profile, project, runner, change)
}

#[cfg(test)]
#[path = "skills_tests.rs"]
mod tests;
