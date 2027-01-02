use super::{error, Context, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

const MISMATCH: &str = "This approval expired or does not match the request. Ask again.";

pub(super) fn check(ctx: &Context, tool: &str, token: &str, call: &str) -> Result<Option<String>> {
    ctx.db
        .query_row(
            "DELETE FROM tool_approvals WHERE token=? AND thread_id=? AND tool=? AND call=? AND expires>=unixepoch() RETURNING ticket",
            params![token, ctx.thread, tool, call],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?
        .ok_or_else(|| MISMATCH.to_owned())
}

pub(super) struct Ask<'a> {
    pub tool: &'a str,
    pub call: &'a str,
    pub title: String,
    pub details: String,
    pub operation: &'a str,
}

pub(super) fn ask(ctx: &Context, ask: Ask, ticket: Option<&str>) -> Result<Value> {
    let token = uuid::Uuid::new_v4().to_string();
    ctx.db
        .execute_batch("DELETE FROM tool_approvals WHERE expires<unixepoch()")
        .map_err(error)?;
    ctx.db
        .execute(
            "INSERT INTO tool_approvals(token,thread_id,tool,call,ticket,expires) VALUES(?,?,?,?,?,unixepoch()+600)",
            params![token, ctx.thread, ask.tool, ask.call, ticket],
        )
        .map_err(error)?;
    Ok(json!({"approvalRequired": {
        "title": ask.title,
        "details": ask.details,
        "operation": ask.operation,
        "token": token,
    }}))
}

pub(super) fn granted(ctx: &Context, args: &Value, request: Ask) -> Result<Option<Value>> {
    match args["confirmToken"].as_str() {
        Some(token) => check(ctx, request.tool, token, request.call).map(|_| None),
        None => ask(ctx, request, None).map(Some),
    }
}

#[cfg(test)]
#[path = "approval_tests.rs"]
mod tests;
