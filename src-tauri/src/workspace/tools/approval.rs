use super::{error, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS tool_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,tool TEXT NOT NULL DEFAULT '',call TEXT NOT NULL,ticket TEXT,expires INTEGER NOT NULL)";
const MISMATCH: &str = "This approval expired or does not match the request. Ask again.";
const LEGACY: [&str; 12] = [
    "app_update_approvals",
    "connector_approvals",
    "deploy_approvals",
    "external_session_approvals",
    "inbox_reply_approvals",
    "migration_approvals",
    "mutual_review_approvals",
    "preview_approvals",
    "project_output_approvals",
    "project_reconnect_approvals",
    "project_manage_approvals",
    "settings_approvals",
];

fn exists(db: &Connection, table: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)",
        [table],
        |r| r.get(0),
    )
    .map_err(error)
}

pub(in crate::workspace) fn install(db: &Connection) -> Result<()> {
    db.execute_batch(SCHEMA).map_err(error)?;
    for (column, statement) in [
        (
            "tool",
            "ALTER TABLE tool_approvals ADD COLUMN tool TEXT NOT NULL DEFAULT ''",
        ),
        (
            "ticket",
            "ALTER TABLE tool_approvals ADD COLUMN ticket TEXT",
        ),
    ] {
        let present: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('tool_approvals') WHERE name=?)",
                [column],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !present {
            db.execute_batch(statement).map_err(error)?;
        }
    }
    let cards: Option<String> = db
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='project_folder_cards'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if cards.is_some_and(|sql| sql.contains("project_manage_approvals")) {
        db.execute_batch("DROP TABLE project_folder_cards")
            .map_err(error)?;
    }
    for table in LEGACY {
        if !exists(db, table)? {
            continue;
        }
        let live: bool = db
            .query_row(
                &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE expires>=unixepoch())"),
                [],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !live {
            db.execute_batch(&format!("DROP TABLE {table}"))
                .map_err(error)?;
        }
    }
    Ok(())
}

pub(super) fn check(ctx: &Context, tool: &str, token: &str, call: &str) -> Result<Option<String>> {
    ctx.db
        .query_row(
            "DELETE FROM tool_approvals WHERE token=? AND thread=? AND tool=? AND call=? AND expires>=unixepoch() RETURNING ticket",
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
            "INSERT INTO tool_approvals(token,thread,tool,call,ticket,expires) VALUES(?,?,?,?,?,unixepoch()+600)",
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
