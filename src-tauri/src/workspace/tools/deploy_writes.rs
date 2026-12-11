use super::{error, organization, Context, Result, Scope};
use crate::profile::ProfileRoot;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS deploy_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,request TEXT NOT NULL,ticket TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM deploy_approvals WHERE expires<unixepoch()";

pub(super) type Prepare<'a> = &'a dyn Fn(&ProfileRoot, &str, &str, &str, &Value) -> Result<Value>;
pub(super) type Commit<'a> = &'a dyn Fn(&ProfileRoot, &str, &str, &str, &str) -> Result<Value>;

pub(super) fn call(ctx: &Context, scope: &Scope, action: &str, args: &Value) -> Result<Value> {
    use crate::renderer::deployment::commands::{chat_commit, chat_prepare};
    call_with(ctx, scope, action, args, &chat_prepare, &chat_commit)
}

fn label(action: &str, request: &Value) -> (String, &'static str) {
    let word = |key: &str| request[key].as_str().unwrap_or("").to_owned();
    match action {
        "github_actions" => (
            format!("배포 · GitHub Actions {}", word("action")),
            if request["action"] == "dispatch" {
                "create"
            } else {
                "update"
            },
        ),
        "cloud_builds" => (format!("배포 · Cloud Build {}", word("decision")), "update"),
        _ => (format!("배포 · 릴리스 {}", word("action")), "update"),
    }
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    action: &str,
    args: &Value,
    prepare: Prepare,
    commit: Commit,
) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; deployment changes are refused.".into());
    }
    let org = organization(ctx.root, scope, args)?;
    let account = args["accountId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Name the accountId. deployments:{} lists the saved accounts.")?;
    let request = args
        .get("request")
        .filter(|r| r.is_object())
        .ok_or("Give the change as a request object.")?;
    let root = ProfileRoot(ctx.root.to_path_buf());
    let key =
        json!({"service": action, "org": org, "account": account, "request": request}).to_string();
    ctx.db.execute_batch(SCHEMA).map_err(error)?;
    if let Some(token) = args["confirmToken"].as_str() {
        let ticket: Option<String> = ctx
            .db
            .query_row(
                "DELETE FROM deploy_approvals WHERE token=? AND thread=? AND request=? AND expires>=unixepoch() RETURNING ticket",
                params![token, ctx.thread, key],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        let ticket =
            ticket.ok_or("This approval expired or does not match the request. Ask again.")?;
        return commit(&root, &org, account, action, &ticket);
    }
    let mut preview = prepare(&root, &org, account, action, request)?;
    let ticket = preview["ticket"]
        .as_str()
        .ok_or("The deployment service did not prepare a confirmation.")?
        .to_owned();
    if let Some(fields) = preview.as_object_mut() {
        fields.remove("ticket");
    }
    let token = uuid::Uuid::new_v4().to_string();
    ctx.db
        .execute(
            "INSERT INTO deploy_approvals(token,thread,request,ticket,expires) VALUES(?,?,?,?,unixepoch()+600)",
            params![token, ctx.thread, key, ticket],
        )
        .map_err(error)?;
    let (title, operation) = label(action, request);
    let details: String = serde_json::to_string_pretty(&preview)
        .map_err(error)?
        .chars()
        .take(1500)
        .collect();
    Ok(json!({"approvalRequired": {
        "title": title,
        "details": details,
        "operation": operation,
        "token": token,
    }}))
}

#[cfg(test)]
#[path = "deploy_writes_tests.rs"]
mod tests;
