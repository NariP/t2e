use super::{error, organization, word, Context, Result, Scope};
use crate::{inbox::model::Action, profile::ProfileRoot};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

pub(super) fn call(ctx: &Context, scope: &Scope, action: &str, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot modify notifications.".into());
    }
    let org = organization(ctx.root, scope, args)?;
    let notice_id = args["noticeId"]
        .as_i64()
        .ok_or("Name the noticeId from notices.")?;
    match action {
        "inbox_mark" => mark(ctx, &org, notice_id, args),
        "inbox_todo" => todo(ctx, scope, &org, notice_id, args),
        _ => Err(format!("{action} is not a notification management tool.")),
    }
}

fn act(ctx: &Context, request: Action) -> Result<Value> {
    crate::inbox::act(&ProfileRoot(ctx.root.to_path_buf()), request)
}

fn mark(ctx: &Context, org: &str, notice_id: i64, args: &Value) -> Result<Value> {
    let sub = word(args, "action");
    match sub.as_str() {
        "read" | "unread" | "archive" | "skip" => {
            act(
                ctx,
                Action::Mark {
                    organization: org.to_owned(),
                    id: notice_id,
                    action: sub.clone(),
                },
            )?;
            Ok(json!({
                "org": org,
                "noticeId": notice_id,
                "action": sub,
                "updated": true,
            }))
        }
        "unarchive" => {
            act(
                ctx,
                Action::Mark {
                    organization: org.to_owned(),
                    id: notice_id,
                    action: "restore".into(),
                },
            )?;
            Ok(json!({
                "org": org,
                "noticeId": notice_id,
                "action": "unarchive",
                "updated": true,
            }))
        }
        "remove" => {
            act(
                ctx,
                Action::Mark {
                    organization: org.to_owned(),
                    id: notice_id,
                    action: "skip".into(),
                },
            )?;
            Ok(json!({
                "org": org,
                "noticeId": notice_id,
                "action": "remove",
                "updated": true,
            }))
        }
        "open" => {
            let service = act(
                ctx,
                Action::Service {
                    organization: org.to_owned(),
                    id: notice_id,
                },
            )?;
            let service_name = service.as_str().unwrap_or("");
            let row: Option<(Option<String>, String)> = ctx
                .db
                .query_row(
                    "SELECT n.url, s.config FROM notices n JOIN inbox_sources s ON s.id=n.inbox_source_id WHERE n.id=?",
                    [notice_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(error)?;
            let notice_url = row
                .as_ref()
                .and_then(|(u, _)| u.clone())
                .filter(|u| !u.trim().is_empty());
            let connector_id = row
                .and_then(|(_, cfg)| serde_json::from_str::<Value>(&cfg).ok())
                .and_then(|v| v["connector"].as_str().map(str::to_owned))
                .filter(|c| !c.trim().is_empty());
            let connector_url = connector_id.and_then(|cid| {
                crate::artifacts::handle(ctx.root, json!({"op":"list","context":null}))
                    .ok()
                    .and_then(|items| {
                        items.as_array().and_then(|arr| {
                            arr.iter()
                                .find(|item| item["id"].as_str() == Some(cid.as_str()))
                                .and_then(|item| {
                                    item["bundle"]["manifest"]["homeUrl"]
                                        .as_str()
                                        .or_else(|| item["bundle"]["manifest"]["loginUrl"].as_str())
                                        .map(str::to_owned)
                                })
                        })
                    })
            });
            let url = notice_url.or(connector_url);
            Ok(json!({
                "org": org,
                "noticeId": notice_id,
                "action": "open",
                "service": service_name,
                "url": url,
            }))
        }
        _ => Err("Choose action: read, unread, archive, unarchive, remove or open.".into()),
    }
}

fn todo(ctx: &Context, scope: &Scope, org: &str, notice_id: i64, args: &Value) -> Result<Value> {
    let title = args["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let body = args["body"]
        .as_str()
        .or_else(|| args["content"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let day = args["date"]
        .as_str()
        .or_else(|| args["day"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| chrono::Local::now().format("%Y-%m-%d").to_string());
    let attach_project = if scope.project {
        if let Some(requested) = args.get("projectId").filter(|v| !v.is_null()) {
            if requested.as_str().map(str::trim) != Some(scope.space.as_str()) {
                return Err("Choose this project or omit projectId.".into());
            }
        }
        Some(scope.space.clone())
    } else if let Some(requested) = args.get("projectId").filter(|v| !v.is_null()) {
        let pid = requested
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("Invalid projectId.")?;
        let allowed: bool = ctx
            .db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND kind='project' AND org=? AND connected=1)",
                params![pid, org],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !allowed {
            return Err("The project is unavailable in this organization.".into());
        }
        Some(pid.to_owned())
    } else {
        None
    };
    let created = act(
        ctx,
        Action::Todo {
            title,
            body,
            organization: org.to_owned(),
            id: notice_id,
            day,
        },
    )?;
    let todo_id = created["id"].as_i64().ok_or("Failed to create todo.")?;
    if let Some(project_id) = &attach_project {
        ctx.db
            .execute(
                "UPDATE journal SET project_id=? WHERE id=? AND org=? AND kind='todo'",
                params![project_id, todo_id, org],
            )
            .map_err(error)?;
    }
    let lookup = act(
        ctx,
        Action::TodoLookup {
            organization: org.to_owned(),
            id: notice_id,
        },
    )?;
    Ok(json!({
        "org": org,
        "noticeId": notice_id,
        "todoId": todo_id,
        "projectId": attach_project,
        "sourceRef": lookup["sourceRef"],
        "todo": lookup,
    }))
}

#[cfg(test)]
#[path = "inbox_manage_tests.rs"]
mod tests;
