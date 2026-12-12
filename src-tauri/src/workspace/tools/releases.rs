use super::{error, word, Context, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

const APPROVAL_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS app_update_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM app_update_approvals WHERE expires<unixepoch()";

pub(super) fn call(ctx: &Context, args: &Value) -> Result<Value> {
    let isolated = crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some();
    call_with(
        ctx,
        args,
        isolated,
        &crate::storage::release_status_for_tool,
        &crate::storage::install_release,
    )
}

pub(super) fn call_with(
    ctx: &Context,
    args: &Value,
    isolated: bool,
    status_check: &dyn Fn() -> Result<Option<String>>,
    installer: &dyn Fn(&str) -> Result<()>,
) -> Result<Value> {
    match word(args, "action").as_str() {
        "" | "status" => {
            let version = status_check()?;
            Ok(json!({
                "available": version.is_some(),
                "version": version,
                "isolated": isolated,
            }))
        }
        "install" => install(ctx, args, isolated, status_check, installer),
        _ => Err("Choose action: status or install.".into()),
    }
}

fn install(
    ctx: &Context,
    args: &Value,
    isolated: bool,
    status_check: &dyn Fn() -> Result<Option<String>>,
    installer: &dyn Fn(&str) -> Result<()>,
) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot install updates.".into());
    }
    if isolated {
        return Err("Updates are disabled for isolated profiles.".into());
    }
    let version = args["version"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the update version to install.")?;
    if let Some(latest) = status_check()? {
        if latest != version {
            return Err("The available version changed. Check update status again.".into());
        }
    }
    ctx.db.execute_batch(APPROVAL_SCHEMA).map_err(error)?;
    let call_key = json!({
        "action": "install",
        "version": version,
    })
    .to_string();
    if let Some(token) = args["confirmToken"].as_str() {
        let used: Option<String> = ctx
            .db
            .query_row(
                "DELETE FROM app_update_approvals WHERE token=? AND thread=? AND call=? AND expires>=unixepoch() RETURNING token",
                params![token, ctx.thread, call_key],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        if used.is_none() {
            return Err("This approval expired or does not match the request. Ask again.".into());
        }
        installer(version)?;
        return Ok(json!({
            "installed": true,
            "version": version,
        }));
    }
    let token = uuid::Uuid::new_v4().to_string();
    ctx.db
        .execute(
            "INSERT INTO app_update_approvals(token,thread,call,expires) VALUES(?,?,?,unixepoch()+600)",
            params![token, ctx.thread, call_key],
        )
        .map_err(error)?;
    Ok(json!({
        "approvalRequired": {
            "title": format!("앱 업데이트 설치 · v{version}"),
            "details": format!("설치할 버전: {version}"),
            "operation": "update",
            "token": token,
        }
    }))
}

#[cfg(test)]
#[path = "releases_tests.rs"]
mod tests;
