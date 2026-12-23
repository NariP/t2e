use super::{field, number, parse, review::Review, Result, Rpc};
use crate::{
    organizations::{git_actions, renderer_git},
    renderer, routines,
    workspace::model::Mutation,
};
use serde_json::{json, Value};
use tauri::Emitter;

fn schedule(item: &Value, stored: &Value) -> Result<Value> {
    let at = |fallback: Option<i64>| {
        item["nextRun"]
            .as_str()
            .and_then(|text| chrono::DateTime::parse_from_rfc3339(text).ok())
            .map(|time| time.timestamp())
            .or(fallback)
            .ok_or_else(|| "Invalid time".to_string())
    };
    let kept = matches!(stored["kind"].as_str(), Some("interval" | "cron"));
    Ok(match item["scheduleKind"].as_str() {
        Some("interval") => {
            let minutes = item["intervalMinutes"].as_u64().unwrap_or(5).max(5);
            json!({"kind":"interval","minutes":minutes,"anchor":at(Some(super::super::store::unix_now()))?})
        }
        Some("cron") => {
            json!({"kind":"cron","expr":item["cron"].as_str().unwrap_or_default().trim()})
        }
        None if kept => stored.clone(),
        _ => json!({"kind":"clock","at":at(None)?,"repeat":item["repeat"]}),
    })
}
impl Rpc<'_> {
    fn project_org(&self, id: &str) -> Result<String> {
        let org = self.space(id)?;
        let project: bool = self
            .db
            .query_row("SELECT kind='project' FROM spaces WHERE id=?", [id], |r| {
                r.get(0)
            })
            .map_err(|_| "Unknown project")?;
        if !project {
            return Err("Choose a project".into());
        }
        Ok(org)
    }

    pub(super) fn code(&self, cmd: &str, args: &Value) -> Result<Value> {
        let project = args["projectId"].as_str();
        let session = args["sessionId"].as_str();
        if let Some(id) = session {
            let space = self.session(id)?;
            if project.is_some_and(|p| p != space) {
                return Err("Wrong project".into());
            }
            self.project_org(&space)?;
        } else {
            self.project_org(field(args, "projectId")?)?;
        }
        if cmd == "project_diff" {
            return serde_json::to_value(renderer_git::diff_for(
                &self.root,
                field(args, "projectId")?,
            )?)
            .map_err(crate::err);
        }
        renderer_git::remote_view_for(
            &self.root,
            session,
            project,
            field(args, "what")?,
            &args["input"],
        )
    }

    pub(super) fn git(&self, args: &Value) -> Result<Value> {
        let thread = field(args, "sessionId")?;
        let project = self.session(thread)?;
        let org = self.project_org(&project)?;
        let op = field(args, "operation")?;
        let review = Review::new(self.device, &org, &format!("git:{op}"), thread);
        if args.get("token").is_some() {
            let token = review.take(field(args, "token")?)?;
            let result = git_actions::run_card(
                &self.root.0,
                thread,
                git_actions::Action::Apply {
                    token: token.parse().map_err(|_| "Invalid review")?,
                },
            )?;
            return Ok(json!({"result":if result["conflict"]==true {"conflict"}else{"done"}}));
        }
        let text = |key: &str| args["input"][key].as_str().unwrap_or_default().to_owned();
        let action = git_actions::Action::Preview {
            operation: parse(args["operation"].clone())?,
            target: text("target"),
            message: text("message"),
            upstream: text("upstream"),
        };
        let mut card = git_actions::run_card(&self.root.0, thread, action)?;
        if let Some(subject) = card["subject"].as_object_mut() {
            subject.remove("organization");
            subject.remove("repository");
        }
        review.issue(card, "token")
    }

    pub(super) fn memory(&mut self, cmd: &str, args: &Value) -> Result<Value> {
        let space = field(args, "projectId")?.to_owned();
        let org = self.project_org(&space)?;
        if !args["memoryId"].is_null() {
            let id = number(args, "memoryId")?;
            if !self
                .db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM memories WHERE id=?1 AND space_id=?2 AND (org='' OR org=?3))",
                    rusqlite::params![id, space, org],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(|e| e.to_string())?
            {
                return Err("Outside device scope".into());
            }
        }
        if cmd == "delete_project_memory" {
            return self.mutate(Mutation::DeleteMemory {
                space,
                id: number(args, "memoryId")?,
            });
        }
        let id = if args["memoryId"].is_null() {
            None
        } else {
            Some(number(args, "memoryId")?)
        };
        let title = field(args, "title")?;
        let content = args["content"].as_str().unwrap_or_default();
        let text = if content.is_empty() {
            title.to_owned()
        } else {
            format!("{title}\n{content}")
        };
        self.mutate(Mutation::SaveMemory {
            space,
            id,
            category: args["kind"].as_str().unwrap_or("note").into(),
            text,
        })
    }

    fn record_scope(&self, row: &Value) -> Result<()> {
        let org = field(row, "org")?;
        self.org(org)?;
        if let Some(id) = row["projectId"].as_str().filter(|id| !id.is_empty()) {
            if self.project_org(id)? != org {
                return Err("Wrong organization".into());
            }
        }
        if !row["source"].is_null() {
            let source = &row["source"];
            let session = field(source, "sessionId")?;
            self.session(session)?;
            let message = number(source, "messageId")?;
            self.db
                .query_row(
                    "SELECT 1 FROM messages WHERE id=? AND thread_id=? AND internal=0",
                    rusqlite::params![message, session],
                    |_| Ok(()),
                )
                .map_err(|_| "Wrong source")?;
        }
        Ok(())
    }

    pub(super) fn change_record(&self, args: &Value) -> Result<Value> {
        if field(args, "key")? != "journal" {
            return Err("Unsupported record".into());
        }
        let id = field(args, "id")?;
        let expected = args.get("expected").filter(|v| !v.is_null());
        let value = args.get("value").filter(|v| !v.is_null());
        for row in [expected, value].into_iter().flatten() {
            self.record_scope(row)?;
        }
        renderer::change_journal(&self.root, id, value.cloned(), expected.cloned())?;
        self.journal()
    }

    pub(super) fn routine_card(&self, args: &Value) -> Result<Value> {
        let id = field(args, "id")?;
        let project = args
            .get("spaceId")
            .or_else(|| args.get("projectId"))
            .and_then(Value::as_str)
            .ok_or("Choose a routine space")?;
        self.space(project)?;
        self.routines()?
            .as_array_mut()
            .and_then(|rows| {
                rows.iter_mut()
                    .find(|row| row["id"] == id && row["spaceId"] == project)
            })
            .map(Value::take)
            .ok_or_else(|| "Unknown routine".into())
    }

    pub(super) fn update_routine(&self, cmd: &str, args: &Value) -> Result<Value> {
        let item = if cmd == "save_routine" {
            &args["item"]
        } else {
            args
        };
        let fresh = cmd == "save_routine" && item["id"].as_str().unwrap_or_default().is_empty();
        let card = if fresh {
            json!({"spaceId": field(item, "spaceId")?})
        } else {
            self.routine_card(item)?
        };
        let id = card["id"].as_str();
        let project = field(&card, "spaceId")?;
        let org = self.space(project)?;
        let enabled = parse(item["enabled"].clone())?;
        let known = |rows: &Value| -> Vec<String> {
            let rows = rows.as_array().into_iter().flatten();
            rows.filter_map(|row| row["id"].as_str().map(str::to_owned))
                .collect()
        };
        let earlier = known(&routines::control(
            &self.root.0,
            &org,
            routines::Action::List,
        )?);
        let action = if cmd == "chat_routine_toggle" {
            routines::Action::CompareToggle {
                id: id.ok_or("Unknown routine")?.into(),
                expected: parse(item["expected"].clone())?,
                enabled,
            }
        } else {
            let mut spec: Value = match id {
                Some(id) => self
                    .db
                    .query_row(
                        "SELECT definition FROM routines WHERE id=? AND org=?",
                        [id, &org],
                        |r| r.get::<_, String>(0),
                    )
                    .map_err(|_| "Unknown routine")
                    .and_then(|s| serde_json::from_str(&s).map_err(|_| "Invalid routine"))?,
                None => {
                    json!({"spaceId":project,"options":{},"whenBusy":"queue","artifactRef":null})
                }
            };
            if spec["spaceId"] != project {
                return Err("Wrong project".into());
            }
            let (canonical, legacy) = (item.get("sessionId"), item.get("targetSessionId"));
            if canonical
                .zip(legacy)
                .is_some_and(|(left, right)| left != right)
            {
                return Err("Wrong session".into());
            }
            let session_id = canonical.or(legacy).cloned().unwrap_or(Value::Null);
            if let Some(session) = session_id.as_str() {
                if self.session(session)? != project {
                    return Err("Wrong session".into());
                }
            }
            spec["sessionId"] = session_id;
            spec["name"] = item["name"].clone();
            spec["prompt"] = item["prompt"].clone();
            spec["options"]["runner"] = item["provider"].clone();
            spec["options"]["model"] = json!(item["model"].as_str().unwrap_or_default());
            spec["options"]["effort"] = item["effort"].clone();
            if let Some(busy) = item.get("whenBusy") {
                spec["whenBusy"] = busy.clone();
            }
            spec["trigger"] = if let Some(parent) =
                item["afterRoutine"].as_str().filter(|v| !v.is_empty())
            {
                let visible = self.routines()?;
                let source = visible
                    .as_array()
                    .and_then(|r| r.iter().find(|v| v["id"] == parent))
                    .ok_or("Unknown parent routine")?;
                if self.space(field(source, "spaceId")?)? != org {
                    return Err("Wrong parent".into());
                }
                json!({"kind":"after","parent":parent,"on":item["afterStatus"].as_str().unwrap_or("success")})
            } else {
                schedule(item, &spec["trigger"])?
            };
            if let Some(command) = item.get("precheckCommand") {
                let command = command.as_str().unwrap_or_default().trim();
                let seconds = item["precheckTimeoutSecs"].as_u64().unwrap_or(15);
                spec["precheck"] = if command.is_empty() {
                    Value::Null
                } else {
                    json!({"command":command,"timeoutSecs":seconds.clamp(1, 30)})
                };
            }
            routines::Action::Save {
                id: id.map(str::to_owned),
                spec: Box::new(parse(spec)?),
                enabled,
            }
        };
        let saved = routines::control(&self.root.0, &org, action)?;
        self.routines_changed();
        let Some(id) = id else {
            let made = known(&saved)
                .into_iter()
                .find(|id| !earlier.contains(id))
                .ok_or("Unknown routine")?;
            return self.routine_card(&json!({"id":made,"spaceId":project}));
        };
        self.routine_card(&json!({"id":id,"spaceId":project}))
    }

    pub(super) fn remove_routine(&self, args: &Value) -> Result<Value> {
        let id = field(args, "id")?;
        let listed = self.routines()?;
        let rows = listed.as_array().into_iter().flatten();
        let card = rows
            .into_iter()
            .find(|row| row["id"] == id)
            .ok_or("Unknown routine")?;
        let org = self.space(field(card, "spaceId")?)?;
        routines::control(
            &self.root.0,
            &org,
            routines::Action::Remove { id: id.into() },
        )?;
        self.routines_changed();
        self.routines()
    }

    fn routines_changed(&self) {
        if let Some(app) = &self.host.app {
            routines::start(app, &self.root.0);
            let _ = app.emit("t2e:jobs", ());
        }
    }
}
