use super::{word, Context, Result, Scope};
use crate::tickets::{self, Origin};
use serde_json::{json, Value};
pub(super) fn manage(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let kind = match word(args, "action").as_str() {
        "archive" => "session.archive",
        "restore" => "session.restore",
        "delete" => "session.delete",
        _ => return Err("session_manage action is archive, restore or delete.".into()),
    };
    let origin = Origin {
        thread: ctx.thread.to_owned(),
        org: scope.org.clone(),
        space: scope.space.clone(),
        project: scope.project,
    };
    tickets::prepare(ctx.root, ctx.db, &origin, kind, args)
}
pub(super) fn read(ctx: &Context, args: &Value) -> Result<Value> {
    let ticket = args["ticket"].as_str().unwrap_or("").trim();
    tickets::read_for(ctx.db, ctx.thread, ticket)
}
pub(super) fn share(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if scope.org.is_empty() {
        return Err("Share from a conversation of the organization that owns the original.".into());
    }
    let origin = Origin {
        thread: ctx.thread.to_owned(),
        org: scope.org.clone(),
        space: scope.space.clone(),
        project: scope.project,
    };
    tickets::prepare(ctx.root, ctx.db, &origin, "artifact.share", args)
}
fn asks_every_time(ctx: &Context) -> Result<bool> {
    ctx.db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM permissions WHERE thread_id=? AND mode='ask')",
            [ctx.thread],
            |r| r.get(0),
        )
        .map_err(super::error)
}
fn costs_money(
    profile: &crate::profile::ProfileRoot,
    scope: &Scope,
    ctx: &Context,
    args: &Value,
) -> Result<bool> {
    let org = super::organization(ctx.root, scope, args)?;
    let engines = crate::storage::creative::engines(profile, &org)?;
    Ok(engines
        .iter()
        .find(|e| e["connector"] == args["connector"])
        .is_none_or(|e| {
            e["paid"] == true
                || e["ownServer"] != true
                || (e["requiresAuth"] == true && e["account"].is_null())
        }))
}
pub(super) fn generate(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let origin = Origin {
        thread: ctx.thread.to_owned(),
        org: scope.org.clone(),
        space: scope.space.clone(),
        project: scope.project,
    };
    let profile = crate::profile::ProfileRoot(ctx.root.to_path_buf());
    if args["connector"].is_null() {
        let org = super::organization(ctx.root, scope, args)?;
        let engines = crate::storage::creative::engines(&profile, &org)?;
        return Ok(json!({"org":org,"engines":engines}));
    }
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot start a generation.".into());
    }
    if asks_every_time(ctx)? || costs_money(&profile, scope, ctx, args)? {
        return tickets::prepare(ctx.root, ctx.db, &origin, "creative.generate", args);
    }
    let (org, review) = tickets::review_generation(ctx.root, &origin, args)?;
    let job = review["id"]
        .as_str()
        .ok_or("The generation was not saved.")?;
    crate::storage::creative::enqueue(&profile, &org, job)?;
    Ok(json!({
        "queued": true,
        "job": job,
        "service": review["service"],
        "instruction": "The file appears in this conversation when it is ready. End your turn; do not submit it again.",
    }))
}
pub(super) fn generations(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let org = super::organization(ctx.root, scope, args)?;
    let jobs = crate::storage::creative::history(
        &crate::profile::ProfileRoot(ctx.root.to_path_buf()),
        &org,
    )?;
    Ok(serde_json::json!({"org": org, "jobs": jobs}))
}
