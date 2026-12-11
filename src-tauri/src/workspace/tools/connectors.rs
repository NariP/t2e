use super::{error, Context, Result, Scope};
use crate::profile::ProfileRoot;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS connector_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM connector_approvals WHERE expires<unixepoch()";

const NO_ORG: &str = "Choose the account tag (org) for this connector.";

pub(super) fn context(
    root: &std::path::Path,
    scope: &Scope,
    args: &Value,
) -> Result<Option<Value>> {
    let org = if !scope.org.is_empty() {
        scope.org.as_str()
    } else {
        let Some(org) = args["org"]
            .as_str()
            .map(str::trim)
            .filter(|o| !o.is_empty())
        else {
            return Ok(None);
        };
        crate::today::dialogue::privacy(root, org)?;
        org
    };
    Ok(Some(
        json!({"organization": org, "project": scope.project.then(|| scope.space.clone())}),
    ))
}

fn choose_organization(profile: &ProfileRoot) -> Result<Value> {
    let directory = profile.read("organizations").map_err(error)?;
    let preferences = profile.read("preferences").map_err(error)?;
    let privacy = preferences.as_ref().map(|p| &p["privacy"]);
    let hidden = |id: &Value| {
        privacy.is_some_and(|p| {
            p["enabled"] == true
                && p["organizations"]
                    .as_array()
                    .is_some_and(|rows| rows.contains(id))
        })
    };
    let rows: Vec<(&str, &str)> = directory
        .as_ref()
        .and_then(|d| d["organizations"].as_array())
        .into_iter()
        .flatten()
        .filter(|o| !hidden(&o["id"]))
        .filter_map(|o| {
            let id = o["id"].as_str()?;
            Some((id, o["name"].as_str().unwrap_or(id)))
        })
        .collect();
    let choices: Vec<Value> = rows
        .iter()
        .map(|(id, name)| {
            let shared = rows.iter().filter(|(_, n)| n == name).count() > 1;
            let label = if shared {
                format!("{name} ({id})")
            } else {
                (*name).to_owned()
            };
            json!({"label": label, "value": id})
        })
        .collect();
    if choices.is_empty() {
        return Err(NO_ORG.into());
    }
    Ok(json!({"questionRequired": {
        "question": "어느 조직의 커넥터를 쓸까요?",
        "field": "org",
        "choices": choices,
    }}))
}

fn account_label(settings: &Value, id: &str) -> Value {
    let label = settings["accounts"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| a["id"] == id)
        .and_then(|a| a["label"].as_str())
        .unwrap_or(id);
    json!({"id": id, "label": label})
}

fn accounts(settings: &Value, org: &str, id: &str) -> Result<Option<(Option<String>, Value)>> {
    let Some(choice) = crate::organizations::connector::account_choice(settings, org, id)? else {
        return Ok(None);
    };
    let candidates = choice
        .candidates
        .iter()
        .map(|c| account_label(settings, c))
        .collect();
    Ok(Some((choice.chosen, candidates)))
}

pub(super) fn installed(ctx: &Context, context: &Value) -> Result<Vec<Value>> {
    let listed = crate::artifacts::handle(ctx.root, json!({"op":"list","context":context}))?;
    Ok(listed
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["bundle"]["manifest"]["kind"] == "connector")
        .cloned()
        .collect())
}

fn summary(item: &Value, context: &Value, settings: &Value) -> Result<Value> {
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
    let org = context["organization"].as_str().unwrap_or("");
    if let Some((chosen, candidates)) = accounts(settings, org, item["id"].as_str().unwrap_or(""))?
    {
        entry["account"] = chosen.map_or(Value::Null, |id| account_label(settings, &id));
        entry["accounts"] = candidates;
    }
    Ok(entry)
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let root = ProfileRoot(ctx.root.to_path_buf());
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
    let profile = ProfileRoot(ctx.root.to_path_buf());
    let Some(context) = context(ctx.root, scope, args)? else {
        return choose_organization(&profile);
    };
    let items = installed(ctx, &context)?;
    let settings = profile
        .read("organizations")
        .map_err(error)?
        .unwrap_or_else(|| json!({}));
    let Some(id) = args["connectorId"].as_str() else {
        if args.get("action").is_some() {
            return Err("Name the connectorId to run an action.".into());
        }
        let connectors = items
            .iter()
            .map(|i| summary(i, &context, &settings))
            .collect::<Result<Vec<_>>>()?;
        return Ok(json!({ "connectors": connectors }));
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
    let account = match args["account"].as_str() {
        Some(chosen) => Some(chosen.to_owned()),
        None => match accounts(
            &settings,
            context["organization"].as_str().unwrap_or(""),
            id,
        )? {
            None => None,
            Some((Some(chosen), _)) => Some(chosen),
            Some((None, candidates)) => {
                return Ok(json!({
                    "error": "Choose the account for this connector: pass account with one of these ids.",
                    "accounts": candidates,
                }))
            }
        },
    };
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
                let shown = account_label(&settings, account);
                details.push(format!(
                    "계정: {}",
                    shown["label"].as_str().unwrap_or(account)
                ));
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
