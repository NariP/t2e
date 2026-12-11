use super::{word, Context, Result, Scope};
use crate::tickets::{self, Origin};
use serde_json::Value;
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
pub(super) fn generate(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let origin = Origin {
        thread: ctx.thread.to_owned(),
        org: scope.org.clone(),
        space: scope.space.clone(),
        project: scope.project,
    };
    tickets::prepare(ctx.root, ctx.db, &origin, "creative.generate", args)
}
pub(super) fn generations(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let org = super::organization(ctx.root, scope, args)?;
    let jobs = crate::storage::creative::history(
        &crate::profile::ProfileRoot(ctx.root.to_path_buf()),
        &org,
    )?;
    Ok(serde_json::json!({"org": org, "jobs": jobs}))
}
