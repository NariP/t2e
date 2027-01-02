use super::{Context, Result, Scope};
use crate::organizations::project_git;
use serde_json::{json, Value};

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot check out repositories.".into());
    }
    if !scope.project {
        return Err("task_changes works in a project conversation.".into());
    }
    let names = project_git::named_changes(&args["changes"])?
        .ok_or("Name the repository folders this task changes, or [] when it changes none.")?;
    if !project_git::has_workspace(ctx.db, ctx.thread)?
        && project_git::feature_id(ctx.db, ctx.thread)?.is_none()
    {
        return Err(
            "This conversation works in the project folder itself, so there is nothing to check out."
                .into(),
        );
    }
    if names.is_empty() {
        if !args["feature"].is_null() {
            let spec =
                project_git::selection(ctx.db, &scope.space, ctx.thread, &args["feature"], false)?;
            let id = project_git::bind_feature(ctx.root, ctx.db, ctx.thread, &spec, false)?;
            return Ok(json!({"changes":[],"featureId":id}));
        }
        return Ok(json!({
            "changes": [],
            "note": "Nothing is checked out. Call again with the repository folders once the task has to change one."
        }));
    }
    project_git::check_changes(ctx.db, &scope.space, &names)?;
    let selected =
        project_git::selection(ctx.db, &scope.space, ctx.thread, &args["feature"], true)?;
    if selected["chooseFeature"] == true {
        return Ok(selected);
    }
    let id = project_git::bind_feature(ctx.root, ctx.db, ctx.thread, &selected, true)?;
    let info = project_git::isolate_changes(ctx.root, ctx.db, ctx.thread, &names)?
        .ok_or("This project has no repository to check out.")?;
    let merge_allowed = crate::today::bots::allowed_actions(ctx.db, ctx.thread)
        .is_ok_and(|kinds| kinds.iter().any(|kind| kind == "merge"));
    Ok(json!({
        "featureId":id,"worktree": {"path": info.path, "branch": info.branch, "repositories": info.repositories},
        "instruction": project_git::worktree_instruction_with_merge(&info, merge_allowed)
    }))
}
