use super::{error, number, Context, Result};
use serde_json::Value;
use std::path::PathBuf;

fn project_repo_dir(
    ctx: &Context,
    bot: Option<&(String, String)>,
    project_id: &str,
) -> Result<PathBuf> {
    let org: String = ctx
        .db
        .query_row(
            "SELECT s.org FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=? AND s.connected=1",
            [ctx.thread],
            |r| r.get(0),
        )
        .map_err(error)?;
    let (path, target_org): (String, String) = ctx
        .db
        .query_row(
            "SELECT path,org FROM spaces WHERE id=? AND kind='project' AND connected=1",
            [project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "Choose a connected projectId in this organization.".to_owned())?;
    if !org.is_empty() && target_org != org {
        return Err("Choose a project in this conversation's organization.".into());
    }
    if let Some((bot_id, bot_org)) = bot {
        if !crate::today::bots::covers(ctx.db, bot_id, bot_org, project_id)? {
            return Err("This project is outside the bot's approved scope.".into());
        }
    }
    Ok(PathBuf::from(path))
}

pub(super) fn call(ctx: &Context, args: &Value) -> Result<Value> {
    let operation = args["operation"].as_str().unwrap_or("").trim();
    let bot = crate::today::bots::calls::this_bot(ctx.db, ctx.thread)?;
    if matches!(operation, "listFeatures" | "closeFeature") {
        let project = args["projectId"]
            .as_str()
            .unwrap_or(
                &ctx.db
                    .query_row(
                        "SELECT space_id FROM threads WHERE id=?1",
                        [ctx.thread],
                        |r| r.get::<_, String>(0),
                    )
                    .map_err(error)?,
            )
            .to_owned();
        project_repo_dir(ctx, bot.as_ref(), &project)?;
        use crate::organizations::project_git;
        if operation == "listFeatures" {
            return Ok(
                serde_json::json!({"features":project_git::list_features(ctx.db,&project)?}),
            );
        }
        if ctx.read_only {
            return Err("This conversation cannot close a feature.".into());
        }
        let id = args["featureId"]
            .as_str()
            .ok_or("Pass featureId to close a feature.")?;
        if !project_git::list_features(ctx.db, &project)?
            .iter()
            .any(|item| item["id"] == id)
        {
            return Err("Choose an open feature in this project.".into());
        }
        return project_git::close_feature(ctx.root, ctx.db, id);
    }
    let is_read = matches!(operation, "state" | "diff" | "changes" | "branches" | "log");
    if bot.is_some() && !is_read {
        return Err(
            "Bot chats can only read git state, diff, branches and log; delegate changes with bot_run."
                .into(),
        );
    }
    let project_id = args["projectId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(pid) = project_id {
        if !is_read {
            return Err("projectId is only supported for read operations (state, diff, changes, branches, log).".into());
        }
        let dir = project_repo_dir(ctx, bot.as_ref(), pid)?;
        let limit = number(
            args,
            "limit",
            if operation == "branches" { 20 } else { 10 },
            50,
        ) as usize;
        return crate::organizations::project_git::read_repo(
            &dir,
            operation,
            args["target"].as_str(),
            args["query"].as_str(),
            limit,
        );
    }
    if bot.is_some() {
        return Err(
            "Specify projectId to read git state, diff, branches or log from a bot chat.".into(),
        );
    }
    match operation {
        "state" => crate::organizations::renderer_git::chat_state(ctx.root, ctx.thread),
        "diff" | "changes" => crate::organizations::renderer_git::chat_diff(ctx.root, ctx.thread),
        "branches" | "log" => {
            let dir = crate::organizations::project_git::thread_repo_dir(ctx.root, ctx.thread)?;
            let limit = number(
                args,
                "limit",
                if operation == "branches" { 20 } else { 10 },
                50,
            ) as usize;
            crate::organizations::project_git::read_repo(
                &dir,
                operation,
                args["target"].as_str(),
                args["query"].as_str(),
                limit,
            )
        }
        _ if ctx.read_only => Err(
            "This conversation is read-only; git can only read state, diff, branches and log here."
                .into(),
        ),
        _ => crate::organizations::git_actions::chat_step(ctx.root, ctx.thread, operation, args),
    }
}

#[cfg(test)]
#[path = "git_tests.rs"]
mod tests;
