use super::{error, Context, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS tool_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM tool_approvals WHERE expires<unixepoch()";

pub(super) fn granted(
    ctx: &Context,
    args: &Value,
    call: &str,
    title: &str,
    details: &str,
) -> Result<Option<Value>> {
    ctx.db.execute_batch(SCHEMA).map_err(error)?;
    if let Some(token) = args["confirmToken"].as_str() {
        let used: Option<String> = ctx
            .db
            .query_row(
                "DELETE FROM tool_approvals WHERE token=? AND thread=? AND call=? AND expires>=unixepoch() RETURNING token",
                params![token, ctx.thread, call],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        return match used {
            Some(_) => Ok(None),
            None => Err("This approval expired or does not match the request. Ask again.".into()),
        };
    }
    let token = uuid::Uuid::new_v4().to_string();
    ctx.db
        .execute(
            "INSERT INTO tool_approvals(token,thread,call,expires) VALUES(?,?,?,unixepoch()+600)",
            params![token, ctx.thread, call],
        )
        .map_err(error)?;
    Ok(Some(json!({
        "approvalRequired": {"title": title, "details": details, "operation": "create", "token": token}
    })))
}
