use super::{approval, error, word, Context, Result};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};

pub(super) fn call(ctx: &Context, args: &Value) -> Result<Value> {
    match word(args, "action").as_str() {
        "" | "status" => {
            let report = crate::migration::report::last(ctx.root)?;
            Ok(json!({ "report": report }))
        }
        "id_page" => id_page(ctx, args),
        "preview" => preview(ctx, args),
        "apply" => apply(ctx, args),
        "cancel" => cancel(ctx, args),
        _ => Err("Choose migration action: status, id_page, preview, apply or cancel.".into()),
    }
}

fn id_page(ctx: &Context, args: &Value) -> Result<Value> {
    let kind = args["kind"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the record kind to page.")?;
    let after = args["after"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let db = crate::migration::report::database(ctx.root, "migration_ids")?
        .ok_or("No ID history has been recorded in this profile.")?;
    let page = crate::migration::report::page(&db, kind, after, 50)?;
    serde_json::to_value(page).map_err(error)
}

fn preview(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot preview backups.".into());
    }
    let path = args["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the backup folder path.")?;
    let preview = crate::migration::preview_selected(ctx.root, Path::new(path))?;
    serde_json::to_value(preview).map_err(error)
}

fn apply(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot apply migrations.".into());
    }
    let ticket = args["ticket"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the preview ticket.")?;
    let organizations: BTreeMap<String, String> = args
        .get("organizations")
        .filter(|v| v.is_object())
        .cloned()
        .map(serde_json::from_value)
        .transpose()
        .map_err(|_| {
            "Provide organizations as a map of source organization ID to target organization ID."
        })?
        .ok_or(
            "Provide organizations as a map of source organization ID to target organization ID.",
        )?;
    let call_key = json!({
        "ticket": ticket,
        "organizations": organizations,
    })
    .to_string();
    if let Some(token) = args["confirmToken"].as_str() {
        let guard = crate::storage::maintenance::exclusive_for(ctx.root, Some(ctx.thread))?;
        approval::check(ctx, "migration", token, &call_key)?;
        let added = crate::migration::apply_locked(ctx.root, ticket, &organizations, guard)?;
        return Ok(json!({
            "ticket": ticket,
            "applied": true,
            "added": added,
        }));
    }
    let mapping = if organizations.is_empty() {
        "(none)".to_owned()
    } else {
        organizations
            .iter()
            .map(|(from, to)| format!("{from} -> {to}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    approval::ask(
        ctx,
        approval::Ask {
            tool: "migration",
            call: &call_key,
            title: "백업 마이그레이션 적용".into(),
            details: format!("티켓: {ticket}\n조직 매핑:\n{mapping}"),
            operation: "create",
        },
        None,
    )
}

fn cancel(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot cancel migrations.".into());
    }
    let ticket = args["ticket"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Specify the preview ticket to cancel.")?;
    crate::migration::migration_cancel(ticket.to_owned())?;
    Ok(json!({
        "ticket": ticket,
        "cancelled": true,
    }))
}

#[cfg(test)]
#[path = "migration_tests.rs"]
mod tests;
