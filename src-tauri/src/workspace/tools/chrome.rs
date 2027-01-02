use super::{Context, Result, Scope};
use serde_json::{json, Value};
use std::path::Path;
use t2e_chrome_host as host;

pub(super) trait ChromeHost {
    fn profiles(&self, root: &Path, org: &str) -> Result<Vec<Value>>;
    fn status(&self, root: &Path, org: &str, profile: &str) -> Result<String>;
    fn last_origin(&self, root: &Path, org: &str, profile: &str) -> Result<Option<String>>;
    fn receipts(&self, root: &Path, org: &str, group: &str) -> Result<Vec<Value>>;
    fn open_in_group(
        &self,
        root: &Path,
        org: &str,
        profile: Option<&str>,
        url: &str,
        group: Option<(&str, &str)>,
    ) -> Result<()>;
    fn revoke(&self, root: &Path, org: &str, profile: &str) -> Result<()>;
}

struct LiveChrome;

impl ChromeHost for LiveChrome {
    fn profiles(&self, root: &Path, org: &str) -> Result<Vec<Value>> {
        host::profiles(root, org, host::now())
    }
    fn status(&self, root: &Path, org: &str, profile: &str) -> Result<String> {
        host::status(root, org, profile, host::now())
    }
    fn last_origin(&self, root: &Path, org: &str, profile: &str) -> Result<Option<String>> {
        host::last_origin(root, org, profile)
    }
    fn receipts(&self, root: &Path, org: &str, group: &str) -> Result<Vec<Value>> {
        host::review_receipts(root, org, group, host::now())
    }
    fn open_in_group(
        &self,
        root: &Path,
        org: &str,
        profile: Option<&str>,
        url: &str,
        group: Option<(&str, &str)>,
    ) -> Result<()> {
        host::open_in_group(
            root,
            org,
            profile,
            url,
            group,
            std::time::Duration::from_secs(6),
        )
    }
    fn revoke(&self, root: &Path, org: &str, profile: &str) -> Result<()> {
        host::revoke(root, org, profile)
    }
}

pub(super) fn open_links(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    use crate::chrome::links;
    if ctx.read_only {
        return Err("This conversation is read-only.".into());
    }
    let urls: Vec<String> =
        serde_json::from_value(args["urls"].clone()).map_err(|_| "Provide 1 to 10 HTTP(S) URLs")?;
    let org = if args.get("org").is_some() || !scope.org.is_empty() {
        Some(super::organization(ctx.root, scope, args)?)
    } else {
        None
    };
    let profile = match args.get("profileId").filter(|v| !v.is_null()) {
        Some(v) => Some(
            v.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("profileId must be a non-empty string.")?,
        ),
        None => None,
    };
    match links::open(ctx.root, org.as_deref(), profile, &urls) {
        Ok(result) => Ok(result),
        Err(error) => {
            let Some(reason) = links::guidance(&error, crate::language::Language::English) else {
                return Err(error);
            };
            let mut data = links::settings(ctx.root, org.as_deref().unwrap_or_default(), None)?;
            data["opened"] = json!(0);
            data["ok"] = json!(false);
            data["reason"] = json!(reason);
            data["panelHint"] = json!("open_panel:{panel:\"chrome\"}");
            Ok(data)
        }
    }
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    call_with(ctx, scope, args, &LiveChrome)
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    host: &dyn ChromeHost,
) -> Result<Value> {
    let org = super::organization(ctx.root, scope, args)?;
    let raw_action = super::word(args, "action");
    let action = if raw_action.is_empty() {
        "status"
    } else {
        raw_action.as_str()
    };
    if ctx.read_only && matches!(action, "open" | "revoke") {
        return Err(
            "This conversation is read-only; it can only inspect Chrome status and receipts."
                .into(),
        );
    }
    match action {
        "status" => {
            if let Some(profile) = args["profileId"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Ok(json!({
                    "org": org,
                    "profileId": profile,
                    "status": host.status(ctx.root, &org, profile)?,
                    "lastOrigin": host.last_origin(ctx.root, &org, profile)?,
                }));
            }
            let mut profiles = host.profiles(ctx.root, &org)?;
            let onboarding = crate::profile::ProfileRoot(ctx.root.to_owned())
                .read("onboarding")
                .ok()
                .flatten()
                .unwrap_or(Value::Null);
            let link_settings = t2e_chrome_host::link_settings(ctx.root).ok();
            let default_id = link_settings
                .as_ref()
                .and_then(|s| s["organizations"][&org].as_str())
                .map(str::to_owned);
            let single = profiles.len() == 1;
            for item in &mut profiles {
                let id = item["id"]
                    .as_str()
                    .or_else(|| item["profileId"].as_str())
                    .unwrap_or_default()
                    .to_owned();
                let entry = onboarding["chrome"][&org]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|p| p["id"] == id);
                let name = entry
                    .and_then(|p| p["name"].as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&id);
                item["name"] = json!(name);
                item["account"] = entry
                    .and_then(|p| p["account"].as_str())
                    .map(|a| json!(a))
                    .unwrap_or(Value::Null);
                item["isDefault"] = json!(
                    default_id.as_deref() == Some(id.as_str()) || (default_id.is_none() && single)
                );
            }
            let connected = profiles.iter().any(|p| p["status"] == "paired");
            Ok(json!({
                "org": org,
                "profiles": profiles,
                "connected": connected,
                "panelHint": "open_panel:{panel:\"chrome\"}",
            }))
        }
        "receipts" => {
            let (group, _) = crate::chrome::conversation_group(ctx.root, &org, ctx.thread)?;
            let receipts = host.receipts(ctx.root, &org, &group)?;
            Ok(json!({"org": org, "receipts": receipts}))
        }
        "open" => {
            let raw_url = args["url"]
                .as_str()
                .map(str::trim)
                .filter(|u| !u.is_empty())
                .ok_or("Enter a URL to open in Chrome.")?;
            let parsed = crate::browser::web_url(raw_url)?;
            let profile = args["profileId"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let grouped = args["grouped"].as_bool().unwrap_or(true);
            let group_info = if grouped {
                Some(crate::chrome::conversation_group(
                    ctx.root, &org, ctx.thread,
                )?)
            } else {
                None
            };
            host.open_in_group(
                ctx.root,
                &org,
                profile,
                parsed.as_str(),
                group_info.as_ref().map(|(k, t)| (k.as_str(), t.as_str())),
            )?;
            Ok(json!({
                "ok": true,
                "org": org,
                "url": parsed.as_str(),
                "grouped": grouped,
            }))
        }
        "revoke" => {
            let profile = args["profileId"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("Provide profileId to revoke.")?;
            host.revoke(ctx.root, &org, profile)?;
            Ok(json!({
                "ok": true,
                "org": org,
                "profileId": profile,
                "revoked": true,
            }))
        }
        _ => Err("Choose action status, receipts, open, or revoke.".into()),
    }
}

#[cfg(test)]
#[path = "chrome_tests.rs"]
mod tests;
