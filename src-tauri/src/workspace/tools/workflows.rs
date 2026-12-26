mod code;
pub mod driver;
mod host;
mod runtime;
pub mod state;
#[cfg(test)]
mod tests;

use super::{error, organization, Context, Effect, Scope};
use crate::{
    artifacts::{
        self,
        workflow_definition::{all_steps, Action, Step},
    },
    workspace::model::database,
};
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

fn risk_steps(root: &Path, context: &Value, item: &Value) -> Vec<Value> {
    let code = crate::language::Language::read(root).text("Code", "코드");
    let steps: Vec<Step> =
        serde_json::from_value(item["bundle"]["manifest"]["steps"].clone()).unwrap_or_default();
    all_steps(&steps)
        .into_iter()
        .filter_map(|step| match &step.action {
            Action::Do(work) => {
                let input = Value::Object(work.input.clone());
                (!host::read_only(root, context, &work.tool, &input))
                    .then(|| json!({"id":step.id,"tool":work.tool}))
            }
            Action::Code(_) => Some(json!({"id":step.id,"tool":code})),
            _ => None,
        })
        .collect()
}

fn children(db: &rusqlite::Connection, run: &Run) -> Result<Vec<(String, Run)>> {
    let mut children = Vec::new();
    let (mut run, owner) = (run.clone(), run.id);
    for row in run.current_items().into_iter().flatten() {
        let state::Outcome::Waiting { kind, id } = &row.outcome else {
            continue;
        };
        if kind == "workflow" {
            if let Some(child) = state::load(db, id.parse().map_err(error)?)? {
                if child.1.parent == Some(owner) {
                    children.push(child);
                }
            }
        }
    }
    Ok(children)
}

fn attention(db: &rusqlite::Connection, run: &Run) -> Result<Option<(String, Run)>> {
    if run.state != Status::Running {
        return Ok(None);
    }
    for (before, child) in children(db, run)? {
        if child.state.needs_user() {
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
        if child.state.open() {
            child.state = Status::Stopped;
            code::stop(child.id);
            state::save(db, &before, &child)?;
        }
    }
    Ok(())
}

fn switch_auto(db: &rusqlite::Connection, id: Uuid, enabled: bool) -> Result<()> {
    while let Some((before, mut run)) = state::load(db, id)? {
        if matches!(run.state, Status::Done | Status::Stopped) {
            break;
        }
        run.set_auto(enabled);
        let stored = state::save(db, &before, &run)?;
        if stored || state::load(db, id)?.is_some_and(|(now, _)| now == before) {
            for (_, child) in children(db, &run)? {
                switch_auto(db, child.id, enabled)?;
            }
            break;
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
            "rounds",
            "question",
        ] {
            out[key] = focus[key].clone();
        }
    }
    if let Ok(item) = artifact(ctx.root, scope, &run.org, run.artifact) {
        out["auto"] = item["auto"].clone();
        out["canToggle"] = json!(item["owner"] == run.org && item["origin"].is_null());
        out["risks"] = json!(risk_steps(
            ctx.root,
            &artifact_context(&run.org, scope),
            &item
        ));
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
            "SELECT body FROM workflow_runs WHERE artifact=? AND org=? AND thread_id=? ORDER BY rowid DESC LIMIT 1",
            params![id.to_string(),org,ctx.thread], |r| r.get(0),
        ).optional().map_err(error)?;
        let recent = recent
            .map(|s| serde_json::from_str::<Run>(&s).map_err(error))
            .transpose()?;
        list.push(json!({"id":id,"title":manifest["name"],"revision":item["revision"],"auto":item["auto"],"risks":risk_steps(ctx.root,&artifact_context(&org,scope),item),"canToggle":item["owner"]==org && item["origin"].is_null(),"run":recent.as_ref().map(|r|view(ctx,scope,r))}));
    }
    Ok(json!({"workflows":list}))
}

fn pin(ctx: &Context, scope: &Scope, steps: &mut Value) -> Result<()> {
    for step in steps.as_array_mut().into_iter().flatten() {
        if step["do"] == "script_run" && step["input"].is_object() {
            let script = super::scripts::chosen(ctx.db, scope, &step["input"])?;
            step["input"]["version"] = script["version"].clone();
        }
        if let Some(file) = step["code"]["file"].as_str() {
            let folder = host::code_folder(ctx.root, scope, ctx.thread)?;
            let (_, hash, _) = code::file_hash(&folder, file)?;
            step["code"]["hash"] = json!(hash);
        }
        for inner in ["then", "else", "steps"] {
            if step.get(inner).is_some() {
                pin(ctx, scope, &mut step[inner])?;
            }
        }
    }
    Ok(())
}

pub(super) fn draft(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only.".into());
    }
    let title = args["title"].as_str().ok_or("A workflow needs a title.")?;
    let mut steps = args["steps"].clone();
    pin(ctx, scope, &mut steps)?;
    let mut request = json!({"manifest":{"schemaVersion":1,"kind":"workflow","packageId":Uuid::new_v4(),"name":title,"version":"1.0.0","steps":steps,"inputs":args.get("inputs").cloned().unwrap_or(json!({}))}});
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
    Ok(json!({"id":id,"org":org,"projectId":scope.space}))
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
        thread_id: ctx.thread.into(),
        auto,
        test,
        options: ctx.options.clone(),
        parent: parent.map(|r| r.id),
        inputs: values,
        steps: serde_json::from_value(manifest["steps"].clone()).map_err(error)?,
        cursor: 0,
        state: Status::Running,
        items: Default::default(),
        checks: Default::default(),
        loops: Default::default(),
    };
    let tx = rusqlite::Transaction::new_unchecked(ctx.db, TransactionBehavior::Immediate)
        .map_err(error)?;
    state::insert(&tx, &run)?;
    if parent.is_none() {
        let body = format!(
            "\x60\x60\x60t2e-workflow\n{}\n\x60\x60\x60",
            json!({"id":id})
        );
        crate::workspace::messages::append_assistant(&tx, ctx.thread, &body).map_err(error)?;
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

fn compact(text: &str) -> String {
    text.to_lowercase().replace(char::is_whitespace, "")
}

fn auto_words(text: &str, enabled: bool) -> bool {
    let words = compact(text);
    let has = |list: &[&str]| list.iter().any(|word| words.contains(word));
    let named = has(&["오토모드", "자동모드", "automode"]);
    let refuses = has(&["끄", "꺼", "해제", "말고", "하지마", "off", "don't", "?"]);
    let asks = has(&["켜", "해줘", "로해", "바꿔", "돌려", "turnon", "enable"]);
    named && (!enabled || (asks && !refuses))
}

fn asked_for_auto(ctx: &Context, scope: &Scope, args: &Value) -> Result<bool> {
    let Some(text) = crate::today::proposals::last_words(ctx.db, ctx.thread)? else {
        return Ok(false);
    };
    if !auto_words(&text, args["enabled"] == true) {
        return Ok(false);
    }
    let latest: Option<String> = ctx
        .db
        .query_row(
            "SELECT id FROM workflow_runs WHERE thread_id=? AND json_extract(body,'$.parent') IS NULL ORDER BY rowid DESC LIMIT 1",
            [ctx.thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    let title = if args["runId"].is_null() {
        let org = organization(ctx.root, scope, args)?;
        let item = artifact(ctx.root, scope, &org, uuid(args, "id")?)?;
        item["bundle"]["manifest"]["name"]
            .as_str()
            .unwrap_or_default()
            .to_owned()
    } else {
        if latest.as_deref() == args["runId"].as_str() {
            return Ok(true);
        }
        state::load(ctx.db, uuid(args, "runId")?)?
            .map(|(_, run)| run.title)
            .unwrap_or_default()
    };
    let title = compact(&title);
    Ok(!title.is_empty() && compact(&text).contains(&title))
}

fn set_auto(ctx: &Context, scope: &Scope, org: &str, id: Uuid, args: &Value) -> Result<bool> {
    let enabled = args["enabled"]
        .as_bool()
        .ok_or("Choose whether to enable auto mode.")?;
    artifacts::handle(
        ctx.root,
        json!({"op":"workflowAuto","id":id,"context":artifact_context(org,scope),"enabled":enabled}),
    )?;
    Ok(enabled)
}

pub(super) fn control(ctx: &Context, scope: &Scope, args: &Value, trusted: bool) -> Result<Value> {
    if args["action"] == "auto" {
        if ctx.read_only {
            return Err("This conversation is read-only.".into());
        }
        if !trusted && !asked_for_auto(ctx, scope, args)? {
            return Err("Auto mode was not changed. Only the user can turn it on: ask them to use the switch on the workflow card, or to name the workflow and ask for auto mode themselves.".into());
        }
        if args["runId"].is_null() {
            let org = organization(ctx.root, scope, args)?;
            let id = uuid(args, "id")?;
            let enabled = set_auto(ctx, scope, &org, id, args)?;
            return Ok(json!({"id":id,"auto":enabled}));
        }
    }
    if args["action"] == "flow" && args["runId"].is_null() {
        let org = organization(ctx.root, scope, args)?;
        let id = uuid(args, "id")?;
        let item = artifact(ctx.root, scope, &org, id)?;
        let manifest = &item["bundle"]["manifest"];
        let mut flow = json!({"id":id,"org":org,"title":manifest["name"]});
        if trusted {
            flow["steps"] = manifest["steps"].clone();
        } else {
            flow["show"] = json!(format!(
                "\x60\x60\x60t2e-workflow\n{}\n\x60\x60\x60",
                json!({"flow":id,"org":org})
            ));
        }
        return Ok(flow);
    }
    let id = uuid(args, "runId")?;
    let (before, run) = state::load(ctx.db, id)?.ok_or("Workflow run unavailable")?;
    if run.thread_id != ctx.thread
        || organization(ctx.root, scope, &json!({"org":run.org})).is_err()
        || artifact(ctx.root, scope, &run.org, run.artifact).is_err()
    {
        return Err("Workflow run unavailable".into());
    }
    let action = args["action"].as_str().unwrap_or("status");
    if action == "status" {
        return Ok(view(ctx, scope, &run));
    }
    if action == "flow" {
        return Ok(match args["step"].as_str() {
            Some(step) => json!({"rows":run.detail(step)}),
            None => json!({"id":run.artifact,"title":run.title,"steps":run.steps}),
        });
    }
    if ctx.read_only {
        return Err("This conversation is read-only.".into());
    }
    if action == "auto" {
        let enabled = set_auto(ctx, scope, &run.org, run.artifact, args)?;
        switch_auto(ctx.db, run.id, enabled)?;
        (ctx.notify)(Effect::Workflows);
        let (_, run) = state::load(ctx.db, id)?.ok_or("Workflow run unavailable")?;
        return Ok(view(ctx, scope, &run));
    }
    let root = run.clone();
    let target = if matches!(action, "retry" | "answer" | "approve" | "resolve" | "reply") {
        attention(ctx.db, &run)?
    } else {
        None
    };
    let (before, mut run) = target.unwrap_or((before, run));
    match action {
        "stop" if run.state.open() => {
            run.state = Status::Stopped;
            code::stop(run.id);
        }
        "reply" => {
            if !trusted && crate::today::proposals::last_words(ctx.db, ctx.thread)?.is_none() {
                return Err("Only the user can answer this question.".into());
            }
            let key = run.view()["question"]["key"].clone();
            let key = args["key"].as_str().or(key.as_str()).unwrap_or_default();
            run.reply(key, &args["value"])?;
        }
        "retry" => run.retry()?,
        "answer" if trusted => run.answer(
            args["step"].as_str().ok_or("Missing check step")?,
            &serde_json::from_value(args["choices"].clone()).map_err(error)?,
        )?,
        "resolve" if trusted => run.resolve(uuid(args, "itemId")?, args["again"] == true)?,
        "approve" if trusted => run
            .approve(&serde_json::from_value::<Vec<Uuid>>(args["items"].clone()).map_err(error)?)?,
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
        _ => control(&ctx, &scope, args, true),
    }
}

pub use code::shutdown;
pub(crate) use host::notify;
pub use host::start;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct WorkflowRound {
    id: String,
    round: u32,
    max: Option<u32>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct WorkflowApproval {
    id: Uuid,
    review: Value,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowRunView {
    results: Value,
    id: Uuid,
    workflow: Uuid,
    title: String,
    #[serde(rename = "sessionId")]
    thread_id: String,
    test: bool,
    auto: bool,
    state: state::Status,
    step: Option<String>,
    completed: usize,
    total: usize,
    count: usize,
    items_total: usize,
    rounds: Vec<WorkflowRound>,
    question: Value,
    items: Vec<Value>,
    approvals: Vec<WorkflowApproval>,
    steps: Vec<Value>,
    marks: std::collections::BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    can_toggle: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    risks: Option<Vec<Value>>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkflowListItem {
    id: Uuid,
    title: String,
    revision: u64,
    auto: bool,
    can_toggle: bool,
    risks: Vec<Value>,
    run: Option<WorkflowRunView>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowList {
    workflows: Vec<WorkflowListItem>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowStarted {
    run: WorkflowRunView,
    instruction: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowAuto {
    id: Uuid,
    auto: bool,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowDefinition {
    id: Uuid,
    title: String,
    steps: crate::artifacts::workflow_definition::Steps,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    org: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowStepRows {
    rows: Vec<WorkflowStepDetail>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct WorkflowStepDetail {
    input: Value,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::present_wire_value"
    )]
    #[cfg_attr(test, ts(optional = nullable))]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    error: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::present_wire_value"
    )]
    #[cfg_attr(test, ts(optional = nullable))]
    plan: Option<Value>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum WorkflowReply {
    List(WorkflowList),
    Started(WorkflowStarted),
    Run(WorkflowRunView),
    Definition(WorkflowDefinition),
    Step(WorkflowStepRows),
    Auto(WorkflowAuto),
}

#[tauri::command(async)]
pub fn workflow_card(
    app: tauri::AppHandle,
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    thread: String,
    request: Value,
) -> Result<WorkflowReply> {
    let value = user_call(&root.0, &thread, &request, &|effect| {
        notify(&app, &root.0, effect)
    })?;
    serde_json::from_value(value).map_err(error)
}
