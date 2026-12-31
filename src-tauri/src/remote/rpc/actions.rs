use super::{field, model, number, parse, previews, Query, Result, Rpc};
use crate::workspace::meeting;
use crate::{
    language::{english_words, words},
    today,
    workspace::{
        self,
        model::{Mutation, Turn},
        Options,
    },
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use tauri::Manager;
use uuid::Uuid;

fn decision(args: &Value) -> Result<String> {
    if args["approvalId"]
        .as_str()
        .is_some_and(|id| id.starts_with("git-connect:"))
    {
        return Err("Unsupported command".into());
    }
    let allow = args["allow"].as_bool().ok_or("Invalid request")?;
    if args["approvalId"]
        .as_str()
        .is_some_and(|id| id.starts_with("login-code:"))
    {
        if !allow {
            return Ok("@cancel".into());
        }
        return Ok(field(&args["answers"], "loginCode")?.into());
    }
    if !allow {
        return Ok("deny".into());
    }
    let mut answers = serde_json::Map::new();
    for (key, v) in args["answers"].as_object().into_iter().flatten() {
        let answer = match v {
            Value::String(s) => s.trim().to_owned(),
            Value::Array(a) => a
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(", "),
            _ => return Err("Invalid request".into()),
        };
        if !answer.is_empty() {
            answers.insert(key.clone(), json!(answer));
        }
    }
    Ok(match answers.len() {
        0 => "approve".into(),
        1 => answers
            .values()
            .next()
            .and_then(Value::as_str)
            .unwrap_or_default()
            .into(),
        _ => Value::Object(answers).to_string(),
    })
}

impl Rpc<'_> {
    pub(super) fn mutate(&mut self, mutation: Mutation) -> Result<Value> {
        if let Some(app) = &self.host.app {
            serde_json::to_value(workspace::workspace_mutate(app.state(), mutation)?)
                .map_err(crate::err)
        } else {
            model::mutate(self.db, mutation)
        }
    }
    pub(super) fn run(&self, turn: Turn, options: Options) -> Result<()> {
        let app = self.host.app.as_ref().ok_or("Desktop unavailable")?;
        tauri::async_runtime::block_on(workspace::workspace_run(
            app.clone(),
            app.state(),
            turn,
            options,
        ))
    }
    fn submission(&mut self, space: &str, request: &str, text: &str) -> Result<String> {
        let result = self.mutate(Mutation::SubmissionThread {
            space: space.into(),
            request: request.into(),
            title: text.trim().chars().take(80).collect(),
        })?;
        Ok(field(&result, "id")?.into())
    }
    fn submit(&mut self, args: &Value, followup: bool) -> Result<Value> {
        let project = args["projectId"].as_str();
        if let Some(space) = project {
            self.space(space)?;
        }
        let session = args["sessionId"].as_str();
        if let Some(id) = session {
            let space = self.session(id)?;
            if project.is_some_and(|p| p != space) {
                return Err("Wrong project".into());
            }
        }
        let request = field(args, "clientMessageId")?;
        let files = args["attachments"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let mut text = args["prompt"].as_str().ok_or("Invalid request")?;
        if text.trim().is_empty() && !files.is_empty() {
            text = self
                .language()
                .text("Check the attached files.", "첨부 파일을 확인해 주세요.");
        }
        if text.trim().is_empty() || text.len() > 64000 {
            return Err("Invalid request".into());
        }
        let id = match session {
            Some(id) => id.to_owned(),
            None if !followup => {
                self.submission(project.ok_or("Invalid request")?, request, text)?
            }
            None => return Err("Invalid request".into()),
        };
        if !followup
            && files.is_empty()
            && self.session(&id)? == "today"
            && self.today_shortcut(&id, request, text, args)?
        {
            return Ok(json!(id));
        }
        let mut attachments = Vec::new();
        for file in files {
            let (prefix, data) = field(file, "dataUrl")?
                .split_once(',')
                .ok_or("Invalid request")?;
            if !prefix.starts_with("data:") || !prefix.ends_with(";base64") {
                return Err("Invalid request".into());
            }
            let bytes = STANDARD.decode(data).map_err(|_| "Invalid request")?;
            let media = crate::storage::media::store(
                self.db,
                &id,
                field(file, "name")?,
                std::io::Cursor::new(bytes),
            )?;
            attachments.push(json!({"name":media.name,"digest":media.digest}));
        }
        if followup {
            self.mutate(Mutation::QueueSubmission {
                thread: id.clone(),
                request: request.into(),
                text: text.into(),
                first: args["immediate"] == true,
                provider: parse(args["provider"].clone())?,
                manual_runner: args["manualRunner"] == true,
                attachments: parse(json!(attachments))?,
                skills: vec![],
            })?;
            (self.host.resume)(id.clone());
        } else {
            let mode = match args["permissionMode"].as_str() {
                Some("bypass") => "allow",
                Some("ask") => "ask",
                _ => "risky",
            };
            let options = parse(
                json!({"runner":field(args,"provider")?,"model":args["model"].as_str().unwrap_or_default(),"effort":args["effort"],"attachments":attachments}),
            )?;
            self.mutate(Mutation::Permission {
                id: id.clone(),
                mode: mode.into(),
            })?;
            let turn = Turn {
                id: id.clone(),
                request: request.into(),
                text: text.into(),
            };
            let manual = args["manualRunner"] == true;
            let options = model::fallback::next_options(self.db, &turn, options, manual)?;
            self.run(turn, options)?;
        }
        Ok(json!(id))
    }
    fn handoff(&mut self, args: &Value) -> Result<Value> {
        let source = field(args, "sourceId")?;
        let target = field(args, "targetId")?;
        self.session(source)?;
        self.session(target)?;
        let thread = model::query(self.db, Query::Thread { id: target.into() })?;
        let last = &thread["lastRun"];
        let instruction = args["instruction"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or(self.language().text(
                "Review the last reply and continue.",
                "마지막 응답을 이어서 확인해 주세요.",
            ));
        let letter = parse(
            json!({"source":source,"target":target,"action":"forward","instruction":instruction,"request":Uuid::new_v4(),
            "options":{"runner":last["runner"].as_str().unwrap_or("claude"),"model":last["model"].as_str().unwrap_or_default(),"effort":last["effort"]}}),
        )?;
        let result = self.mutate(Mutation::RelayMessage(letter))?;
        (self.host.resume)(target.into());
        Ok(result)
    }
    pub(super) fn action(&mut self, cmd: &str, args: &Value) -> Result<Value> {
        match cmd {
            "chat_routine_toggle" | "save_routine" => return self.update_routine(cmd, args),
            "remove_routine" => return self.remove_routine(args),
            "tier_presets" => return self.assign_tier_preset(args),
            "git_op" => return self.git(args),
            "mutate_app_record" => return self.change_record(args),
            "save_project_memory" | "delete_project_memory" => return self.memory(cmd, args),
            "preview_remove" => {
                previews::remove(self.previews, &self.device.orgs, parse(args["id"].clone())?)?;
                return Ok(Value::Null);
            }
            "start_work" | "submit_followup" => return self.submit(args, cmd == "submit_followup"),
            "session_handoff" => return self.handoff(args),
            "list_peers" => {
                let project = args["projectId"]
                    .as_str()
                    .or_else(|| args["spaceId"].as_str())
                    .filter(|s| !s.is_empty() && *s != "today");
                let orgs = if let Some(id) = project {
                    vec![self.space(id)?]
                } else if let Some(org) = args["org"]
                    .as_str()
                    .filter(|o| !o.is_empty() && *o != "all")
                {
                    self.org(org)?;
                    vec![org.to_owned()]
                } else {
                    self.device.orgs.clone()
                };
                return Ok(json!(meeting::visible(
                    &self.root.0,
                    &orgs,
                    project,
                    &*meeting::backend()
                )?));
            }
            "today_council" => return self.council(args),
            "import_external_session" => {
                let id = field(args, "remoteId")?;
                let project = field(args, "projectId")?;
                if self.session(id)? != project {
                    return Err("Wrong project".into());
                }
                self.db
                    .query_row(
                        "SELECT 1 FROM external_logs WHERE thread_id=? AND project_id=? AND runner=?",
                        [id, project, field(args, "provider")?],
                        |_| Ok(()),
                    )
                    .map_err(|_| "Unknown session")?;
                crate::external_logs::sync_one(&self.root.0, id)?;
                return self.snapshot(false, &Value::Null)?["sessions"]
                    .as_array()
                    .and_then(|rows| rows.iter().find(|s| s["id"] == id))
                    .cloned()
                    .ok_or_else(|| "Unknown session".into());
            }
            "manage_session"
            | "sync_external_session"
            | "stop_work"
            | "answer_work"
            | "edit_followup"
            | "hold_followup"
            | "delete_followup"
            | "retry_followup"
            | "prioritize_followup" => {}
            _ => return Err("Unsupported command".into()),
        }
        let id = field(args, "sessionId")?;
        self.session(id)?;
        match cmd {
            "sync_external_session" => crate::external_logs::sync_one(&self.root.0, id),
            "stop_work" => {
                workspace::cancel::stop_in(&self.root.0, id.into())?;
                Ok(Value::Null)
            }
            "manage_session" => {
                if args["settled"] == true {
                    self.mutate(Mutation::SettleTask { id: id.into() })
                } else if let Some(archived) = args["archived"].as_bool() {
                    self.mutate(Mutation::ArchiveThread {
                        id: id.into(),
                        archived,
                    })
                } else {
                    self.mutate(Mutation::Rename {
                        id: id.into(),
                        title: field(args, "title")?.into(),
                    })
                }
            }
            "answer_work" => {
                let result = self.mutate(Mutation::AnswerDecision {
                    thread: id.into(),
                    id: field(args, "approvalId")?.into(),
                    answer: decision(args)?,
                })?;
                (self.host.resume)(id.into());
                Ok(result)
            }
            _ => {
                use model::followups::Control;
                let op = match cmd {
                    "edit_followup" => Control::Edit,
                    "hold_followup" if args["hold"] == true => Control::Hold,
                    "hold_followup" => Control::Release,
                    "delete_followup" => Control::Delete,
                    "prioritize_followup" => Control::First,
                    "retry_followup" => Control::Retry,
                    _ => return Err("Unsupported command".into()),
                };
                let drain = !matches!(op, Control::Hold | Control::Delete);
                let result = self.mutate(Mutation::QueueControl {
                    thread: id.into(),
                    id: number(args, "messageId")?,
                    op,
                    expected: args["expected"].as_str().map(str::to_owned),
                    text: args["prompt"].as_str().unwrap_or_default().into(),
                })?;
                if drain {
                    (self.host.resume)(id.into());
                }
                Ok(result)
            }
        }
    }
    fn today_shortcut(
        &mut self,
        id: &str,
        request: &str,
        text: &str,
        args: &Value,
    ) -> Result<bool> {
        let prompt = text.trim().to_ascii_lowercase();
        if let Some((label, number)) = prompt.split_once('#') {
            if words("open_suggestion").contains(&label.trim_end())
                && !number.is_empty()
                && number.bytes().all(|b| b.is_ascii_digit())
            {
                let action = today::Action::SelectSuggestion {
                    thread: id.into(),
                    selector: format!("#{number}"),
                };
                let org = today::proposal_org(self.db, "all".into(), &action)?;
                self.org(&org)?;
                if let Some(app) = &self.host.app {
                    today::today_control(app.state(), app.clone(), org, action)?;
                } else {
                    today::dispatch(self.db, &org, action)?;
                }
                return Ok(true);
            }
        }
        if args["customProviderId"]
            .as_str()
            .is_some_and(|s| !s.is_empty())
            || (prompt != "/briefing" && !words("daily_briefing").contains(&prompt.as_str()))
        {
            return Ok(false);
        }
        let input = today::dialogue::Request {
            kind: today::dialogue::Kind::Briefing,
            thread: id.into(),
            organization: "all".into(),
            request: request.into(),
            language: if english_words("daily_briefing").contains(&prompt.as_str()) {
                "en"
            } else {
                "ko"
            }
            .into(),
            text: text.into(),
        };
        self.dialogue(
            input,
            parse(json!({"runner":field(args,"provider")?,"model":"","effort":null}))?,
        )?;
        Ok(true)
    }
    fn dialogue(&self, input: today::dialogue::Request, options: Options) -> Result<()> {
        let path = self.root.0.clone();
        let host = self.host.clone();
        let run = move |started: std::sync::mpsc::Sender<Result<()>>| {
            let notify = move || {
                let _ = started.send(Ok(()));
            };
            if let Some(app) = host.app {
                return today::dialogue::run_dialogue(path, app, input, options, notify);
            }
            #[cfg(test)]
            if let Some(answer) = host.answer {
                let hidden = today::dialogue::privacy(&path, &input.organization)?;
                if input.kind == today::dialogue::Kind::Meeting {
                    return meeting::start(
                        &mut model::database(&path)?,
                        &path,
                        &input,
                        &hidden,
                        notify,
                        meeting::Engine::new(
                            std::sync::Arc::new(move |s, _| answer(s)),
                            meeting::backend(),
                        ),
                        &options,
                    );
                }
                return today::dialogue::respond_started(
                    &mut model::database(&path)?,
                    &input,
                    &hidden,
                    notify,
                    |prompt| answer(prompt),
                );
            }
            Err("Desktop unavailable".into())
        };
        let (tx, rx) = std::sync::mpsc::channel();
        tauri::async_runtime::spawn_blocking(move || {
            let outcome = run(tx.clone());
            let _ = tx.send(outcome);
        });
        rx.recv().map_err(|_| "Desktop unavailable")?
    }
    fn council(&mut self, args: &Value) -> Result<Value> {
        let existing = args["sessionId"].as_str().filter(|s| !s.is_empty());
        let space = existing.map(|id| self.session(id)).transpose()?;
        let target = args["spaceId"]
            .as_str()
            .or(space.as_deref())
            .unwrap_or("today");
        let org = self.space(target)?;
        if space.as_deref().is_some_and(|s| s != target) {
            return Err("Wrong space.".into());
        }
        let organization = if target == "today" {
            let scope = args["org"]
                .as_str()
                .filter(|v| !v.is_empty())
                .unwrap_or("all");
            if scope != "all" {
                self.org(scope)?;
            }
            scope.to_owned()
        } else {
            org
        };
        let text = field(args, "prompt")?;
        if meeting::participants(
            self.db,
            &self.root.0,
            target,
            &organization,
            text,
            &self.hidden,
            &*meeting::backend(),
        )?
        .is_empty()
        {
            return Ok(json!({"council":false}));
        }
        let request = field(args, "clientMessageId")?;
        let thread = match existing {
            Some(id) if space.as_deref() == Some(target) => id.to_owned(),
            Some(_) => return Err("Wrong organization".into()),
            None => self.submission(target, request, text)?,
        };
        let input = today::dialogue::Request {
            kind: today::dialogue::Kind::Meeting,
            thread: thread.clone(),
            organization,
            request: request.into(),
            language: self.language().code().into(),
            text: text.into(),
        };
        let options = parse(
            json!({"runner":args["provider"].as_str().unwrap_or("claude"),"model":args["model"].as_str().unwrap_or_default(),"effort":null}),
        )?;
        self.dialogue(input, options)?;
        Ok(json!({"council":true,"sessionId":thread}))
    }
}

#[test]
fn meeting_phone() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = model::database(dir.path()).unwrap();
    let host = super::Host {
        answer: Some(std::sync::Arc::new(|_| Ok("Reply".into()))),
        resume: std::sync::Arc::new(|_| {}),
        app: None,
    };
    let device = super::Device {
        id: "phone".into(),
        orgs: vec!["personal".into()],
        writable: true,
    };
    let mut rpc = Rpc {
        db: &mut db,
        root: super::ProfileRoot(dir.path().into()),
        device: &device,
        host: &host,
        previews: &Default::default(),
        origin: "",
        hidden: vec![],
    };
    assert_eq!(rpc.action("list_peers", &json!({})).unwrap(), json!([]));
    rpc.db.execute_batch("INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES('p','project','Project','personal'),('b','bot','Writer','personal'),('x','project','Private','other');").unwrap();
    for space in ["p", "today", "x"] {
        let result = rpc.council(
            &json!({"spaceId":space,"org":"all","prompt":"@Writer plan","clientMessageId":space}),
        );
        if space == "x" {
            assert!(result.is_err())
        } else {
            assert_eq!(result.unwrap()["council"], true)
        }
    }
}
