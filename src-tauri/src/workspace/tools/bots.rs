use super::{error, Context, Effect, Result, Scope};
use crate::workspace::model::delegation;
use serde_json::{json, Value};
pub(super) fn list(ctx: &Context, scope: &Scope) -> Result<Value> {
    let hidden = crate::today::dialogue::privacy(ctx.root, &scope.org)?;
    let mut stmt = ctx
        .db
        .prepare(
            "SELECT id FROM spaces WHERE kind='bot' AND org=? AND connected=1 ORDER BY name,id",
        )
        .map_err(error)?;
    let ids = stmt
        .query_map([&scope.org], |r| r.get::<_, String>(0))
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    let rows = ids
        .iter()
        .filter(|id| !hidden.iter().any(|h| h == *id))
        .map(|id| crate::today::bots::calls::summary(ctx.db, &scope.org, id))
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"bots":rows}))
}
pub(super) fn run(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot start bot tasks.".into());
    }
    let request = args["requestId"].as_str().unwrap_or("");
    let project = args["projectId"].as_str().unwrap_or("");
    let prompt = args["prompt"].as_str().unwrap_or("");
    let tier = args["tier"].as_str().unwrap_or("build");
    if !["design", "review", "build"].contains(&tier) {
        return Err("tier must be design, review or build.".into());
    }
    let known: bool = ctx
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE request=?)",
            [request],
            |r| r.get(0),
        )
        .map_err(error)?;
    let created = delegation::create(ctx.db, ctx.thread, project, prompt, request)?;
    let child = created["id"].as_str().ok_or("The task was not created.")?;
    if !known {
        (ctx.notify)(Effect::Start {
            thread: child,
            request,
            text: prompt,
            options: ctx.options.fresh().with_tier(ctx.root, tier),
        });
    }
    Ok(json!({
        "instruction":"To continue when it finishes, call wait_for with kind session and this sessionId, then end your turn.",
        "sessionId":child,
        "started":!known,
    }))
}
pub(super) fn stop(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot stop bot tasks.".into());
    }
    let child = args["sessionId"].as_str().unwrap_or("");
    let dropped = delegation::stop(ctx.db, ctx.thread, child)?;
    let _ = crate::workspace::cancel::stop_work(child.to_owned());
    Ok(json!({"droppedQueued":dropped,"sessionId":child,"stopped":true}))
}
