pub mod driver;
mod host;
pub mod state;
#[cfg(test)]
mod tests;

use super::{error, organization, Context, Effect, Scope};
use crate::{artifacts, workspace::model::database};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde_json::{json, Map, Value};
use state::{Run, Status};
use std::path::Path;
use uuid::Uuid;

type Result<T> = state::Result<T>;

fn uuid(value: &Value, name: &str) -> Result<Uuid> {
    value[name]
        .as_str()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| format!("Choose a valid {name} ID"))
}

fn artifact_context(org: &str, scope: &Scope) -> Value {
    json!({"organization":org,"project":scope.project.then_some(&scope.space)})
}

fn artifact(root: &Path, scope: &Scope, org: &str, id: Uuid) -> Result<Value> {
    let found = artifacts::handle(
        root,
        json!({"op":"get","context":artifact_context(org,scope),"id":id}),
    )?;
    if found["bundle"]["manifest"]["kind"] != "workflow"
        || found["bundle"]["manifest"]["steps"]
            .as_array()
            .is_none_or(|rows| rows.iter().any(Value::is_string))
    {
        return Err("Choose a saved workflow with tool steps.".into());
    }
    Ok(found)
}

fn risk_steps(item: &Value) -> Vec<Value> {
    item["bundle"]["manifest"]["steps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| {
            s["do"]
                .as_str()
                .is_some_and(|name| !host::read_only(name, &s["input"]))
        })
        .map(|s| json!({"id":s["id"],"tool":s["do"]}))
        .collect()
}

fn children(db: &rusqlite::Connection, run: &Run) -> Result<Vec<(String, Run)>> {
    let mut children = Vec::new();
    let items = run
        .steps
        .get(run.cursor)
        .and_then(|step| run.items.get(&step.id));
    for row in items.into_iter().flatten() {
        let state::Outcome::Waiting { kind, id } = &row.outcome else {
            continue;
        };
        if kind == "workflow" {
            if let Some(child) = state::load(db, id.parse().map_err(error)?)? {
                if child.1.parent == Some(run.id) {
                    children.push(child);
                }
            }
        }
    }
    Ok(children)
}

fn attention(db: &rusqlite::Connection, run: &Run) -> Result<Option<(String, Run)>> {
    if run.status != Status::Running {
        return Ok(None);
    }
    for (before, child) in children(db, run)? {
        if matches!(
            child.status,
            Status::Check | Status::Approval | Status::Failed
        ) {
            return Ok(Some((before, child)));
        }
        if let Some(nested) = attention(db, &child)? {
            return Ok(Some(nested));
        }
    }
    Ok(None)
}

fn stop_children(db: &rusqlite::Connection, run: &Run) -> Result<()> {
    for (before, mut child) in children(db, run)? {
        stop_children(db, &child)?;
        if matches!(
            child.status,
            Status::Running | Status::Check | Status::Approval | Status::Failed
        ) {
            child.status = Status::Stopped;
            state::save(db, &before, &child)?;
        }
    }
    Ok(())
}

fn view(ctx: &Context, scope: &Scope, run: &Run) -> Value {
    let mut out = run.view();
    if let Ok(Some((_, child))) = attention(ctx.db, run) {
        let focus = child.view();
        for key in [
            "state",
            "step",
            "count",
            "itemsTotal",
            "items",
            "approvals",
            "steps",
        ] {
            out[key] = focus[key].clone();
        }
    }
    if let Ok(item) = artifact(ctx.root, scope, &run.org, run.artifact) {
        out["auto"] = item["auto"].clone();
        out["canToggle"] = json!(item["owner"] == run.org && item["origin"].is_null());
        out["risks"] = json!(risk_steps(&item));
    }
    out
}

pub(super) fn list(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let org = organization(ctx.root, scope, args)?;
    let items = artifacts::handle(
        ctx.root,
        json!({"op":"list","context":artifact_context(&org,scope)}),
    )?;
    let mut list = vec![];
    for item in items.as_array().into_iter().flatten() {
        let manifest = &item["bundle"]["manifest"];
        if manifest["kind"] != "workflow" || manifest["steps"][0].get("id").is_none() {
            continue;
        }
        let id = uuid(item, "id")?;
        let recent:Option<String>=ctx.db.query_row(
            "SELECT body FROM workflow_runs WHERE artifact=? AND org=? AND thread=? ORDER BY rowid DESC LIMIT 1",
            params![id.to_string(),org,ctx.thread], |r| r.get(0),
        ).optional().map_err(error)?;
        let recent = recent
            .map(|s| serde_json::from_str::<Run>(&s).map_err(error))
            .transpose()?;
        list.push(json!({"id":id,"title":manifest["name"],"revision":item["revision"],"auto":item["auto"],"risks":risk_steps(item),"canToggle":item["owner"]==org && item["origin"].is_null(),"run":recent.as_ref().map(|r|view(ctx,scope,r))}));
    }
    Ok(json!({"workflows":list}))
}

pub(super) fn draft(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only.".into());
    }
    let title = args["title"].as_str().ok_or("A workflow needs a title.")?;
    let mut request = json!({"manifest":{"schemaVersion":1,"kind":"workflow","packageId":Uuid::new_v4(),"name":title,"version":"1.0.0","steps":args["steps"],"inputs":args.get("inputs").cloned().unwrap_or(json!({}))}});
    if args.get("id").is_some() {
        request["artifactId"] = json!(uuid(args, "id")?);
    }
    if let Some(org) = args.get("org") {
        request["org"] = org.clone();
    }
    super::addon_drafts::call(ctx, scope, &request)
}

fn workflow_inputs(manifest: &Value, args: &Value, test: bool) -> Result<Map<String, Value>> {
    let inputs = args["inputs"].as_object().cloned().unwrap_or_default();
    let mut values = Map::new();
    for (key, definition) in manifest["inputs"].as_object().into_iter().flatten() {
        let value = inputs
            .get(key)
            .cloned()
            .or_else(|| definition.get("default").cloned());
        let Some(value) = value else {
            if test {
                continue;
            }
            return Err(format!("Missing workflow input {key}."));
        };
        if definition["type"] == "list" && !value.is_array() {
            return Err(format!("Input {key} must be a list."));
        }
        values.insert(key.clone(), value);
    }
    Ok(values)
}

pub(super) fn routine_reference(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let org = organization(ctx.root, scope, args)?;
    let id = uuid(args, "workflowId")?;
    let item = artifact(ctx.root, scope, &org, id)?;
    workflow_inputs(&item["bundle"]["manifest"], &Value::Null, false)?;
    Ok(json!({"id":id,"organization":org,"project":scope.space}))
}

pub(crate) fn begin_scheduled(
    root: &Path,
    db: &rusqlite::Connection,
    turn: &crate::workspace::model::Turn,
    options: &crate::workspace::Options,
    artifact: Uuid,
) -> Result<()> {
    let scope = super::scope(db, &turn.id)?;
    let ctx = Context {
        db,
        root,
        thread: &turn.id,
        options,
        notify: &|_| {},
        read_only: false,
    };
    start_run(
        &ctx,
        &scope,
        &json!({"id":artifact}),
        turn.request.parse().map_err(error)?,
        None,
    )?;
    Ok(())
}

fn start_run(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    id: Uuid,
    parent: Option<&Run>,
) -> Result<Run> {
    if ctx.read_only {
        return Err("This conversation is read-only.".into());
    }
    let org = organization(ctx.root, scope, args)?;
    let workflow = uuid(args, "id")?;
    let item = artifact(ctx.root, scope, &org, workflow)?;
    let manifest = &item["bundle"]["manifest"];
    let auto = parent.map_or(item["auto"] == true, |r| r.auto);
    let test = parent.is_some_and(|r| r.test) || args["test"] == true;
    let mut ancestor = parent.map(|r| r.id);
    while let Some(id) = ancestor {
        let (_, run) = state::load(ctx.db, id)?.ok_or("Missing parent workflow")?;
        if run.artifact == workflow {
            return Err("A workflow cannot call itself.".into());
        }
        ancestor = run.parent;
    }
    let values = workflow_inputs(manifest, args, test)?;
    let run = Run {
        id,
        artifact: workflow,
        revision: item["revision"]
            .as_u64()
            .ok_or("Missing workflow revision")?,
        title: manifest["name"]
            .as_str()
            .ok_or("Missing workflow title")?
            .into(),
        org,
        thread: ctx.thread.into(),
        auto,
        test,
        options: ctx.options.clone(),
        parent: parent.map(|r| r.id),
        inputs: values,
        steps: serde_json::from_value(manifest["steps"].clone()).map_err(error)?,
        cursor: 0,
        status: Status::Running,
        items: Default::default(),
        checks: Default::default(),
    };
    let tx = rusqlite::Transaction::new_unchecked(ctx.db, TransactionBehavior::Immediate)
        .map_err(error)?;
    state::insert(&tx, &run)?;
    if parent.is_none() {
        let body = format!(
            "\x60\x60\x60t2e-workflow\n{}\n\x60\x60\x60",
            json!({"id":id})
        );
        tx.execute(
            "INSERT INTO messages(thread,role,body) VALUES(?,'assistant',?)",
            params![ctx.thread, body],
        )
        .map_err(error)?;
    }
    tx.commit().map_err(error)?;
    (ctx.notify)(Effect::Workflows);
    Ok(run)
}

pub(super) fn begin(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let run = start_run(ctx, scope, args, Uuid::new_v4(), None)?;
    Ok(
        json!({"run":view(ctx,scope,&run),"instruction":"The workflow card has been added to the conversation. Do not repeat it. End this turn."}),
    )
}

fn authorized_auto(ctx: &Context, run: &Run, enabled: bool) -> Result<bool> {
    let text:Option<(String,bool)>=ctx.db.query_row(
        "SELECT body,internal FROM messages WHERE thread=? AND role='user' ORDER BY id DESC LIMIT 1",[ctx.thread],
        |r|Ok((r.get(0)?,r.get(1)?))
    ).optional().map_err(error)?;
    let Some((text, false)) = text else {
        return Ok(false);
    };
    let phrase = if enabled {
        "오토모드로 해줘"
    } else {
        "오토모드를 꺼줘"
    };
    if text.trim() != phrase && text.trim() != format!("{} {phrase}", run.title) {
        return Ok(false);
    }
    let latest:Option<String>=ctx.db.query_row(
        "SELECT id FROM workflow_runs WHERE thread=? AND json_extract(body,'$.parent') IS NULL ORDER BY rowid DESC LIMIT 1",
        [ctx.thread],|r|r.get(0)
    ).optional().map_err(error)?;
    Ok(latest.as_deref() == Some(&run.id.to_string()))
}

pub(super) fn control(ctx: &Context, scope: &Scope, args: &Value, trusted: bool) -> Result<Value> {
    let id = uuid(args, "runId")?;
    let (before, run) = state::load(ctx.db, id)?.ok_or("Workflow run unavailable")?;
    if run.thread != ctx.thread
        || organization(ctx.root, scope, &json!({"org":run.org})).is_err()
        || artifact(ctx.root, scope, &run.org, run.artifact).is_err()
    {
        return Err("Workflow run unavailable".into());
    }
    let action = args["action"].as_str().unwrap_or("status");
    if action == "status" {
        return Ok(view(ctx, scope, &run));
    }
    if ctx.read_only {
        return Err("This conversation is read-only.".into());
    }
    if action == "auto" {
        let enabled = args["enabled"]
            .as_bool()
            .ok_or("Choose whether to enable auto mode.")?;
        if !trusted && !authorized_auto(ctx, &run, enabled)? {
            return Err("Only the user can change auto mode.".into());
        }
        artifacts::handle(
            ctx.root,
            json!({"op":"workflowAuto","id":run.artifact,"context":artifact_context(&run.org,scope),"enabled":enabled}),
        )?;
        return Ok(view(ctx, scope, &run));
    }
    let root = run.clone();
    let target = if matches!(action, "retry" | "answer" | "approve") {
        attention(ctx.db, &run)?
    } else {
        None
    };
    let (before, mut run) = target.unwrap_or((before, run));
    match action {
        "stop"
            if matches!(
                run.status,
                Status::Running | Status::Check | Status::Approval | Status::Failed
            ) =>
        {
            run.status = Status::Stopped
        }
        "retry" => run.retry()?,
        "answer" if trusted => run.answer(
            args["step"].as_str().ok_or("Missing check step")?,
            &serde_json::from_value(args["choices"].clone()).map_err(error)?,
        )?,
        "approve" if trusted && run.status == Status::Approval => {
            let id = uuid(args, "itemId")?;
            let item = run
                .current_items()
                .into_iter()
                .flatten()
                .find(|i| i.id == id)
                .ok_or("Unknown item")?;
            if !matches!(item.outcome, state::Outcome::Approval(_)) {
                return Err("Approval is no longer pending".into());
            }
            item.approved = true;
            item.outcome = state::Outcome::Pending;
            run.status = Status::Running;
        }
        _ => return Err("This workflow action is not available.".into()),
    }
    if !state::save(ctx.db, &before, &run)? {
        return Err("Workflow changed. Read its latest status.".into());
    }
    if action == "stop" {
        stop_children(ctx.db, &run)?;
    }
    (ctx.notify)(Effect::Workflows);
    Ok(view(
        ctx,
        scope,
        if root.id == run.id { &run } else { &root },
    ))
}

pub fn user_call(
    root: &Path,
    thread: &str,
    args: &Value,
    notify: &dyn Fn(Effect),
) -> Result<Value> {
    let db = database(root)?;
    let scope = super::scope(&db, thread)?;
    let options = serde_json::from_value(
        json!({"runner":crate::onboarding::RunnerId::Codex,"model":"","effort":null}),
    )
    .map_err(error)?;
    let ctx = Context {
        db: &db,
        root,
        thread,
        options: &options,
        notify,
        read_only: false,
    };
    match args["action"].as_str() {
        Some("list") => list(&ctx, &scope, args),
        Some("run") => begin(&ctx, &scope, args),
        Some("auto") if args.get("runId").is_none() => {
            let org = organization(root, &scope, args)?;
            let id = uuid(args, "id")?;
            let enabled = args["enabled"]
                .as_bool()
                .ok_or("Choose whether to enable auto mode.")?;
            artifacts::handle(
                root,
                json!({"op":"workflowAuto","id":id,"context":artifact_context(&org,&scope),"enabled":enabled}),
            )?;
            Ok(json!({"id":id,"auto":enabled}))
        }
        _ => control(&ctx, &scope, args, true),
    }
}

pub(crate) use host::notify;
pub use host::start;

#[tauri::command(async)]
pub fn workflow_card(
    app: tauri::AppHandle,
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    thread: String,
    request: Value,
) -> Result<Value> {
    user_call(&root.0, &thread, &request, &|effect| {
        notify(&app, &root.0, effect)
    })
}
