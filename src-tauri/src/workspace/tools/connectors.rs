use super::{error, Context, Result, Scope};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS connector_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM connector_approvals WHERE expires<unixepoch()";

fn context(scope: &Scope, args: &Value) -> Result<Value> {
    let org = if scope.org.is_empty() {
        args["org"]
            .as_str()
            .filter(|o| !o.is_empty())
            .ok_or("Choose the account tag (org) for this connector.")?
    } else {
        scope.org.as_str()
    };
    Ok(json!({"organization": org, "project": scope.project.then(|| scope.space.clone())}))
}

fn installed(ctx: &Context, context: &Value) -> Result<Vec<Value>> {
    let listed = crate::artifacts::handle(ctx.root, json!({"op":"list","context":context}))?;
    Ok(listed
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["bundle"]["manifest"]["kind"] == "connector")
        .cloned()
        .collect())
}

fn summary(item: &Value, context: &Value) -> Value {
    let manifest = &item["bundle"]["manifest"];
    let actions: Vec<Value> = manifest["actions"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|a| {
            let mut action = json!({"id":a["id"],"title":a["title"],"operation":a["operation"]});
            if a["inputs"].is_array() {
                action["inputs"] = a["inputs"].clone();
            }
            action
        })
        .collect();
    let mut entry = json!({
        "connectorId": item["id"],
        "name": manifest["name"],
        "revision": item["revision"],
        "org": context["organization"],
        "actions": actions,
    });
    if !context["project"].is_null() {
        entry["project"] = context["project"].clone();
    }
    entry
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let root = crate::profile::ProfileRoot(ctx.root.to_path_buf());
    call_with(ctx, scope, args, &mut |c| {
        crate::artifacts::run_local_action(&root, c)
    })
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    run: &mut dyn FnMut(Value) -> std::result::Result<Value, String>,
) -> Result<Value> {
    let context = context(scope, args)?;
    let items = installed(ctx, &context)?;
    let Some(id) = args["connectorId"].as_str() else {
        if args.get("action").is_some() {
            return Err("Name the connectorId to run an action.".into());
        }
        return Ok(
            json!({"connectors": items.iter().map(|i| summary(i, &context)).collect::<Vec<_>>()}),
        );
    };
    let item = items
        .iter()
        .find(|i| i["id"] == id)
        .ok_or("Unknown connector in this conversation. Call connector:{} for the list.")?;
    let manifest = &item["bundle"]["manifest"];
    let action_id = args["action"].as_str().ok_or("Choose an action id.")?;
    let action = manifest["actions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| a["id"] == action_id)
        .ok_or("Unknown action for this connector.")?;
    let operation = action["operation"].as_str().unwrap_or("read");
    if ctx.read_only && operation != "read" {
        return Err("This conversation is read-only; it can only run read actions.".into());
    }
    let input = args.get("input").filter(|v| !v.is_null()).cloned();
    let account = args["account"].as_str().map(str::to_owned);
    let key = json!({
        "id": id, "revision": item["revision"], "action": action_id,
        "context": context, "body": input, "account": account,
    })
    .to_string();
    ctx.db.execute_batch(SCHEMA).map_err(error)?;
    let confirmed = match args["confirmToken"].as_str() {
        Some(token) => {
            let used = ctx
                .db
                .query_row(
                    "DELETE FROM connector_approvals WHERE token=? AND thread=? AND call=? AND expires>=unixepoch() RETURNING token",
                    params![token, ctx.thread, key],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .map_err(error)?;
            if used.is_none() {
                return Err(
                    "This approval expired or does not match the request. Ask again.".into(),
                );
            }
            true
        }
        None => false,
    };
    let mut request = json!({
        "id": id, "revision": item["revision"], "action": action_id,
        "requestId": uuid::Uuid::new_v4(), "threadId": ctx.thread,
        "context": context, "mode": "allow", "confirmed": confirmed,
    });
    if let Some(body) = &input {
        request["body"] = body.clone();
    }
    if let Some(account) = &account {
        request["account"] = json!(account);
    }
    match run(request) {
        Ok(result) => Ok(json!({"result": result})),
        Err(e) if e == crate::artifacts::NEEDS_CONFIRMATION && !confirmed => {
            let token = uuid::Uuid::new_v4().to_string();
            ctx.db
                .execute(
                    "INSERT INTO connector_approvals(token,thread,call,expires) VALUES(?,?,?,unixepoch()+600)",
                    params![token, ctx.thread, key],
                )
                .map_err(error)?;
            let mut details = vec![format!("분류: {operation}")];
            if let Some(body) = &input {
                details.push(format!(
                    "입력: {}",
                    body.to_string().chars().take(1500).collect::<String>()
                ));
            }
            if let Some(account) = &account {
                details.push(format!("계정: {account}"));
            }
            Ok(json!({"approvalRequired": {
                "title": format!("{} · {}", manifest["name"].as_str().unwrap_or(""), action["title"].as_str().unwrap_or(action_id)),
                "details": details.join("\n"),
                "operation": operation,
                "token": token,
            }}))
        }
        Err(e) => Err(e),
    }
}

#[cfg(test)]
#[path = "connectors_tests.rs"]
mod tests;
