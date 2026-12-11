use super::{connectors, error, number, organization, word, Context, Result, Scope};
use crate::{inbox::model::Action, profile::ProfileRoot};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

const APPROVALS: &str = "CREATE TABLE IF NOT EXISTS inbox_reply_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,ticket TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM inbox_reply_approvals WHERE expires<unixepoch()";
const READ_ONLY: &str = "This conversation is read-only; it can only read notifications.";
const DETAILS: usize = 1500;

pub(super) fn call(ctx: &Context, scope: &Scope, action: &str, args: &Value) -> Result<Value> {
    let root = ProfileRoot(ctx.root.to_path_buf());
    let sending = std::env::var_os("T2E_PROFILE_ROOT").is_none();
    call_with(
        ctx,
        scope,
        action,
        args,
        &mut |c| crate::artifacts::run_local_action(&root, c),
        sending,
    )
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    action: &str,
    args: &Value,
    run: &mut dyn FnMut(Value) -> Result<Value>,
    sending: bool,
) -> Result<Value> {
    match action {
        "inbox_reply" => reply(ctx, scope, args, run, sending),
        "notice_rules" => rules(ctx, scope, args),
        "notification_sources" => sources(ctx, scope, args),
        "telegram_read" => telegram(ctx, scope, args, run),
        _ => Err(format!("{action} is not a notification tool.")),
    }
}

fn act(ctx: &Context, request: Action) -> Result<Value> {
    crate::inbox::act(&ProfileRoot(ctx.root.to_path_buf()), request)
}

fn writable(ctx: &Context) -> Result<()> {
    if ctx.read_only {
        return Err(READ_ONLY.into());
    }
    Ok(())
}

fn reply(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    run: &mut dyn FnMut(Value) -> Result<Value>,
    sending: bool,
) -> Result<Value> {
    writable(ctx)?;
    let org = organization(ctx.root, scope, args)?;
    let notice = args["noticeId"]
        .as_i64()
        .ok_or("Name the noticeId from notices.")?;
    let text = args["text"].as_str().unwrap_or("").trim().to_owned();
    if text.is_empty() {
        return Err("Write the reply text.".into());
    }
    let key = json!({"org": org, "notice": notice, "body": text}).to_string();
    ctx.db.execute_batch(APPROVALS).map_err(error)?;
    if let Some(token) = args["confirmToken"].as_str() {
        let ticket: String = ctx
            .db
            .query_row(
                "DELETE FROM inbox_reply_approvals WHERE token=? AND thread=? AND call=? AND expires>=unixepoch() RETURNING ticket",
                params![token, ctx.thread, key],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?
            .ok_or("This approval expired or does not match the request. Ask again.")?;
        if !sending {
            return Err("Live notification sending is disabled for an isolated profile".into());
        }
        crate::inbox::reply_with(&ProfileRoot(ctx.root.to_path_buf()), &org, &ticket, run)?;
        return Ok(json!({"org": org, "noticeId": notice, "sent": true}));
    }
    let draft = act(
        ctx,
        Action::DraftReply {
            organization: org,
            id: notice,
            text,
        },
    )?;
    let ticket = draft["ticket"].as_str().ok_or("The reply draft failed.")?;
    let token = uuid::Uuid::new_v4().to_string();
    ctx.db
        .execute(
            "INSERT INTO inbox_reply_approvals(token,thread,call,ticket,expires) VALUES(?,?,?,?,unixepoch()+600)",
            params![token, ctx.thread, key, ticket],
        )
        .map_err(error)?;
    let body: String = draft["body"]
        .as_str()
        .unwrap_or("")
        .chars()
        .take(DETAILS)
        .collect();
    Ok(json!({"approvalRequired": {
        "title": format!("알림 답장 · {}", draft["source"].as_str().unwrap_or("")),
        "details": format!("받는 곳: {}\n본문: {body}", draft["target"].as_str().unwrap_or("")),
        "operation": "create",
        "token": token,
    }}))
}

fn rules(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let org = organization(ctx.root, scope, args)?;
    let listed = || {
        act(
            ctx,
            Action::Rules {
                organization: org.clone(),
            },
        )
    };
    match word(args, "action").as_str() {
        "" | "list" => Ok(json!({"org": org, "rules": listed()?})),
        "add" => {
            writable(ctx)?;
            let (field, label) = (word(args, "field"), word(args, "label"));
            let term = args["term"].as_str().unwrap_or("").trim().to_owned();
            act(
                ctx,
                Action::Rule {
                    organization: org.clone(),
                    field: field.clone(),
                    term: term.clone(),
                    label,
                },
            )?;
            let rule = listed()?
                .as_array()
                .into_iter()
                .flatten()
                .find(|r| r["field"] == field.as_str() && r["term"] == term.as_str())
                .cloned()
                .ok_or("The rule was not saved.")?;
            Ok(json!({"org": org, "rule": rule}))
        }
        "remove" => {
            writable(ctx)?;
            let id = args["id"].as_i64().ok_or("Name the rule id from list.")?;
            if !listed()?
                .as_array()
                .into_iter()
                .flatten()
                .any(|r| r["id"] == id)
            {
                return Err("No such notification rule in this organization.".into());
            }
            act(
                ctx,
                Action::DeleteRule {
                    organization: org.clone(),
                    id,
                },
            )?;
            Ok(json!({"org": org, "removed": id}))
        }
        _ => Err("Choose action: list, add or remove.".into()),
    }
}

fn sources(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let org = organization(ctx.root, scope, args)?;
    let enabled = match word(args, "action").as_str() {
        "" | "list" => {
            let rows = act(
                ctx,
                Action::Sources {
                    organization: org.clone(),
                },
            )?;
            let sources: Vec<Value> = rows
                .as_array()
                .into_iter()
                .flatten()
                .map(|s| {
                    json!({
                        "id": s["id"], "name": s["name"], "service": s["service"],
                        "place": s["place"], "target": s["target"], "enabled": s["enabled"],
                        "lastChecked": s["lastChecked"], "partialSearch": s["partialSearch"],
                        "canReply": !s["replyAction"].is_null(),
                    })
                })
                .collect();
            return Ok(json!({"org": org, "sources": sources}));
        }
        "pause" => false,
        "resume" => true,
        _ => return Err("Choose action: list, pause or resume.".into()),
    };
    writable(ctx)?;
    let id = args["id"]
        .as_str()
        .ok_or("Name the source id from list.")?
        .to_owned();
    act(
        ctx,
        Action::SourceEnabled {
            organization: org.clone(),
            id: id.clone(),
            enabled,
        },
    )?;
    Ok(json!({"org": org, "id": id, "enabled": enabled}))
}

fn telegram(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    run: &mut dyn FnMut(Value) -> Result<Value>,
) -> Result<Value> {
    let context = connectors::context(ctx.root, scope, args)?
        .ok_or("Choose the account tag (org) for this request.")?;
    let connections: Vec<Value> = connectors::installed(ctx, &context)?
        .into_iter()
        .filter(|item| item["bundle"]["manifest"]["provider"] == "telegram")
        .collect();
    let chosen = match args["connectorId"].as_str() {
        Some(id) => connections
            .iter()
            .find(|c| c["id"] == id)
            .ok_or("That Telegram connection is not in this organization.")?,
        None => {
            match connections.as_slice() {
                [] => return Err(
                    "No Telegram account is connected for this organization. Connect one first."
                        .into(),
                ),
                [only] => only,
                _ => {
                    let choices: Vec<Value> = connections
                    .iter()
                    .map(|c| json!({"connectorId": c["id"], "name": c["bundle"]["manifest"]["name"]}))
                    .collect();
                    return Ok(json!({
                        "error": "Choose the Telegram connection: pass connectorId.",
                        "connections": choices,
                    }));
                }
            }
        }
    };
    let id = chosen["id"].clone();
    let mut request = json!({"connectorId": id, "action": "collect"});
    let target = args["target"].as_str().unwrap_or("").trim();
    if !target.is_empty() {
        request["input"] = json!({ "target": target });
    }
    for key in ["account", "org"] {
        if args[key].is_string() {
            request[key] = args[key].clone();
        }
    }
    let outcome = connectors::call_with(ctx, scope, &request, run)?;
    let Some(result) = outcome.get("result") else {
        return Ok(outcome);
    };
    let limit = number(args, "limit", 50, 120).max(1) as usize;
    let items = result["items"].as_array().cloned().unwrap_or_default();
    let more = items.len() > limit;
    let messages: Vec<Value> = items
        .into_iter()
        .take(limit)
        .map(|m| {
            json!({
                "peer": m["peer"], "kind": m["kind"], "chat": m["title"],
                "username": m["username"], "date": m["date"], "text": m["text"],
                "truncated": m["truncated"], "hasMedia": m["hasMedia"],
            })
        })
        .collect();
    Ok(json!({
        "org": context["organization"], "connectorId": id,
        "messages": messages, "more": more,
    }))
}

#[cfg(test)]
#[path = "inbox_tests.rs"]
mod tests;
