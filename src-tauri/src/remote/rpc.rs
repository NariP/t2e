mod actions;
mod bots;
mod cards;
mod deployment;
mod generation;
mod inbox;
mod mobile;
mod review;
mod snapshot;
mod transcript;

pub(super) const BOT_SUGGESTIONS_NEED_EVERY_ORGANIZATION: &str =
    "Bot suggestions need a device that shares every organization.";
use super::{previews, store::Device, Host};
use crate::renderer::replies::{progress, Replies};
use crate::{
    language::Language,
    profile::ProfileRoot,
    workspace::model::{self, Query, Result},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use tauri::Manager;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    command: String,
    #[serde(default)]
    args: Value,
}

struct Rpc<'a> {
    root: ProfileRoot,
    db: &'a mut Connection,
    device: &'a Device,
    host: &'a Host,
    previews: &'a previews::Shared,
    origin: &'a str,
    hidden: Vec<String>,
}

fn field<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args[key]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or_else(|| "Invalid request".into())
}
fn number(args: &Value, key: &str) -> Result<i64> {
    args[key]
        .as_i64()
        .or_else(|| args[key].as_str()?.parse().ok())
        .ok_or_else(|| "Invalid request".into())
}
fn parse<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(|_| "Invalid request".into())
}

pub(super) fn dispatch(
    root: &Path,
    db: &mut Connection,
    device: &Device,
    host: &Host,
    previews: &previews::Shared,
    origin: &str,
    request: Request,
) -> Result<Value> {
    let hidden = crate::today::dialogue::privacy(root, &device.orgs[0])?;
    let mut rpc = Rpc {
        root: ProfileRoot(root.into()),
        db,
        device,
        host,
        previews,
        origin,
        hidden,
    };
    rpc.execute(&request.command, &request.args)
}

impl Rpc<'_> {
    fn language(&self) -> Language {
        Language::read(&self.root.0)
    }
    fn write(&self) -> Result<()> {
        self.device
            .writable
            .then_some(())
            .ok_or_else(|| "Read-only device".into())
    }
    fn org(&self, org: &str) -> Result<()> {
        self.device
            .orgs
            .iter()
            .any(|v| v == org)
            .then_some(())
            .ok_or_else(|| "Outside device scope".into())
    }
    fn visible(&self, id: &str) -> bool {
        !self.hidden.iter().any(|v| v == id)
    }
    fn space(&self, id: &str) -> Result<String> {
        let (kind, org): (String, String) = self
            .db
            .query_row(
                "SELECT kind,org FROM spaces WHERE id=? AND connected=1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| "Unknown project")?;
        if kind == "today" {
            if id != "today" || !org.is_empty() || !self.shares_all()? {
                return Err("Outside device scope".into());
            }
        } else {
            self.org(&org)?;
        }
        if !self.visible(id) {
            return Err("Hidden space".into());
        }
        Ok(org)
    }
    fn session(&self, id: &str) -> Result<String> {
        let (space,bot):(String,Option<String>)=self.db.query_row(
            "WITH RECURSIVE parents(id,space,org,kind,depth) AS (
                SELECT t.id,t.space_id AS space,s.org,s.kind,0 FROM threads t JOIN spaces s ON t.space_id=s.id WHERE t.id=?1
                UNION ALL
                SELECT t.id,t.space_id AS space,s.org,s.kind,p.depth+1 FROM parents p JOIN tasks a ON a.child_thread_id=p.id JOIN threads t ON t.id=a.parent_thread_id JOIN spaces s ON s.id=t.space_id
                WHERE p.depth<7 AND p.kind!='bot' AND (s.kind='bot' OR (s.org=p.org AND t.archived=0))
            ) SELECT space,(SELECT space FROM parents WHERE kind='bot' AND depth>0 LIMIT 1) FROM parents WHERE depth=0",
            [id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"Unknown conversation")?;
        self.space(&space)?;
        if space == "today" && model::active_today(self.db)?.as_deref() != Some(id) {
            return Err("Outside device scope".into());
        }
        if let Some(bot) = bot {
            self.space(&bot)?;
        }
        Ok(space)
    }
    fn execute(&mut self, cmd: &str, args: &Value) -> Result<Value> {
        match cmd {
            "creative_action" | "creative_index" | "media_chunk" | "output_chunk" => {
                self.generation(cmd, args)
            }
            "workspace_state" | "workspace_sync" => {
                self.snapshot(cmd == "workspace_sync", &args["request"])
            }
            "workflow_card" => self.workflow_card(args),
            "ticket_review"
            | "ticket_cancel"
            | "ticket_commit"
            | "storage_review"
            | "storage_clean_reviewed"
            | "connector_draft_review"
            | "connector_draft_decide"
            | "addon_draft_review"
            | "addon_draft_decide" => self.card(cmd, args),
            "session_git" => {
                let ids: Vec<String> = parse(args["ids"].clone())?;
                if ids.len() > 12 {
                    return Err("Choose at most 12 conversations.".into());
                }
                for id in &ids {
                    self.session(id)?;
                }
                crate::organizations::renderer_git::session_git_for(
                    &self.root,
                    ids,
                    args["pr"].as_bool(),
                )
            }
            "task_progress" => {
                let ids: Vec<String> = parse(args["ids"].clone())?;
                for id in &ids {
                    self.session(id)?;
                }
                let replies = self.host.app.as_ref().map(|app| app.state::<Replies>());
                let rows = progress(
                    self.db,
                    replies.as_deref().unwrap_or(&Replies::default()),
                    &ids,
                )?;
                serde_json::to_value(rows).map_err(crate::err)
            }
            "organizations" => self.organizations(),
            "today_overview" => self.today_drawer(),
            "bots" => Ok(self.snapshot(false, &Value::Null)?["bots"].take()),
            "model_tiers" if args["operation"] == "get" => self.tiers(args),
            "tier_presets" if args["operation"] == "list" => self.tier_presets(),
            "model_catalog" => self.models(args),
            "session_servers" | "message_feedback" | "inquiry_progress" => {
                self.transcript(cmd, args)
            }
            "read_app_data" if args["key"] == "journal" => self.journal(),
            "list_routines" => self.routines(),
            "chat_routine" => self.routine_card(args),
            "code_view" | "project_diff" => self.code(cmd, args),
            "cloud_build_prepare"
            | "cloud_build_commit"
            | "cloud_release_prepare"
            | "cloud_release_commit"
            | "github_actions_prepare"
            | "github_actions_commit" => self.change_deployment(cmd, args),
            "project_artifacts"
            | "preview_list"
            | "preview_open"
            | "preview_create"
            | "artifact_preview"
            | "attachment_media"
            | "attachment_image"
            | "project_memories"
            | "engine_capabilities"
            | "list_skills"
            | "skills"
            | "search_external_sessions" => self.project(cmd, args),
            "inbox_state" | "notices" | "notices_list" | "inbox_mark" | "inbox_todo"
            | "inbox_action" | "inbox_reply" => self.inbox(cmd, args),
            "deployment_dashboard"
            | "deployments"
            | "github_actions"
            | "cloud_releases"
            | "github_actions_list"
            | "github_actions_schema"
            | "cloud_release_list"
            | "cloud_build_list"
            | "cloud_build_regions" => self.deployment(cmd, args),
            "bot_route" => {
                let id = field(args, "sessionId")?;
                self.session(id)?;
                model::query(
                    self.db,
                    Query::LeadRoute {
                        id: id.into(),
                        runner: parse(args["provider"].clone())?,
                        manual: args["manual"] == true,
                    },
                )
            }
            "bot_suggestions" => self.suggestions(args),
            "bot_control" => match self.bot(args) {
                Err(error)
                    if args["operation"] == "run"
                        && args["input"]["waitForSlot"] == true
                        && error == model::delegation::BOT_AT_CAPACITY =>
                {
                    Ok(json!({"waitingForSlot":true}))
                }
                result => result,
            },
            "reply_snapshot" => {
                let id = field(args, "sessionId")?;
                self.session(id)?;
                let app = self.host.app.as_ref().ok_or("Desktop unavailable")?;
                let snapshot = crate::renderer::replies::reply_snapshot(app.state(), id.into())?;
                serde_json::to_value(snapshot).map_err(crate::err)
            }
            _ => {
                self.write()?;
                self.action(cmd, args)
            }
        }
    }
    fn project(&self, cmd: &str, args: &Value) -> Result<Value> {
        let id = field(args, "projectId")?;
        let org = self.space(id)?;
        let root = &self.root.0;
        use crate::storage::renderer_files;
        match cmd {
            "project_artifacts" => Ok(Value::Array(renderer_files::artifacts(
                root,
                id,
                field(args, "date")?,
            )?)),
            "preview_list" => {
                serde_json::to_value(previews::list(self.previews, &org, id)?).map_err(crate::err)
            }
            "preview_open" => serde_json::to_value(previews::open(
                self.previews,
                &org,
                id,
                parse(args["id"].clone())?,
            )?)
            .map_err(crate::err),
            "preview_create" => {
                self.write()?;
                serde_json::to_value(previews::create(
                    root,
                    self.previews,
                    self.origin,
                    id,
                    field(args, "path")?,
                )?)
                .map_err(crate::err)
            }
            "artifact_preview" => {
                let session = args["sessionId"].as_str();
                if let Some(session) = session {
                    if self.session(session)? != id {
                        return Err("Wrong project".into());
                    }
                }
                let path = field(args, "path")?;
                let (bytes, mime) = renderer_files::conversation_media(root, id, session, path)?;
                Ok(Value::String(format!(
                    "data:{mime};base64,{}",
                    STANDARD.encode(bytes)
                )))
            }
            "attachment_image" | "attachment_media" => {
                Ok(Value::String(renderer_files::attachment(
                    &self.root,
                    id,
                    field(args, "id")?,
                    cmd == "attachment_image",
                )?))
            }
            "project_memories" => {
                let rows = model::query(self.db, Query::Memories { space: id.into() })?;
                Ok(Value::Array(rows.as_array().ok_or("Invalid memories")?.iter().map(|r|{
                    let text=r["text"].as_str().unwrap_or_default();
                    let (title,content)=text.split_once('\n').unwrap_or((text,""));
                    json!({"id":r["id"].to_string(),"projectId":id,"kind":r["category"],"title":title,"content":content,"sourceSession":null,"updatedAt":""})
                }).collect()))
            }
            "search_external_sessions" => crate::external_logs::search(
                root,
                id,
                field(args, "provider")?,
                args["search"].as_str().unwrap_or_default(),
                args["cursor"].as_str(),
            ),
            "engine_capabilities" | "list_skills" | "skills" => {
                self.skills(id, field(args, "provider")?, cmd == "engine_capabilities")
            }
            _ => Err("Unknown command".into()),
        }
    }
    fn skills(&self, id: &str, runner: &str, catalog: bool) -> Result<Value> {
        use crate::external_logs::skills;
        let mut rows = skills::list_for(&self.root, Some(id.into()), runner.into())?;
        rows.retain(|row| row["scope"] == "Project");
        if !catalog {
            for row in &mut rows {
                row["path"] = row["folder"].clone();
                row["scope"] = json!("project");
            }
            return Ok(Value::Array(rows));
        }
        let prefix = if runner == "codex" { "$" } else { "/" };
        let mut commands:Vec<_>=rows.iter().map(|s|json!({"name":s["name"],"description":s["name"],"enabled":s["enabled"],"kind":"skill","insert":format!("{prefix}{}",s["name"].as_str().unwrap_or_default())})).collect();
        for command in skills::commands_for(&self.root, Some(id.into()), runner.into())? {
            if command["scope"] != "User"
                && !commands
                    .iter()
                    .any(|row| row["insert"] == command["insert"])
            {
                commands.push(command);
            }
        }
        Ok(json!({"commands":commands,"agents":[],"servers":[],"note":""}))
    }
    fn directory(&self) -> Result<Vec<Value>> {
        let mut directory = self
            .root
            .read("organizations")
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| json!({"organizations":[{"id":"personal","name":"Personal"}]}));
        match directory["organizations"].take() {
            Value::Array(rows) => Ok(rows),
            _ => Err("Invalid organization directory".into()),
        }
    }
    fn shares_all(&self) -> Result<bool> {
        let rows = self.directory()?;
        Ok(!rows.is_empty()
            && rows.iter().all(|row| {
                row["id"]
                    .as_str()
                    .is_some_and(|id| !id.is_empty() && self.org(id).is_ok())
            }))
    }
    fn organizations(&self) -> Result<Value> {
        let rows = self.directory()?;
        Ok(Value::Array(
            self.device
                .orgs
                .iter()
                .map(|org| {
                    let name = rows
                        .iter()
                        .find(|r| r["id"] == *org)
                        .and_then(|r| r["name"].as_str())
                        .map(str::trim)
                        .filter(|name| !name.is_empty() && uuid::Uuid::parse_str(name).is_err())
                        .unwrap_or(
                            self.language()
                                .text("Unknown organization", "알 수 없는 조직"),
                        );
                    json!({"id":org,"name":name})
                })
                .collect(),
        ))
    }
}
