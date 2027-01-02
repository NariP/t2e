use super::{error, number, organization, word, Context, Result, Scope};
use crate::{onboarding::RunnerId, profile::ProfileRoot};
use serde_json::{json, Value};
use std::path::Path;

const BODY: usize = 500;

pub(super) trait Host {
    fn deployments(
        &self,
        root: &ProfileRoot,
        org: &str,
        account: Option<&str>,
        target: &str,
        refresh: bool,
    ) -> Result<Value>;
    fn tokens(&self, root: &Path) -> Result<Value>;
    fn limits(&self, root: &Path, runner: RunnerId) -> Result<Value>;
    fn system(&self, root: &Path) -> Result<Value>;
    fn engines(&self, root: &ProfileRoot) -> Result<Value>;
    fn skills(&self, root: &ProfileRoot, project: Option<String>, runner: &str) -> Result<Value>;
    fn servers(&self, root: &ProfileRoot, runner: RunnerId) -> Result<Value>;
}

struct Mac;

fn personal() -> Result<()> {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("This lookup is disabled in isolated profiles.".into());
    }
    Ok(())
}

impl Host for Mac {
    fn deployments(
        &self,
        root: &ProfileRoot,
        org: &str,
        account: Option<&str>,
        target: &str,
        refresh: bool,
    ) -> Result<Value> {
        crate::renderer::deployment::commands::dashboard(root, org, account, target, refresh, None)
    }
    fn tokens(&self, root: &Path) -> Result<Value> {
        let home = if personal().is_ok() {
            std::path::PathBuf::from(std::env::var_os("HOME").ok_or("Home folder unavailable")?)
        } else {
            root.join("runner-home")
        };
        serde_json::to_value(crate::usage::renderer_report::report(root, &home)?).map_err(error)
    }
    fn limits(&self, root: &Path, runner: RunnerId) -> Result<Value> {
        personal()?;
        crate::usage::quota::refresh(
            root,
            runner,
            std::process::Command::new(runner.executable()?),
            crate::clock::moment().timestamp(),
        )
    }
    fn system(&self, root: &Path) -> Result<Value> {
        serde_json::to_value(crate::storage::system(root)?).map_err(error)
    }
    fn engines(&self, root: &ProfileRoot) -> Result<Value> {
        crate::onboarding::engines::read(&root.0)
    }
    fn skills(&self, root: &ProfileRoot, project: Option<String>, runner: &str) -> Result<Value> {
        crate::external_logs::skills::list_for(root, project, runner.to_owned()).map(Value::from)
    }
    fn servers(&self, root: &ProfileRoot, runner: RunnerId) -> Result<Value> {
        let profile = crate::onboarding::profiles::active_profile(&root.0, runner)?;
        runner.adapter().mcp_servers(Some(&profile.dir))
    }
}

pub(super) fn call(ctx: &Context, scope: &Scope, action: &str, args: &Value) -> Result<Value> {
    call_with(ctx, scope, action, args, &Mac)
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    action: &str,
    args: &Value,
    host: &dyn Host,
) -> Result<Value> {
    let root = ProfileRoot(ctx.root.to_path_buf());
    match action {
        "deployments" => deployments(&root, scope, args, host),
        "usage" => usage(&root, scope, args, host),
        "system_status" => system(&root, scope, args, host),
        "notices" => notices(&root, scope, args),
        _ => Err(format!("{action} is not a status read.")),
    }
}

fn runner(args: &Value) -> Result<RunnerId> {
    serde_json::from_value(json!(word(args, "runner")))
        .map_err(|_| "Choose runner: claude, codex or gemini.".into())
}

fn deployments(root: &ProfileRoot, scope: &Scope, args: &Value, host: &dyn Host) -> Result<Value> {
    let org = organization(&root.0, scope, args)?;
    let account = args["accountId"].as_str().filter(|a| !a.is_empty());
    let refresh = args["refresh"] == true;
    if refresh && account.is_none() {
        return Err("Name the accountId to refresh.".into());
    }
    let target = args["target"].as_str().unwrap_or("").trim();
    host.deployments(root, &org, account, target, refresh)
}

fn usage(root: &ProfileRoot, scope: &Scope, args: &Value, host: &dyn Host) -> Result<Value> {
    match word(args, "action").as_str() {
        "tokens" => host.tokens(&root.0),
        "balances" => {
            let org = organization(&root.0, scope, args)?;
            let balances = crate::today::balance::run(
                root,
                &org,
                crate::today::balance::Action::List,
                |_| Err("Balances are only read here.".into()),
            )?;
            Ok(json!({"org": org, "balances": balances}))
        }
        "limits" if args["refresh"] == true => {
            let refreshed = host.limits(&root.0, runner(args)?)?;
            Ok(json!({"limits": refreshed["limits"], "subscription": refreshed["subscription"]}))
        }
        "limits" => {
            let saved = crate::usage::read(&root.0, None, crate::clock::moment().timestamp())?;
            Ok(json!({"limits": saved["limits"]}))
        }
        _ => Err("Choose action: tokens, balances or limits.".into()),
    }
}

fn hidden_organizations(root: &Path) -> std::collections::BTreeSet<String> {
    let Ok(Some(prefs)) = ProfileRoot(root.to_path_buf()).read("preferences") else {
        return Default::default();
    };
    if prefs["privacy"]["enabled"] != true {
        return Default::default();
    }
    prefs["privacy"]["organizations"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect()
}

fn profiles_summary(root: &Path) -> Result<Value> {
    let hidden = hidden_organizations(root);
    let all = crate::onboarding::profiles::list_profiles(root)?;
    let mut map = serde_json::Map::new();
    for id in RunnerId::ALL {
        let rows: Vec<_> = all.iter().filter(|p| p.runner == id).collect();
        let active = rows.iter().find(|p| p.is_active).copied();
        let active_hidden =
            active.is_some_and(|p| p.org_id.as_deref().is_some_and(|org| hidden.contains(org)));
        let visible: Vec<Value> = rows
            .into_iter()
            .filter(|p| p.is_active || !p.org_id.as_deref().is_some_and(|org| hidden.contains(org)))
            .map(|p| {
                let masked = p.org_id.as_deref().is_some_and(|org| hidden.contains(org));
                json!({
                    "id": p.id,
                    "label": if masked { "Profile" } else { p.label.as_str() },
                    "isActive": p.is_active,
                })
            })
            .collect();
        map.insert(
            id.name().to_owned(),
            json!({
                "activeProfileId": active.map(|p| p.id.as_str()).unwrap_or(""),
                "activeProfileLabel": match active {
                    Some(_) if active_hidden => "Profile",
                    Some(p) => p.label.as_str(),
                    None => "",
                },
                "profiles": visible,
            }),
        );
    }
    Ok(Value::Object(map))
}

fn system(root: &ProfileRoot, scope: &Scope, args: &Value, host: &dyn Host) -> Result<Value> {
    let mut out = json!({
        "system": host.system(&root.0)?,
        "engines": host.engines(root)?,
        "profiles": profiles_summary(&root.0)?,
    });
    if !word(args, "runner").is_empty() {
        let id = runner(args)?;
        let name = word(args, "runner");
        let project = scope.project.then(|| scope.space.clone());
        out["capabilities"] = json!({
            "runner": name,
            "skills": host.skills(root, project, &name)?,
            "servers": host.servers(root, id)?,
        });
    }
    Ok(out)
}

fn notices(root: &ProfileRoot, scope: &Scope, args: &Value) -> Result<Value> {
    let org = organization(&root.0, scope, args)?;
    let limit = number(args, "limit", 20, 100).max(1) as usize;
    let offset = number(args, "offset", 0, 100_000);
    let rows = crate::inbox::act(
        root,
        crate::inbox::model::Action::List {
            organization: org.clone(),
            search: args["search"].as_str().unwrap_or("").trim().to_owned(),
            unread: args["unread"] == true,
            include_hidden: false,
            offset: offset as u32,
        },
    )?;
    let rows = rows.as_array().cloned().unwrap_or_default();
    let more = rows.len() > limit || rows.len() == 100;
    let notices: Vec<Value> = rows
        .into_iter()
        .take(limit)
        .map(|n| {
            json!({
                "id": n["id"], "source": n["sourceName"], "sender": n["sender"],
                "title": n["title"],
                "body": n["body"].as_str().unwrap_or("").chars().take(BODY).collect::<String>(),
                "place": n["place"], "bucket": n["bucket"],
                "unread": n["unread"], "archived": n["archived"],
            })
        })
        .collect();
    let next = more.then(|| offset + notices.len() as i64);
    Ok(json!({"org": org, "notices": notices, "next": next}))
}

#[cfg(test)]
#[path = "reads_tests.rs"]
mod tests;
