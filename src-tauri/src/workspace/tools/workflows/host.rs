use super::{
    super::{route, scope, Context, Effect},
    code,
    driver::{self, Tools},
    start_run,
    state::{self, Item, Outcome, Result, Run, CODE},
};
use crate::{
    artifacts::workflow_definition::Source,
    jobs::{codemode_batch, WaitFor},
    workspace::{self, model::database},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::LazyLock,
    time::Duration,
};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

const REPEATABLE: &str = "repeatableCode";
static EPOCH: LazyLock<Uuid> = LazyLock::new(Uuid::new_v4);

fn reads_connector(root: &Path, context: &Value, input: &Value) -> bool {
    let found = crate::artifacts::handle(
        root,
        json!({"op":"get","id":input["connectorId"],"context":context}),
    );
    found.is_ok_and(|item| {
        item["bundle"]["manifest"]["actions"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|a| a["id"] == input["action"] && a["operation"] == "read")
    })
}

pub(super) fn read_only(root: &Path, context: &Value, action: &str, input: &Value) -> bool {
    if action == "bot_team" {
        return false;
    }
    if action == "connector" && !input["action"].is_null() {
        return reads_connector(root, context, input);
    }
    action != "background_tasks"
        && codemode_batch::step_safety(action, input, codemode_batch::ToolSafetyClass::ReadOnly)
            == codemode_batch::ToolSafetyClass::ReadOnly
}

fn await_result(action: &str, raw: Value) -> Outcome {
    let wait = match action {
        "background_run" => raw["jobId"]
            .as_str()
            .map(|id| WaitFor::Background { id: id.into() }),
        "generate" => raw["job"]
            .as_str()
            .map(|id| WaitFor::Generation { id: id.into() }),
        "bot_run" => raw["sessionId"]
            .as_str()
            .map(|id| WaitFor::Conversation { id: id.into() }),
        "bot_consult" if raw["awaitReply"].as_bool() == Some(true) && raw["dryRun"] != true => raw
            ["sessionId"]
            .as_str()
            .map(|id| WaitFor::Conversation { id: id.into() }),
        "bot_team" => raw["board"]["id"]
            .as_str()
            .or_else(|| raw["boardId"].as_str())
            .map(|id| WaitFor::SwarmBoard { id: id.into() }),
        "swarm_board"
            if raw["waitingForBoard"].as_bool() == Some(true)
                || (raw["created"].as_bool() == Some(true) && raw["state"] == "active") =>
        {
            raw["board"]["id"]
                .as_str()
                .or_else(|| raw["boardId"].as_str())
                .map(|id| WaitFor::SwarmBoard { id: id.into() })
        }
        _ => None,
    };
    if let Some(target) = wait {
        let value = json!(target);
        return Outcome::Waiting {
            kind: value["kind"].as_str().unwrap_or_default().into(),
            id: value["id"].as_str().unwrap_or_default().into(),
        };
    }
    Outcome::Done(raw)
}

fn observe_code(kind: &str, id: &str) -> Option<Outcome> {
    let progress = id
        .parse()
        .map_or(code::Progress::Lost, |id: Uuid| code::progress(id));
    match progress {
        code::Progress::Running => None,
        code::Progress::Finished(outcome) => Some(outcome),
        code::Progress::Lost if kind == REPEATABLE => Some(Outcome::Pending),
        code::Progress::Lost => Some(Outcome::Uncertain(state::CLOSED.into())),
    }
}

pub(super) fn code_folder(
    root: &Path,
    scope: &super::super::Scope,
    thread: &str,
) -> Result<PathBuf> {
    if scope.project {
        return crate::organizations::background::directory(root, thread).map(|(path, _)| path);
    }
    let home = root.join("agent-home").join(thread);
    std::fs::create_dir_all(&home).map_err(crate::err)?;
    home.canonicalize().map_err(crate::err)
}

fn code_review(
    run: &Run,
    item: &Item,
    folder: &Path,
    asks: bool,
    display: crate::language::Language,
) -> Result<Option<Outcome>> {
    let source: Source = serde_json::from_value(item.input["code"].clone()).map_err(crate::err)?;
    if let Some((hash, text)) = code::changed(folder, &source, display)? {
        let mut input = item.input.clone();
        input["code"]["hash"] = json!(hash);
        let file = source.file.unwrap_or_default();
        return Ok(Some(Outcome::Approval(json!({
            "title":display.fill("Review changed code · {file}","바뀐 코드 확인 · {file}",&[("file", &file)]),
            "details":{"code":text,"input":item.input["input"]},
            "input":input,
        }))));
    }
    if asks && !run.auto && !item.approved {
        let shown = source.source.or(source.file);
        return Ok(Some(Outcome::Approval(
            json!({"title":display.text("Run code", "코드 실행"),"details":{"code":shown,"input":item.input["input"]}}),
        )));
    }
    Ok(None)
}

fn start_code(
    root: &Path,
    scope: &super::super::Scope,
    run: &Run,
    item: &Item,
    asks: bool,
) -> Result<Outcome> {
    let folder = code_folder(root, scope, &run.thread_id)?;
    let display = crate::language::Language::read(root);
    if let Some(review) = code_review(run, item, &folder, asks, display)? {
        return Ok(review);
    }
    let input = &item.input;
    let repeatable = input["repeatable"] == true;
    code::start(
        item.request,
        code::Job {
            run: run.id,
            source: serde_json::from_value(input["code"].clone()).map_err(crate::err)?,
            input: input["input"].clone(),
            minutes: input["minutes"].as_u64().unwrap_or(10),
            folder,
            scratch: workspace::scratch::folder(root, &run.thread_id)?,
            process_home: root.join("process-home"),
            home: crate::onboarding::profiles::personal_home(),
            test: run.test,
            display,
        },
    );
    Ok(Outcome::Waiting {
        kind: if repeatable { REPEATABLE } else { CODE }.into(),
        id: item.request.to_string(),
    })
}

fn lookup_result(db: &Connection, run: &Run, kind: &str, id: &str) -> Result<Option<Outcome>> {
    if matches!(kind, CODE | REPEATABLE) {
        return Ok(observe_code(kind, id));
    }
    let (status, value) = match kind {
        "conversation" => {
            let Some(result) = crate::jobs::conversation_result(db, id)? else {
                return Ok(None);
            };
            let okay = !result.starts_with("Conversation failed")
                && !result.starts_with("Conversation uncertain")
                && !result.starts_with("Conversation cancelled");
            return Ok(Some(if okay {
                let text = result
                    .strip_prefix("Conversation completed: ")
                    .unwrap_or(&result);
                Outcome::Done(json!({"sessionId":id,"result":text}))
            } else {
                Outcome::Failed(result)
            }));
        }
        "background" => {
            let status = crate::organizations::background::job_state(db, &run.org, id)?;
            let text: Option<String> = db
                .query_row(
                    "SELECT output FROM background_commands WHERE id=? AND thread_id=?",
                    params![id, run.thread_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(crate::err)?;
            (status, json!({"jobId":id,"output":text}))
        }
        "generation" => {
            let status =
                crate::storage::creative::job_state(db, &run.org, Some(&run.thread_id), id)?;
            let mut query=db.prepare("SELECT digest,name FROM creative_outputs WHERE job=? AND thread_id=? ORDER BY rowid").map_err(crate::err)?;
            let outputs = query
                .query_map(params![id, run.thread_id], |r| {
                    Ok(json!({"digest":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?}))
                })
                .map_err(crate::err)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(crate::err)?;
            let thumbnail = outputs.first().cloned();
            (
                status,
                json!({"job":id,"outputs":outputs,"thumbnail":thumbnail}),
            )
        }
        "workflow" => {
            let child_id: Uuid = id.parse().map_err(crate::err)?;
            let Some((_, child)) = state::load(db, child_id)? else {
                return Ok(Some(Outcome::Uncertain(
                    "The result could not be found.".into(),
                )));
            };
            if child.parent != Some(run.id) {
                return Ok(Some(Outcome::Uncertain(
                    "The result could not be found.".into(),
                )));
            }
            if child.state.needs_user() {
                return Ok(None);
            }
            (Some(child.state.name().to_owned()), child.view())
        }
        "swarmBoard" => {
            let row: Option<(String, Option<String>, Option<String>)> = db
                .query_row(
                    "SELECT state, staging_branch, summary FROM swarm_boards WHERE id=?1 AND org=?2",
                    params![id, run.org],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(crate::err)?;
            match row {
                Some((state, staging_branch, summary)) => (
                    Some(state),
                    json!({
                        "boardId": id,
                        "stagingBranch": staging_branch,
                        "summary": summary,
                    }),
                ),
                None => (None, Value::Null),
            }
        }
        _ => return Ok(Some(Outcome::Uncertain("Unknown result type.".into()))),
    };
    Ok(match status.as_deref() {
        Some("done" | "succeeded" | "completed" | "complete" | "success") => {
            Some(Outcome::Done(value))
        }
        Some("failed" | "cancelled" | "stopped" | "interrupted") => Some(Outcome::Failed(format!(
            "{kind}: {}",
            status.unwrap_or_default()
        ))),
        Some("uncertain") | None => Some(Outcome::Uncertain(format!(
            "{kind}: the result is unknown."
        ))),
        _ => None,
    })
}

fn failed(action: &str, read: bool, input: &Value, reason: String) -> Outcome {
    use codemode_batch::ToolSafetyClass::{ApprovalRequired, ExternalSend, ReadOnly};
    let unknown = if ["connector", "inbox_reply", "generate"].contains(&action) {
        reason.contains(crate::artifacts::UNCONFIRMED)
    } else {
        matches!(
            codemode_batch::step_safety(action, input, ReadOnly),
            ExternalSend | ApprovalRequired
        )
    };
    if unknown && !read {
        Outcome::Uncertain(reason)
    } else {
        Outcome::Failed(reason)
    }
}

fn script_review(permitted: bool, input: &Value, script: &Value) -> Option<Outcome> {
    if permitted && input["version"] == script["version"] {
        return None;
    }
    let mut pinned = input.clone();
    pinned["version"] = script["version"].clone();
    Some(Outcome::Approval(json!({
        "title":script["name"],
        "details":{"inputs":input["inputs"],"steps":script["steps"]},
        "input":pinned,
    })))
}

struct Host<'a> {
    root: &'a Path,
    db: &'a Connection,
    app: &'a AppHandle,
}

pub(crate) fn notify(app: &AppHandle, root: &Path, effect: Effect) {
    match effect {
        Effect::Workflows => start(app, root),
        Effect::Drain(thread) => workspace::schedule_drain(app, thread.to_owned()),
        Effect::Routines => crate::routines::start(app, root),
        Effect::Start {
            thread,
            request,
            text,
            options,
        } => {
            let turn = workspace::model::Turn {
                id: thread.into(),
                request: request.into(),
                text: text.into(),
            };
            let app = app.clone();
            let root = root.to_owned();
            std::thread::spawn(move || {
                if let Err(reason) = workspace::run_locally(&app, &root, &turn, *options, true) {
                    if let Ok(db) = database(&root) {
                        let _ = workspace::model::delegation::abandon(
                            &db,
                            &turn.id,
                            &turn.request,
                            &reason,
                        );
                    }
                }
            });
        }
    }
}

fn with_permission(
    permitted: bool,
    input: &Value,
    mut invoke: impl FnMut(&Value) -> Value,
    ticket: impl FnOnce(&str, bool) -> Result<Outcome>,
) -> Result<Outcome> {
    let mut input = input.clone();
    if let Some(fields) = input.as_object_mut() {
        fields.remove("confirmToken");
    }
    let mut result = invoke(&input);
    if let Some(token) = result["approvalRequired"]["token"].as_str() {
        if !permitted {
            return Ok(Outcome::Approval(
                json!({"title":result["approvalRequired"]["title"],"details":result["approvalRequired"]["details"]}),
            ));
        }
        input["confirmToken"] = json!(token);
        result = invoke(&input);
    }
    if let Some(id) = result["ticket"].as_str() {
        return ticket(id, permitted);
    }
    Ok(Outcome::Done(result))
}

fn execute(app: &AppHandle, root: &Path, run: &Run, action: &str, item: &Item) -> Result<Outcome> {
    let db = database(root)?;
    let mut scope = scope(&db, &run.thread_id)?;
    if super::organization(root, &scope, &json!({"org":run.org})).is_err()
        || super::artifact(root, &scope, &run.org, run.artifact).is_err()
    {
        return Ok(Outcome::Failed(
            "Workflow scope is no longer available.".into(),
        ));
    }
    scope.org.clone_from(&run.org);
    let note = |effect: Effect<'_>| notify(app, root, effect);
    let ctx = Context {
        db: &db,
        root,
        thread: &run.thread_id,
        options: &run.options,
        notify: &note,
        read_only: run.test && action != "workflow_run",
    };
    let mut input = item.input.clone();
    let Some(fields) = input.as_object_mut() else {
        return Ok(Outcome::Failed("Tool input must be an object".into()));
    };
    fields.remove("confirmToken");
    if matches!(action, "background_run" | "bot_run") {
        fields.insert("requestId".into(), json!(item.request));
    }
    if action == "workflow_run" {
        let child_id = item.request;
        if let Some((_, prior)) = state::load(&db, child_id)? {
            if prior.parent == Some(run.id) {
                return Ok(Outcome::Waiting {
                    kind: "workflow".into(),
                    id: child_id.to_string(),
                });
            }
            return Ok(Outcome::Uncertain("This step already started.".into()));
        }
        let child = match start_run(&ctx, &scope, &input, child_id, Some(run)) {
            Ok(child) => child,
            Err(reason) => return Ok(Outcome::Failed(reason)),
        };
        return Ok(Outcome::Waiting {
            kind: "workflow".into(),
            id: child.id.to_string(),
        });
    }
    let context = super::artifact_context(&run.org, &scope);
    let read = read_only(root, &context, action, &input);
    let asks: Option<String> = db
        .query_row(
            "SELECT mode FROM permissions WHERE thread_id=?",
            [&run.thread_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(crate::err)?;
    if action == CODE {
        let outcome = start_code(root, &scope, run, item, asks.as_deref() == Some("ask"));
        return Ok(outcome.unwrap_or_else(Outcome::Failed));
    }
    let asks_itself = ["connector", "inbox_reply", "script_run"].contains(&action);
    if !read && !asks_itself && !run.auto && !item.approved && asks.as_deref() != Some("allow") {
        return Ok(Outcome::Approval(json!({"title":action,"details":input})));
    }
    let dispatch = |tool: &str, args: &Value| {
        if tool == "bot_team" {
            let mut team_args = args.clone();
            if let Some(obj) = team_args.as_object_mut() {
                obj.entry("action").or_insert_with(|| json!("create"));
                obj.entry("title").or_insert_with(|| json!("Team Workflow"));
                if scope.project {
                    obj.entry("projectId").or_insert_with(|| json!(scope.space));
                }
            }
            return route(&ctx, &scope, "swarm_board", &team_args)
                .unwrap_or_else(|| Err("Workflow tool is unavailable.".into()))
                .unwrap_or_else(|error| json!({"error":error}));
        }
        route(&ctx, &scope, tool, args)
            .unwrap_or_else(|| Err("Workflow tool is unavailable.".into()))
            .unwrap_or_else(|error| json!({"error":error}))
    };
    let portable = |ticket: &str, permitted: bool| {
        if !permitted {
            let review = crate::tickets::review(root, ticket)?;
            return Ok(Outcome::Approval(
                json!({"title":review["title"],"details":review["rows"]}),
            ));
        }
        if let Err(reason) = crate::tickets::commit(root, ticket) {
            return Ok(Outcome::Failed(reason));
        }
        let report = crate::tickets::read_for(&db, &run.thread_id, ticket)?;
        if report["state"] == "failed" {
            let reason = report["error"].as_str().unwrap_or_default().to_owned();
            return Ok(failed(action, read, &input, reason));
        }
        if report["state"] != "done" {
            return Ok(Outcome::Uncertain("The action is still open.".into()));
        }
        Ok(Outcome::Done(report["result"].clone()))
    };
    let result = if action == "script_run" {
        let script = match super::super::scripts::chosen(&db, &scope, &input) {
            Ok(script) => script,
            Err(reason) => return Ok(Outcome::Failed(reason)),
        };
        if let Some(review) = script_review(run.auto || item.approved, &input, &script) {
            return Ok(review);
        }
        let mut wrote = false;
        let report = super::super::scripts::run_with(&ctx, &scope, &input, |tool, args| {
            if ["workflow_run", "workflow_save", "workflow_control"].contains(&tool) {
                return Err("This tool needs a separate workflow step.".into());
            }
            let reads = read_only(root, &context, tool, args);
            match with_permission(true, args, |args| dispatch(tool, args), portable)? {
                Outcome::Done(value) => {
                    wrote |= !reads && value["error"].is_null();
                    Ok(value)
                }
                Outcome::Failed(reason) => Err(reason),
                Outcome::Uncertain(reason) => {
                    wrote = true;
                    Err(reason)
                }
                _ => Err("The script result needs review.".into()),
            }
        });
        let reason = match &report {
            Ok(raw) => raw["error"].as_str().map(str::to_owned),
            Err(reason) => Some(reason.clone()),
        };
        if let Some(reason) = reason {
            wrote |= reason.contains(crate::artifacts::UNCONFIRMED);
            return Ok(if wrote {
                Outcome::Uncertain(reason)
            } else {
                Outcome::Failed(reason)
            });
        }
        Outcome::Done(report?)
    } else {
        with_permission(
            run.auto || item.approved,
            &input,
            |args| dispatch(action, args),
            portable,
        )?
    };
    let Outcome::Done(raw) = result else {
        return Ok(result);
    };
    if let Some(failure) = raw["error"].as_str() {
        return Ok(failed(action, read, &input, failure.to_owned()));
    }
    if raw.get("approvalRequired").is_some() {
        return Ok(Outcome::Failed(
            "This tool requires an interactive confirmation.".into(),
        ));
    }
    let outcome = await_result(action, raw);
    if let Outcome::Waiting { kind, id } = &outcome {
        if matches!(kind.as_str(), "background" | "generation") {
            crate::jobs::reserve(&db, &run.thread_id, kind, id)?;
        }
    }
    Ok(outcome)
}

impl Tools for Host<'_> {
    fn read_only(&self, run: &Run, action: &str, input: &Value) -> bool {
        scope(self.db, &run.thread_id).is_ok_and(|scope| {
            let context = super::artifact_context(&run.org, &scope);
            read_only(self.root, &context, action, input)
        })
    }
    fn execute(&self, run: &Run, action: &str, items: &[Item]) -> Vec<(Uuid, Outcome)> {
        let (app, root) = (self.app, self.root);
        std::thread::scope(|group| {
            let threads: Vec<_> = items
                .iter()
                .map(|item| {
                    (
                        item.id,
                        group.spawn(move || execute(app, root, run, action, item)),
                    )
                })
                .collect();
            threads
                .into_iter()
                .map(|(id, worker)| {
                    let outcome = worker
                        .join()
                        .unwrap_or_else(|_| Err("The step stopped unexpectedly.".into()))
                        .unwrap_or_else(Outcome::Uncertain);
                    (id, outcome)
                })
                .collect()
        })
    }
    fn observe(&self, run: &Run, kind: &str, id: &str) -> Result<Option<Outcome>> {
        lookup_result(self.db, run, kind, id)
    }
}

fn running_runs(db: &Connection) -> Result<Vec<String>> {
    let mut stmt = db
        .prepare("SELECT id FROM workflow_runs WHERE state='running' ORDER BY updated_at,id")
        .map_err(crate::err)?;
    let ids = stmt
        .query_map([], |row| row.get(0))
        .map_err(crate::err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(crate::err)?;
    Ok(ids)
}

fn run_due(app: &AppHandle, root: &Path) -> Result<Option<bool>> {
    let db = database(root)?;
    let ids = running_runs(&db)?;
    let host = Host { root, db: &db, app };
    let mut moved = false;
    for id in &ids {
        match driver::tick(&db, id.parse().map_err(crate::err)?, *EPOCH, &host) {
            Ok(Some(run)) => {
                moved = true;
                let _ = app.emit("t2e:workflow", run.id);
                crate::jobs::start_wakes(app, root);
                if run.state != state::Status::Running {
                    crate::routines::start(app, root);
                }
            }
            Ok(None) => (),
            Err(error) => eprintln!("workflow tick: {error}"),
        }
    }
    Ok((!ids.is_empty()).then_some(moved))
}

pub fn start(app: &AppHandle, root: &Path) {
    if crate::dev::isolated() {
        return;
    }
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(root.join("workflows.lock"));
    let Ok(file) = file else { return };
    let Ok(lease) = crate::file_lock::FileLock::try_exclusive(file) else {
        return;
    };
    let (app, root) = (app.clone(), root.to_owned());
    std::thread::spawn(move || {
        let mut pause = 200;
        loop {
            match run_due(&app, &root) {
                Ok(None) => break,
                Ok(Some(moved)) => {
                    pause = if moved { 200 } else { (pause * 2).min(3000) };
                    std::thread::sleep(Duration::from_millis(pause));
                }
                Err(error) => {
                    eprintln!("workflow scheduler: {error}");
                    std::thread::sleep(Duration::from_secs(3));
                }
            }
        }
        drop(lease);
        let pending = database(&root).and_then(|db| {
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM workflow_runs WHERE state='running')",
                [],
                |r| r.get::<_, bool>(0),
            )
            .map_err(crate::err)
        });
        if pending == Ok(true) {
            start(&app, &root);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn s3c_workflow_scheduler_picks_running_runs_in_update_order() {
        let root = tempfile::tempdir().unwrap();
        let db = database(root.path()).unwrap();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org) VALUES('scheduler','project','Fixture','team');
             INSERT INTO threads(id,space_id,title) VALUES('wf','scheduler','Fixture');
             INSERT INTO workflow_runs(id,artifact,org,thread_id,body,state,updated_at) VALUES
                ('latest','fixture','team','wf','{}','running',20),
                ('earlier','fixture','team','wf','{}','running',10),
                ('finished','fixture','team','wf','{}','done',5);",
        )
        .unwrap();
        assert_eq!(running_runs(&db).unwrap(), ["earlier", "latest"]);
    }

    #[test]
    fn auto_mode_executes_the_exact_prepared_send_without_a_prompt() {
        for auto in [false, true] {
            let mut attempts = vec![];
            let result=with_permission(auto,&json!({"text":"sample","confirmToken":"foreign"}),|input|{
                attempts.push(input.clone());
                if input["confirmToken"]=="reviewed" {
                    json!({"sent":true})
                } else {
                    json!({"approvalRequired":{"title":"Send","details":"sample","token":"reviewed"}})
                }
            },|_,_|panic!("unexpected ticket")).unwrap();
            assert_eq!(attempts[0], json!({"text":"sample"}));
            if auto {
                assert_eq!(
                    attempts,
                    vec![
                        json!({"text":"sample"}),
                        json!({"text":"sample","confirmToken":"reviewed"})
                    ]
                );
                assert!(matches!(result,Outcome::Done(v) if v["sent"]==true));
            } else {
                assert_eq!(attempts.len(), 1);
                assert!(matches!(result, Outcome::Approval(_)));
            }
        }
    }

    #[test]
    fn auto_mode_stops_for_a_script_that_changed_after_the_workflow_was_saved() {
        let script = json!({"name":"tidy","version":2,"steps":[{"action":"sessions"}]});
        let saved = json!({"name":"tidy","version":2});
        assert!(script_review(true, &saved, &script).is_none());
        assert!(script_review(false, &saved, &script).is_some());
        for old in [json!({"name":"tidy","version":1}), json!({"name":"tidy"})] {
            let Some(Outcome::Approval(card)) = script_review(true, &old, &script) else {
                panic!("a changed script must be reviewed");
            };
            assert_eq!(card["details"]["steps"], script["steps"]);
            assert!(script_review(true, &card["input"], &script).is_none());
        }
    }

    #[test]
    fn a_refused_send_is_a_failure_and_only_a_lost_answer_needs_a_look() {
        let send = |reason: &str| failed("connector", false, &json!({}), reason.into());
        assert!(matches!(
            send("The service rejected the request (HTTP 400)"),
            Outcome::Failed(_)
        ));
        assert!(matches!(
            send("Could not connect to the service"),
            Outcome::Failed(_)
        ));
        let lost = crate::artifacts::unconfirmed("Connector request failed.");
        assert!(matches!(send(&lost), Outcome::Uncertain(_)));
        assert!(matches!(
            failed("connector", true, &json!({}), lost),
            Outcome::Failed(_)
        ));
    }

    #[test]
    fn auto_mode_dispatches_a_prepared_generation_once() {
        for auto in [false, true] {
            let mut count = 0;
            let result = with_permission(
                auto,
                &json!({"prompt":"sample"}),
                |_| json!({"ticket":"prepared"}),
                |id, permitted| {
                    assert_eq!(id, "prepared");
                    if permitted {
                        count += 1;
                        Ok(Outcome::Done(json!({"job":"queued"})))
                    } else {
                        Ok(Outcome::Approval(json!({"title":"Generate"})))
                    }
                },
            )
            .unwrap();
            assert_eq!(count, usize::from(auto));
            assert_eq!(matches!(result, Outcome::Approval(_)), !auto);
        }
    }

    #[test]
    fn f04_08_workflow_treats_bot_consult_as_read_only_and_awaits_swarm_board() {
        let dir = tempfile::tempdir().unwrap();
        let (db, run, _) = super::super::tests::setup_with(
            crate::workspace::model::database(dir.path()).unwrap(),
            false,
        );
        assert!(read_only(
            dir.path(),
            &json!({}),
            "bot_consult",
            &json!({"name":"QA","question":"status"})
        ));
        assert!(!read_only(
            dir.path(),
            &json!({}),
            "bot_team",
            &json!({"title":"Ship feature"})
        ));

        let steps: Vec<crate::artifacts::workflow_definition::Step> =
            serde_json::from_value(json!([
                {"id":"consult","do":"bot_consult","input":{"name":"QA","question":"Safe?"}},
                {"id":"team","do":"bot_team","input":{"title":"Ship feature"}}
            ]))
            .unwrap();
        let inputs = serde_json::from_value(json!({})).unwrap();
        assert!(crate::artifacts::workflow_definition::validate(&steps, &inputs).is_ok());

        let waiting = await_result(
            "bot_team",
            json!({"created":true,"state":"active","board":{"id":"wf-board-1"}}),
        );
        assert!(matches!(
            waiting,
            Outcome::Waiting { ref kind, ref id } if kind == "swarmBoard" && id == "wf-board-1"
        ));

        db.execute(
            "INSERT INTO swarm_boards(id,org,repo_root,title,created_at,staging_branch,state,summary,updated_at)
             VALUES('wf-board-1','example','/tmp/repo','Team WF',1,'team/wf-board-1','active',NULL,1)",
            [],
        )
        .unwrap();
        assert!(lookup_result(&db, &run, "swarmBoard", "wf-board-1")
            .unwrap()
            .is_none());

        db.execute(
            "UPDATE swarm_boards SET state='done', summary='All merged' WHERE id='wf-board-1'",
            [],
        )
        .unwrap();
        let resolved = lookup_result(&db, &run, "swarmBoard", "wf-board-1")
            .unwrap()
            .unwrap();
        match resolved {
            Outcome::Done(v) => {
                assert_eq!(v["boardId"], "wf-board-1");
                assert_eq!(v["stagingBranch"], "team/wf-board-1");
                assert_eq!(v["summary"], "All merged");
            }
            other => panic!("unexpected outcome: {other:?}"),
        }
    }
}
