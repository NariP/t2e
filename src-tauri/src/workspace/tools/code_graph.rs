mod extract;
mod graph;
mod index;
use super::{error, validate_org, Context, Result, Scope};
use serde_json::Value;
use std::path::PathBuf;

fn location(ctx: &Context, scope: &Scope, args: &Value) -> Result<PathBuf> {
    let requested_project = args["projectId"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let requested_org = args["org"]
        .as_str()
        .map(str::trim)
        .filter(|org| !org.is_empty());
    if scope.project {
        if requested_project.is_some_and(|id| id != scope.space) {
            return Err("Choose this conversation's project.".into());
        }
        if requested_org.is_some_and(|org| org != scope.org) {
            return Err("Choose a project in the requested organization.".into());
        }
        return crate::organizations::project_git::thread_repo_dir(ctx.root, ctx.thread);
    }
    let id = requested_project.ok_or("Specify a connected projectId.")?;
    let (path, org): (String, String) = ctx
        .db
        .query_row(
            "SELECT path,org FROM spaces WHERE id=? AND kind='project' AND connected=1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(error)?;
    if requested_org.is_some_and(|requested| requested != org) {
        return Err("Choose a project in the requested organization.".into());
    }
    validate_org(ctx.root, &org)?;
    if scope.space != "today" || !scope.org.is_empty() {
        let (bot, organization) = crate::today::bots::calls::this_bot(ctx.db, ctx.thread)?
            .ok_or("Choose a bot or unified Today conversation.")?;
        if org != scope.org
            || org != organization
            || !crate::today::bots::covers(ctx.db, &bot, &org, id)?
        {
            return Err("This project is outside the bot's approved scope.".into());
        }
        if crate::today::dialogue::privacy(ctx.root, &org)?.contains(&bot) {
            return Err("Choose a visible workspace.".into());
        }
    }
    Ok(path.into())
}

pub(super) fn call(ctx: &Context, scope: &Scope, action: &str, args: &Value) -> Result<Value> {
    let dir = location(ctx, scope, args)?;
    let symbol = if action == "symbol_impact" {
        Some(
            args["symbol"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("Specify a symbol.")?,
        )
    } else {
        None
    };
    Ok(graph::run(index::build(ctx.root, &dir)?, args, symbol))
}
