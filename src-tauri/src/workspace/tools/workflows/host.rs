use super::{
    super::{call, scope, Context, Effect},
    driver::{self, Tools},
    start_run,
    state::{self, Item, Outcome, Result, Run},
};
use crate::{
    jobs::{codemode_batch, WaitFor},
    profile::ProfileRoot,
    workspace::{self, model::database},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{path::Path, sync::LazyLock, time::Duration};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

static EPOCH: LazyLock<Uuid> = LazyLock::new(Uuid::new_v4);

pub(super) fn read_only(action: &str, input: &Value) -> bool {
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

fn lookup_result(db: &Connection, run: &Run, kind: &str, id: &str) -> Result<Option<Outcome>> {
    let (status, value) = match kind {
        "conversation" => {
            let Some(result) = crate::jobs::conversation_result(db, id)? else {
                return Ok(None);
            };
            let okay = !result.starts_with("Conversation failed")
                && !result.starts_with("Conversation uncertain")
                && !result.starts_with("Conversation cancelled");
            return Ok(Some(if okay {
                Outcome::Done(json!({"sessionId":id,"result":result}))
            } else {
                Outcome::Failed(result)
            }));
        }
        "background" => {
            let status = crate::organizations::background::job_state(db, &run.org, id)?;
            let text: Option<String> = db
                .query_row(
                    "SELECT output FROM background_commands WHERE id=? AND thread=?",
                    params![id, run.thread],
                    |r| r.get(0),
                )
                .optional()
                .map_err(crate::err)?;
            (status, json!({"jobId":id,"output":text}))
        }
        "generation" => {
            let status = crate::storage::creative::job_state(db, &run.org, Some(&run.thread), id)?;
            let mut query=db.prepare("SELECT digest,name FROM creative_outputs WHERE job=? AND thread=? ORDER BY rowid").map_err(crate::err)?;
            let outputs = query
                .query_map(params![id, run.thread], |r| {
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
                return Ok(Some(Outcome::Uncertain));
            };
            if child.parent != Some(run.id) {
                return Ok(Some(Outcome::Uncertain));
            }
            (Some(child.status.name().to_owned()), child.view())
        }
        _ => return Ok(Some(Outcome::Uncertain)),
    };
    Ok(match status.as_deref() {
        Some("done" | "succeeded" | "completed" | "success") => Some(Outcome::Done(value)),
        Some("failed" | "cancelled" | "stopped") => Some(Outcome::Failed(format!(
            "{kind}: {}",
            status.unwrap_or_default()
        ))),
        Some("uncertain") | None => Some(Outcome::Uncertain),
        _ => None,
    })
}

struct Host<'a> {
    root: &'a Path,
    db: &'a Connection,
    app: &'a AppHandle,
}

pub(super) fn notify(app: &AppHandle, root: &Path, effect: Effect) {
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
                if let Err(reason) = workspace::run_locally(&app, &root, &turn, options, true) {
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

fn execute(app: &AppHandle, root: &Path, run: &Run, action: &str, item: &Item) -> Result<Outcome> {
    let db = database(root)?;
    let scope = scope(&db, &run.thread)?;
    if super::artifact(root, &scope, &run.org, run.artifact).is_err() {
        return Ok(Outcome::Failed(
            "Workflow scope is no longer available.".into(),
        ));
    }
    let note = |effect: Effect<'_>| notify(app, root, effect);
    let ctx = Context {
        db: &db,
        root,
        thread: &run.thread,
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
            return Ok(Outcome::Uncertain);
        }
        let child = start_run(&ctx, &scope, &input, child_id, Some(run))?;
        return Ok(Outcome::Waiting {
            kind: "workflow".into(),
            id: child.id.to_string(),
        });
    }
    let read = read_only(action, &input);
    let asks: Option<String> = db
        .query_row(
            "SELECT mode FROM permissions WHERE thread=?",
            [&run.thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(crate::err)?;
    if !read && !run.auto && !item.approved && asks.as_deref() != Some("allow") {
        return Ok(Outcome::Approval(json!({"title":action,"details":input})));
    }
    let mut raw = call(&ctx, action, &input);
    if let Some(token) = raw["approvalRequired"]["token"].as_str() {
        if !run.auto && !item.approved {
            return Ok(Outcome::Approval(
                json!({"title":raw["approvalRequired"]["title"],"details":raw["approvalRequired"]["details"]}),
            ));
        }
        input["confirmToken"] = json!(token);
        raw = call(&ctx, action, &input);
    }
    if let Some(ticket) = raw["ticket"].as_str() {
        let review = crate::tickets::review(root, ticket)?;
        if !run.auto && !item.approved {
            return Ok(Outcome::Approval(
                json!({"title":review["title"],"details":review["rows"]}),
            ));
        }
        let processes = app.state::<crate::organizations::process::Processes>();
        crate::tickets::commit(root, &processes, ticket)?;
        let result = crate::tickets::read_for(&db, &run.thread, ticket)?;
        if result["state"] != "done" {
            return Ok(Outcome::Uncertain);
        }
        raw = result["result"].clone();
        if action == "generate" && raw["job"].is_null() {
            raw["job"] = raw["jobId"].clone();
        }
    }
    if let Some(failure) = raw["error"].as_str() {
        let safety =
            codemode_batch::step_safety(action, &input, codemode_batch::ToolSafetyClass::ReadOnly);
        if !read
            && (matches!(
                safety,
                codemode_batch::ToolSafetyClass::ExternalSend
                    | codemode_batch::ToolSafetyClass::ApprovalRequired
            ) || ["generate", "script_run", "connector", "inbox_reply"].contains(&action))
        {
            return Ok(Outcome::Uncertain);
        }
        return Ok(Outcome::Failed(failure.to_owned()));
    }
    if raw.get("approvalRequired").is_some() {
        return Ok(Outcome::Failed(
            "This tool requires an interactive confirmation.".into(),
        ));
    }
    Ok(await_result(action, raw))
}

impl Tools for Host<'_> {
    fn read_only(&self, action: &str, input: &Value) -> bool {
        read_only(action, input) || action == "workflow_run"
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
                        .ok()
                        .and_then(std::result::Result::ok)
                        .unwrap_or(Outcome::Uncertain);
                    (id, outcome)
                })
                .collect()
        })
    }
    fn observe(&self, run: &Run, kind: &str, id: &str) -> Result<Option<Outcome>> {
        lookup_result(self.db, run, kind, id)
    }
}

fn run_due(app: &AppHandle, root: &Path) -> Result<bool> {
    let db = database(root)?;
    let mut stmt = db
        .prepare("SELECT id FROM workflow_runs WHERE state='running' ORDER BY updated,id")
        .map_err(crate::err)?;
    let ids = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(crate::err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(crate::err)?;
    let host = Host { root, db: &db, app };
    for id in &ids {
        match driver::tick(&db, id.parse().map_err(crate::err)?, *EPOCH, &host) {
            Ok(Some(run)) => {
                let _ = app.emit("t2e:workflow", run.id);
                crate::jobs::start_wakes(app, root);
            }
            Ok(None) => (),
            Err(error) => eprintln!("workflow tick: {error}"),
        }
    }
    Ok(!ids.is_empty())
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
    let Ok(lease) = file else { return };
    if lease.try_lock().is_err() {
        return;
    }
    let (app, root) = (app.clone(), root.to_owned());
    std::thread::spawn(move || {
        let _lease = lease;
        while run_due(&app, &root).unwrap_or(false) {
            std::thread::sleep(Duration::from_millis(500));
        }
    });
}

#[tauri::command(async)]
pub fn workflow_card(
    app: AppHandle,
    root: tauri::State<'_, ProfileRoot>,
    thread: String,
    request: Value,
) -> Result<Value> {
    super::user_call(&root.0, &thread, &request, &|effect| {
        notify(&app, &root.0, effect)
    })
}
