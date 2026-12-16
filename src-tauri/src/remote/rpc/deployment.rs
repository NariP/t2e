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
                return block_on(commands::cloud_release_list(
                    state()?,
                    org.into(),
                    account.into(),
                    Some(field(args, "deploymentId")?.into()),
                ))
            }
            "cloud_build_regions" => {
                return block_on(commands::cloud_build_regions(
                    state()?,
                    org.into(),
                    account.into(),
                    field(args, "project")?.into(),
                ))
            }
            "github_actions_schema" => {
                return block_on(commands::github_actions_schema(
                    state()?,
                    org.into(),
                    account.into(),
                    field(args, "repo")?.into(),
                    args["workflowId"].as_u64().ok_or("Invalid request")?,
                    field(args, "reference")?.into(),
                ))
            }
            _ => return Err("Unsupported deployment command".into()),
        };
        commands::chat_read(&self.root, org, account, read, None)
    }
}
