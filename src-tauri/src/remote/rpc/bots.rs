use super::{field, model, parse, Result, Rpc};
use crate::{today, workspace::model::Turn};
use serde_json::{json, Value};
use tauri::Manager;

impl Rpc<'_> {
    fn bot_operation(&mut self, org: &str, operation: Value) -> Result<Value> {
        self.org(org)?;
        let action = parse(json!({"kind":"bot","operation":operation}))?;
        if let Some(app) = &self.host.app {
            serde_json::to_value(today::today_control(
                app.state(),
                app.clone(),
                org.into(),
                action,
            )?)
            .map_err(crate::err)
        } else {
            today::dispatch(self.db, org, action)
        }
    }
    pub(super) fn suggestions(&mut self, args: &Value) -> Result<Value> {
        if !self.shares_all()? {
            return Err(super::BOT_SUGGESTIONS_NEED_EVERY_ORGANIZATION.into());
        }
        let operation = field(args, "operation")?;
        match operation {
            "list" => {
                let mut rows = Vec::new();
                for org in self.directory()? {
                    let org = field(&org, "id")?;
                    let group =
                        self.bot_operation(org, json!({"kind":"suggestions","operation":"list"}))?;
                    rows.extend(
                        group
                            .as_array()
                            .ok_or("Invalid suggestion list")?
                            .iter()
                            .cloned(),
                    );
                }
                return Ok(Value::Array(rows));
            }
            "draft" => {}
            "accept" | "dismiss" => self.write()?,
            _ => return Err("Unsupported suggestion action".into()),
        }
        let raw = field(args, "id")?;
        let id = raw
            .strip_prefix("proposal-")
            .unwrap_or(raw)
            .parse::<i64>()
            .map_err(|_| "Invalid proposal")?;
        let org: String = self
            .db
            .query_row(
                "SELECT org FROM bot_proposals WHERE id=? AND state='pending'",
                [id],
                |row| row.get(0),
            )
            .map_err(|_| "Choose a pending suggestion.")?;
        self.bot_operation(
            &org,
            json!({"kind":"suggestions","operation":operation,"id":id,"patch":args["patch"]}),
        )
    }
    pub(super) fn bot(&mut self, args: &Value) -> Result<Value> {
        let input = &args["input"];
        let op = field(args, "operation")?;
        if op == "list" {
            let mut rows = Vec::new();
            for org in &self.device.orgs {
                let group = self.bot_operation(org, json!({"kind":"dismissedCreations"}))?;
                rows.extend(
                    group
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|b| {
                            b["projectId"]
                                .as_str()
                                .is_some_and(|id| self.space(id).is_ok())
                        })
                        .cloned(),
                );
            }
            return Ok(Value::Array(rows));
        }
        if !matches!(op, "get" | "memory" | "log" | "memoryMigrationPreview") {
            self.write()?;
        }
        if op == "reorder" {
            let org = field(input, "org")?;
            self.org(org)?;
            let mut ids = parse::<Vec<String>>(input["ids"].clone())?;
            ids.retain(|id| !id.starts_with("proposal-"));
            for id in &ids {
                if self.space(id)? != org {
                    return Err("Wrong organization".into());
                }
            }
            return self.bot_operation(org, json!({"kind":"reorder","ids":ids}));
        }
        let bot = field(input, "id")?;
        if let Some(number) = bot.strip_prefix("proposal-") {
            let proposal = number.parse::<i64>().map_err(|_| "Invalid request")?;
            let space = field(args, "projectId")?;
            let org = self.space(space)?;
            let org = if space == "today" { "personal" } else { &org };
            let approve = match op {
                "get" => None,
                "activate" => Some(true),
                "dismiss" => Some(false),
                _ => return Err("Invalid request".into()),
            };
            let organization = input["organization"]
                .as_str()
                .filter(|_| approve == Some(true));
            if let Some(target) = organization {
                self.org(target)?;
            }
            return self.bot_operation(org,json!({"kind":"creationCard","space":space,"proposal":proposal,"approve":approve,"organization":organization}));
        }
        let org = self.space(bot)?;
        let project = input["projectId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .or_else(|| args["projectId"].as_str().filter(|s| !s.is_empty()));
        if let Some(id) = project {
            if self.space(id)? != org {
                return Err("Wrong organization".into());
            }
        }
        match op {
            "watchAlert"=>{
                let result=self.bot_operation(&org,json!({"kind":"watchAlert","bot":bot,"notice":input["notice"]}))?;
                if result["queued"]==true{(self.host.resume)(field(&result,"sessionId")?.into());}
                Ok(result)
            }
            "decideNext" => self.bot_operation(&org,json!({"kind":"decideNext","bot":bot,"id":field(input,"gateId")?,"approve":input["approve"]})),
            "chat" => self.bot_operation(&org, json!({"kind":"openChat","bot":bot})),
            "memory" => self.bot_operation(&org, json!({"kind":"memoryView","bot":bot})),
            "log" => self.bot_operation(&org, json!({"kind":"logList","bot":bot,"query":input["query"],"limit":input["limit"],"before":input["before"]})),
            "memoryMigrationPreview" => self.bot_operation(&org, json!({"kind":"memoryMigrationPreview","bot":bot})),
            "memoryMigrationApply" => self.bot_operation(&org, json!({"kind":"memoryMigrationApply","bot":bot})),
            "save" | "pause" | "activate" | "get" => {
                let settings = json!({"kind":"rendererSettings","bot":bot,"op":op,"revision":input["revision"],"patch":input["patch"]});
                self.bot_operation(&org, settings)
            }
            "run" => {
                let request = field(input, "requestId")?;
                let text = field(input, "prompt")?;
                if input.get("sessionId").is_some() {
                    let child = field(input, "sessionId")?;
                    self.session(child)?;
                    let result = self.mutate(model::Mutation::ResumeTask {
                        bot: bot.into(),
                        project: project.ok_or("Choose a project")?.into(),
                        child: child.into(),
                        text: text.into(),
                        request: request.into(),
                    })?;
                    if result["started"] == true {
                        (self.host.resume)(child.into());
                    }
                    return Ok(result);
                }
                let chat = self.bot_operation(&org, json!({"kind":"openChat","bot":bot}))?;
                let details = self.bot_operation(&org, json!({"kind":"details","bot":bot}))?;
                let mut id = field(&chat, "sessionId")?.to_string();
                if let Some(project) = project.filter(|id| *id != bot) {
                    let task = self.mutate(model::Mutation::Delegate {
                        from: id,
                        project: project.into(),
                        text: text.into(),
                        request: request.into(),
                    })?;
                    id = field(&task, "id")?.into();
                }
                self.session(&id)?;
                let options = parse(
                    json!({"runner":details["definition"]["runner"].as_str().unwrap_or("claude"),"model":"","effort":null}),
                )?;
                self.run(
                    Turn {
                        id: id.clone(),
                        request: request.into(),
                        text: text.into(),
                    },
                    options,
                )?;
                Ok(json!({"sessionId":id}))
            }
            _ => Err("Unsupported bot action".into()),
        }
    }
}
