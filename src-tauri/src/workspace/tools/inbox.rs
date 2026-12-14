use super::{connectors, error, number, organization, word, Context, Result, Scope};
use crate::{
    inbox::{
        self, collector,
        model::{Action, Source},
    },
    profile::ProfileRoot,
};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

const APPROVALS: &str = "CREATE TABLE IF NOT EXISTS inbox_reply_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,ticket TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM inbox_reply_approvals WHERE expires<unixepoch()";
const READ_ONLY: &str = "This conversation is read-only; it can only read notifications.";
const DETAILS: usize = 1500;

pub(super) fn call(ctx: &Context, scope: &Scope, action: &str, args: &Value) -> Result<Value> {
    let root = ProfileRoot(ctx.root.to_path_buf());
    let sending = std::env::var_os("T2E_PROFILE_ROOT").is_none();
    if action == "notification_sources" && word(args, "action") == "collector" {
        writable(ctx)?;
        collector::ensure_scheduling()?;
    }
    call_with_collector(
        ctx,
        scope,
        action,
        args,
        &mut |c| crate::artifacts::run_local_action(&root, c),
        sending,
        &mut collector::configure,
    )
}

#[cfg(test)]
pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    action: &str,
    args: &Value,
    run: &mut dyn FnMut(Value) -> Result<Value>,
    sending: bool,
) -> Result<Value> {
    call_with_collector(ctx, scope, action, args, run, sending, &mut |_| {
        Err("System scheduling is unavailable in this environment".into())
    })
}

pub(super) fn call_with_collector(
    ctx: &Context,
    scope: &Scope,
    action: &str,
    args: &Value,
    run: &mut dyn FnMut(Value) -> Result<Value>,
    sending: bool,
    configure: &mut dyn FnMut(bool) -> Result<()>,
) -> Result<Value> {
    match action {
        "inbox_reply" => reply(ctx, scope, args, run, sending),
        "notice_rules" => rules(ctx, scope, args),
        "notification_sources" => sources(ctx, scope, args, run, sending, configure),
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

fn source_connectors(ctx: &Context, scope: &Scope, args: &Value) -> Result<Vec<Value>> {
    let context = connectors::context(ctx.root, scope, args)?
        .ok_or("Choose the account tag (org) for this request.")?;
    connectors::installed(ctx, &context)
}

fn action_ids<'a>(manifest: &'a Value, operation: &str) -> Vec<&'a str> {
    manifest["actions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|action| action["operation"] == operation)
        .filter_map(|action| action["id"].as_str())
        .collect()
}

fn service(manifest: &Value) -> &str {
    manifest["provider"]
        .as_str()
        .and_then(inbox::provider_service)
        .unwrap_or("generic")
}

fn candidates(ctx: &Context, scope: &Scope, args: &Value, org: &str) -> Result<Value> {
    let connectors: Vec<Value> = source_connectors(ctx, scope, args)?
        .iter()
        .filter_map(|item| {
            let manifest = &item["bundle"]["manifest"];
            let reads = action_ids(manifest, "read");
            if reads.is_empty() {
                return None;
            }
            Some(json!({
                "connectorId":item["id"], "revision":item["revision"], "name":manifest["name"],
                "provider":manifest["provider"], "service":service(manifest),
                "readActions":reads, "replyActions":action_ids(manifest,"create"),
            }))
        })
        .collect();
    let directory = ProfileRoot(ctx.root.to_path_buf())
        .read("organizations")
        .map_err(error)?
        .unwrap_or_default();
    let accounts: Vec<Value> = directory["accounts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|account| {
            account["owner"] == org
                || account["scope"]
                    .as_array()
                    .is_some_and(|ids| ids.iter().any(|id| id == org))
        })
        .map(|a| {
            json!({
                "id": a["id"].as_str(),
                "label": a["label"].as_str(),
                "service": a["service"].as_str(),
                "kind": a["kind"].as_str(),
                "needsReconnect": a["needsReconnect"].as_bool().unwrap_or(false)
            })
        })
        .collect();
    Ok(json!({"org":org,"connectors":connectors,"accounts":accounts}))
}

fn register(ctx: &Context, scope: &Scope, args: &Value, org: &str) -> Result<Value> {
    let connector = args["connectorId"]
        .as_str()
        .ok_or("Choose a connectorId from candidates.")?;
    let items = source_connectors(ctx, scope, args)?;
    let item = items
        .iter()
        .find(|c| c["id"] == connector)
        .ok_or("Choose an installed connector in this organization.")?;
    let manifest = &item["bundle"]["manifest"];
    let reads = action_ids(manifest, "read");
    let read_action = match args["readAction"].as_str() {
        Some(input) => input,
        None if reads.contains(&"collect") => "collect",
        None => match reads.as_slice() {
            [only] => *only,
            _ => return Err("Choose a readAction from candidates for this connector.".into()),
        },
    };
    let source = Source {
        connector: connector.to_owned(),
        revision: item["revision"]
            .as_u64()
            .ok_or("Missing connector revision.")?,
        name: args["name"]
            .as_str()
            .or_else(|| manifest["name"].as_str())
            .unwrap_or_default()
            .to_owned(),
        service: args["service"]
            .as_str()
            .unwrap_or_else(|| service(manifest))
            .to_owned(),
        read_action: read_action.to_owned(),
        reply_action: args["replyAction"].as_str().map(str::to_owned),
        account: args["account"].as_str().map(str::to_owned),
        target: args["target"].as_str().unwrap_or_default().to_owned(),
        place: args["place"].as_str().unwrap_or_default().to_owned(),
    };
    let saved = act(
        ctx,
        Action::SaveSource {
            organization: org.to_owned(),
            source,
        },
    )?;
    Ok(json!({"org":org,"source":saved}))
}

fn source_id(args: &Value) -> Result<&str> {
    args["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Name the source id from list.".into())
}

fn sync_sources(
    ctx: &Context,
    org: &str,
    args: &Value,
    run: &mut dyn FnMut(Value) -> Result<Value>,
    sending: bool,
) -> Result<Value> {
    if !sending {
        return Err("Live notification sync is disabled for an isolated profile".into());
    }
    let root = ProfileRoot(ctx.root.to_path_buf());
    if args.get("id").is_some() {
        let id = source_id(args)?;
        let count = inbox::sync_with(&root, org, id, run)?;
        return Ok(json!({"org":org,"synced":[{"id":id,"count":count}],"totalCount":count}));
    }
    let rows = act(
        ctx,
        Action::Sources {
            organization: org.to_owned(),
        },
    )?;
    let mut synced = Vec::new();
    let mut errors = Vec::new();
    let mut total = 0;
    for id in rows
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| s["enabled"] == true)
        .filter_map(|s| s["id"].as_str())
    {
        match inbox::sync_with(&root, org, id, &mut *run) {
            Ok(count) => {
                total += count;
                synced.push(json!({"id":id,"count":count}));
            }
            Err(reason) => errors.push(json!({"id":id,"error":reason})),
        }
    }
    if synced.is_empty() && errors.is_empty() {
        return Err("Register or resume a notification source in this organization first.".into());
    }
    Ok(json!({"org":org,"synced":synced,"errors":errors,"totalCount":total}))
}

fn sources(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    run: &mut dyn FnMut(Value) -> Result<Value>,
    sending: bool,
    configure: &mut dyn FnMut(bool) -> Result<()>,
) -> Result<Value> {
    let org = organization(ctx.root, scope, args)?;
    let action = word(args, "action");
    match action.as_str() {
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
            let status = collector::status(&inbox::database(ctx.root)?, &org)?;
            return Ok(json!({"org":org,"sources":sources,"collector":status}));
        }
        "candidates" => return candidates(ctx, scope, args, &org),
        _ => writable(ctx)?,
    }
    match action.as_str() {
        "register" => register(ctx, scope, args, &org),
        "remove" => {
            let id = source_id(args)?;
            act(
                ctx,
                Action::RemoveSource {
                    organization: org.clone(),
                    id: id.to_owned(),
                },
            )?;
            Ok(json!({"org":org,"removed":id}))
        }
        "pause" | "resume" => {
            let enabled = action == "resume";
            let id = source_id(args)?;
            act(
                ctx,
                Action::SourceEnabled {
                    organization: org.clone(),
                    id: id.to_owned(),
                    enabled,
                },
            )?;
            Ok(json!({"org":org,"id":id,"enabled":enabled}))
        }
        "sync" => sync_sources(ctx, &org, args, run, sending),
        "collector" => {
            let enabled = args["enabled"]
                .as_bool()
                .ok_or("Set enabled to true or false.")?;
            let status = collector::set_enabled(
                &ProfileRoot(ctx.root.to_path_buf()),
                &org,
                enabled,
                configure,
            )?;
            Ok(json!({"org":org,"collector":status}))
        }
        _ => Err(
            "Choose action: list, candidates, register, remove, pause, resume, sync or collector."
                .into(),
        ),
    }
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
