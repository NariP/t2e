use super::{organization, Context, Result, Scope};
use crate::profile::ProfileRoot;
use crate::renderer::deployment::commands::{chat_read, required_param, ChatRead, Probe};
use serde_json::{json, Value};

const WITHOUT_THE_ADD_ON: &str = "The Deployment dashboard add-on is not installed, so this tool cannot run. Reach the same goal with the service's own CLI in the terminal, which asks the user with its own approval. The user can install the add-on from the deployments panel to use this tool.";

pub(super) fn call(ctx: &Context, scope: &Scope, action: &str, args: &Value) -> Result<Value> {
    if !crate::renderer::deployment::has_add_on(&ProfileRoot(ctx.root.to_path_buf())) {
        return Err(WITHOUT_THE_ADD_ON.into());
    }
    if args.get("request").is_some() {
        if crate::today::bots::calls::this_bot(ctx.db, ctx.thread)?.is_some() {
            return Err(
                "Bot chats can only read deployment status; delegate changes with bot_run.".into(),
            );
        }
        return super::deploy_writes::call(ctx, scope, action, args);
    }
    call_with(ctx, scope, action, args, None)
}

fn text<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args[key].as_str().map(str::trim).filter(|s| !s.is_empty())
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    action: &str,
    args: &Value,
    probe: Option<Probe>,
) -> Result<Value> {
    let root = ProfileRoot(ctx.root.to_path_buf());
    let org = organization(ctx.root, scope, args)?;
    let account = text(args, "accountId").ok_or_else(|| required_param(action, "accountId"))?;
    let request = match action {
        "github_actions" => ChatRead::Actions {
            repo: text(args, "repo").ok_or_else(|| required_param(action, "repo"))?,
        },
        "cloud_builds" => ChatRead::Builds {
            project: text(args, "project").ok_or_else(|| required_param(action, "project"))?,
            region: text(args, "region").unwrap_or("global"),
        },
        "cloud_releases" => ChatRead::Releases,
        _ => return Err(format!("{action} is not a deployment read.")),
    };
    let mut result = chat_read(&root, &org, account, request, probe)?;
    if !result.is_object() {
        result = json!({ "value": result });
    }
    result["panel"] = json!("deployments");
    result["targetOrg"] = json!(org);
    Ok(result)
}

#[cfg(test)]
#[path = "deploy_reads_tests.rs"]
mod tests;
