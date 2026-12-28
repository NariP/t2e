use super::{field, Result, Rpc};
use crate::renderer::deployment::commands::{self, ChatRead};
use serde_json::Value;
use tauri::{async_runtime::block_on, Manager};

impl Rpc<'_> {
    pub(super) fn deployment(&self, cmd: &str, args: &Value) -> Result<Value> {
        let org = field(args, "org")?;
        self.org(org)?;
        if matches!(cmd, "deployment_dashboard" | "deployments") {
            return commands::dashboard(
                &self.root,
                org,
                args["accountId"].as_str(),
                args["target"].as_str().unwrap_or_default(),
                args["refresh"] == true,
                None,
            );
        }
        let account = field(args, "accountId")?;
        let state = || {
            self.host
                .app
                .as_ref()
                .map(|app| app.state())
                .ok_or("Desktop unavailable")
        };
        let read = match cmd {
            "github_actions" | "github_actions_list" => ChatRead::Actions {
                repo: field(args, "repo")?,
            },
            "cloud_build_list" => ChatRead::Builds {
                project: field(args, "project")?,
                region: field(args, "region")?,
            },
            "cloud_releases" | "cloud_release_list" if args["deploymentId"].is_null() => {
                ChatRead::Releases
            }
            "cloud_release_list" => {
                return serde_json::to_value(block_on(commands::cloud_release_list(
                    state()?,
                    org.into(),
                    account.into(),
                    Some(field(args, "deploymentId")?.into()),
                ))?)
                .map_err(crate::err);
            }
            "cloud_build_regions" => {
                return serde_json::to_value(block_on(commands::cloud_build_regions(
                    state()?,
                    org.into(),
                    account.into(),
                    field(args, "project")?.into(),
                ))?)
                .map_err(crate::err);
            }
            "github_actions_schema" => {
                return serde_json::to_value(block_on(commands::github_actions_schema(
                    state()?,
                    org.into(),
                    account.into(),
                    field(args, "repo")?.into(),
                    args["workflowId"].as_u64().ok_or("Invalid request")?,
                    field(args, "reference")?.into(),
                ))?)
                .map_err(crate::err);
            }
            _ => return Err("Unsupported deployment command".into()),
        };
        commands::chat_read(&self.root, org, account, read, None)
    }
}

fn change(
    device: &super::Device,
    cmd: &str,
    args: &Value,
    perform: impl FnOnce(&str, &str, &str, &Value, Option<&str>) -> Result<Value>,
) -> Result<Value> {
    let org = field(args, "org")?;
    if !device.writable || !device.orgs.iter().any(|o| o == org) {
        return Err("Outside device scope".into());
    }
    let account = field(args, "accountId")?;
    let service = match cmd {
        "cloud_build_prepare" | "cloud_build_commit" => "cloud_builds",
        "cloud_release_prepare" | "cloud_release_commit" => "cloud_releases",
        "github_actions_prepare" | "github_actions_commit" => "github_actions",
        _ => return Err("Unsupported deployment command".into()),
    };
    let channel = commands::channel(service).ok_or("Unsupported deployment command")?;
    let review = super::review::Review::new(device, org, service, account);
    if cmd.ends_with("_commit") {
        let ticket = review.take(field(args, "ticket")?)?;
        return perform(org, account, service, &Value::Null, Some(&ticket));
    }
    let request = if channel.top_level_request {
        args
    } else {
        &args["request"]
    };
    let prepared = perform(org, account, service, request, None)?;
    review.issue(prepared, "ticket")
}

impl Rpc<'_> {
    pub(super) fn change_deployment(&self, cmd: &str, args: &Value) -> Result<Value> {
        change(
            self.device,
            cmd,
            args,
            |org, account, service, request, ticket| match ticket {
                Some(ticket) => commands::chat_commit(&self.root, org, account, service, ticket),
                None => commands::chat_prepare(&self.root, org, account, service, request),
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::store::Device;
    use serde_json::json;

    #[test]
    fn phone_release_prepares_and_confirms_only_the_issuing_device_and_target() {
        let org = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        let device = |id: &str, writable, orgs| Device {
            id: id.to_owned(),
            orgs,
            writable,
        };
        let full = device(
            "full",
            true,
            vec![org.clone(), other.clone(), "personal".into()],
        );
        let reader = device("reader", false, full.orgs.clone());
        let partial = device("partial", true, vec![org.clone()]);
        for (prefix, service) in [
            ("cloud_build", "cloud_builds"),
            ("cloud_release", "cloud_releases"),
            ("github_actions", "github_actions"),
        ] {
            let prepare = format!("{prefix}_prepare");
            let commit = format!("{prefix}_commit");
            let mut args = json!({"org":org,"accountId":"account","request":{"name":"nested"},"project":"cloud","region":"global","buildId":"id","decision":"APPROVED"});
            let denied = |d: &Device, cmd: &str, a: &Value| {
                assert!(change(d, cmd, a, |_, _, _, _, _| panic!(
                    "provider should not be called"
                ))
                .is_err())
            };
            denied(&reader, &prepare, &args);
            denied(&full, &commit, &args);
            let expired = change(&full, &prepare, &args, |_, _, _, _, _| {
                Ok(json!({"ticket":"expired","expiresAt":0}))
            });
            assert!(expired.is_err());
            let prepared = change(&full, &prepare, &args, |o, account, s, request, ticket| {
                assert_eq!((o, account, s), (org.as_str(), "account", service));
                assert!(ticket.is_none());
                if prefix == "cloud_build" {
                    assert_eq!(request["buildId"], "id");
                } else {
                    assert_eq!(request["name"], "nested");
                }
                let expires = crate::test_support::FAR * 1000;
                Ok(json!({"ticket":"provider-ticket","expiresAt":expires,"summary":"review"}))
            })
            .unwrap();
            assert_eq!(prepared["summary"], "review");
            args["ticket"] = prepared["ticket"].clone();
            let wrong_service = if prefix == "cloud_build" {
                "cloud_release_commit"
            } else {
                "cloud_build_commit"
            };
            denied(&full, wrong_service, &args);
            denied(&reader, &commit, &args);
            denied(&partial, &commit, &args);
            args["accountId"] = json!("wrong");
            denied(&full, &commit, &args);
            args["accountId"] = json!("account");
            args["org"] = json!(other);
            denied(&partial, &prepare, &args);
            denied(&full, &commit, &args);
            args["org"] = json!(org);
            let outcome = change(&full, &commit, &args, |o, account, s, _, ticket| {
                assert_eq!((o, account, s), (org.as_str(), "account", service));
                assert_eq!(ticket, Some("provider-ticket"));
                Ok(json!({"done":true}))
            })
            .unwrap();
            assert_eq!(outcome["done"], true);
            denied(&full, &commit, &args);
        }
    }
}
