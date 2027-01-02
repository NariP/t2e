use super::{approval, error, organization, Context, Result, Scope};
use crate::profile::ProfileRoot;
use crate::renderer::deployment::commands::{channel, required_param};
use serde_json::{json, Value};

pub(super) type Prepare<'a> = &'a dyn Fn(&ProfileRoot, &str, &str, &str, &Value) -> Result<Value>;
pub(super) type Commit<'a> = &'a dyn Fn(&ProfileRoot, &str, &str, &str, &str) -> Result<Value>;

pub(super) fn call(ctx: &Context, scope: &Scope, action: &str, args: &Value) -> Result<Value> {
    use crate::renderer::deployment::commands::{chat_commit, chat_prepare};
    call_with(ctx, scope, action, args, &chat_prepare, &chat_commit)
}

fn label(
    language: crate::language::Language,
    action: &str,
    request: &Value,
) -> (String, &'static str) {
    let deploy = language.text("Deploy", "배포");
    let channel =
        channel(action).unwrap_or_else(|| channel("cloud_releases").expect("release channel"));
    let label = channel
        .action_label
        .as_ref()
        .map_or(channel.title.as_str(), |label| label.get(language));
    let suffix = request[&channel.action_suffix].as_str().unwrap_or_default();
    let operation = if action == "github_actions" && suffix == "dispatch" {
        "create"
    } else {
        "update"
    };
    (format!("{deploy} · {label} {suffix}"), operation)
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    action: &str,
    args: &Value,
    prepare: Prepare,
    commit: Commit,
) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; deployment changes are refused.".into());
    }
    let org = organization(ctx.root, scope, args)?;
    let account = args["accountId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| required_param(action, "accountId"))?;
    let request = args
        .get("request")
        .filter(|r| r.is_object())
        .ok_or_else(|| required_param(action, "request"))?;
    let root = ProfileRoot(ctx.root.to_path_buf());
    let key =
        json!({"service": action, "org": org, "account": account, "request": request}).to_string();
    if let Some(token) = args["confirmToken"].as_str() {
        let ticket = approval::check(ctx, "deploy", token, &key)?
            .ok_or("The deployment service did not prepare a confirmation.")?;
        return commit(&root, &org, account, action, &ticket);
    }
    let mut preview = prepare(&root, &org, account, action, request)?;
    let ticket = preview["ticket"]
        .as_str()
        .ok_or("The deployment service did not prepare a confirmation.")?
        .to_owned();
    if let Some(fields) = preview.as_object_mut() {
        fields.remove("ticket");
    }
    let (title, operation) = label(crate::language::Language::read(ctx.root), action, request);
    let details: String = serde_json::to_string_pretty(&preview)
        .map_err(error)?
        .chars()
        .take(1500)
        .collect();
    let ask = approval::Ask {
        tool: "deploy",
        call: &key,
        title,
        details,
        operation,
    };
    approval::ask(ctx, ask, Some(&ticket))
}

#[cfg(test)]
#[path = "deploy_writes_tests.rs"]
mod tests;

#[test]
fn remaining_copy_deployment_titles() {
    use crate::language::Language;
    for (lang, prefix) in [(Language::English, "Deploy"), (Language::Korean, "배포")] {
        for (key, service) in [
            ("github_actions", "GitHub Actions"),
            ("cloud_builds", "Cloud Build"),
            ("release", lang.text("Release", "릴리스")),
        ] {
            assert_eq!(
                label(lang, key, &json!({"action":"run","decision":"run"})).0,
                format!("{prefix} · {service} run")
            );
        }
    }
}
