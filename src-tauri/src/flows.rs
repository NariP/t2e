use crate::workspace::{
    self,
    model::{database, delegation, Turn},
    Options,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;
type Result<T> = std::result::Result<T, String>;
use crate::err;
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "BotFlowStepKind"))]
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Work,
    User,
    Decision,
    Design,
    Review,
}
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "BotFlowStepSeed"))]
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Seed {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    after: Option<Vec<String>>,
    kind: Kind,
    title: String,
    #[serde(rename = "projectId", alias = "project")]
    project_id: Option<String>,
    branch: Option<String>,
    #[serde(default)]
    base: Option<String>,
    #[serde(default)]
    choices: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    changes: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "unknown"))]
    feature: Option<Value>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    title: String,
    steps: Vec<Seed>,
}
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "BotFlowStep"))]
#[derive(Deserialize, Serialize)]
pub(crate) struct Step {
    #[serde(flatten)]
    seed: Seed,
    #[serde(default)]
    attempts: u8,
    #[serde(default)]
    dependencies: Option<Vec<usize>>,
    state: String,
    child: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[serde(alias = "folder", rename = "featureId")]
    folder: Option<String>,
    answer: Option<String>,
    #[serde(default)]
    result: Option<String>,
    error: Option<String>,
}
#[derive(Deserialize, Serialize)]
struct Flow {
    id: Uuid,
    rev: u32,
    #[serde(default)]
    current: Option<usize>,
    state: String,
    draft: Draft,
    steps: Vec<Step>,
    options: Options,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    List,
    Propose {
        id: Uuid,
        draft: Draft,
        options: Options,
    },
    Approve {
        id: Uuid,
        rev: u32,
    },
    Answer {
        id: Uuid,
        rev: u32,
        choice: String,
    },
    Complete {
        id: Uuid,
        rev: u32,
    },
    Retry {
        id: Uuid,
        rev: u32,
    },
    Cancel {
        id: Uuid,
        rev: u32,
    },
    Template {
        id: Uuid,
        rev: u32,
    },
    UseTemplate {
        id: Uuid,
        source: Uuid,
        options: Options,
    },
    Resume {
        id: Uuid,
        rev: u32,
    },
}
fn bot(db: &Connection, thread: &str) -> Result<(String, String)> {
    db.query_row("SELECT s.id,s.org FROM spaces s JOIN threads t ON t.space_id=s.id WHERE t.id=? AND s.kind='bot' AND s.connected=1 AND t.archived=0",[thread],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(err)?.ok_or_else(||"Choose an active bot conversation.".into())
}
fn scope(db: &Connection, thread: &str, p: &str) -> Result<()> {
    let (id, org) = bot(db, thread)?;
    let accessible:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND kind='project' AND org=? AND connected=1)",params![p,org],|r|r.get(0)).map_err(err)?;
    if !accessible || !crate::today::bots::covers(db, &id, &org, p)? {
        return Err("The flow project is outside this bot's approved scope.".into());
    }
    Ok(())
}
fn label(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control)
}
fn new_steps(db: &Connection, thread: &str, draft: &Draft) -> Result<Vec<Step>> {
    if !label(&draft.title, 200) || draft.steps.is_empty() || draft.steps.len() > 30 {
        return Err("Enter a flow title and 1 to 30 steps.".into());
    }
    let branch = |v: &str| {
        label(v, 140)
            && !v.starts_with(['.', '-', '/'])
            && !v.ends_with(['.', '/'])
            && !v.contains("..")
            && !v.contains("@{")
            && !v.contains("//")
            && !v.ends_with(".lock")
            && !v
                .chars()
                .any(|c| c.is_whitespace() || "~^:?*[\\".contains(c))
    };
    let mut result = vec![];
    let step = |seed| Step {
        seed,
        attempts: 0,
        dependencies: None,
        state: "pending".into(),
        child: None,
        folder: None,
        answer: None,
        result: None,
        error: None,
    };
    let mut ids = std::collections::HashMap::<String, usize>::new();
    for (index, seed) in draft.steps.iter().enumerate() {
        let key = seed.id.clone().unwrap_or_else(|| format!("s{}", index + 1));
        if !label(&key, 128) || ids.contains_key(&key) {
            return Err("Each flow step needs a unique ID.".into());
        }
        let mut item = step(seed.clone());
        if let Some(after) = &seed.after {
            let mut deps = Vec::new();
            for id in after {
                let dependency = *ids.get(id).ok_or("after must name an earlier flow step.")?;
                if !deps.contains(&dependency) {
                    deps.push(dependency);
                }
            }
            item.dependencies = Some(deps);
        }
        if !label(&seed.title, 500)
            || seed.branch.as_ref().is_some_and(|v| !branch(v))
            || seed
                .base
                .as_ref()
                .is_some_and(|v| !branch(v) || seed.branch.as_ref().is_none_or(|b| b == v))
            || seed.choices.len() > 10
            || seed.choices.iter().any(|c| !label(c, 120))
        {
            return Err("Invalid flow step or choice.".into());
        }
        if seed.kind == Kind::Review {
            return Err("Review steps are created by a design handoff.".into());
        }
        if matches!(seed.kind, Kind::Work | Kind::Design) {
            scope(
                db,
                thread,
                seed.project_id
                    .as_deref()
                    .ok_or("Choose a project for each agent step.")?,
            )?;
        }
        if let Some(names) = &seed.changes {
            if names.len() > 16 || names.iter().any(|name| !label(name, 120)) {
                return Err("Invalid flow step or choice.".into());
            }
            if let Some(project) = &seed.project_id {
                crate::organizations::project_git::check_changes(db, project, names)?;
            }
        }
        if seed.kind == Kind::Decision && seed.choices.len() < 2 {
            return Err("A decision needs at least two choices.".into());
        }
        result.push(item);
        if seed.kind == Kind::Design {
            result.push(step(Seed {
                id: None,
                after: None,
                kind: Kind::Review,
                title: "Review design".into(),
                project_id: seed.project_id.clone(),
                branch: None,
                base: None,
                choices: vec![],
                changes: None,
                feature: seed.feature.clone(),
            }));
            result.push(step(Seed {
                id: None,
                after: None,
                kind: Kind::Decision,
                title: "Design review outcome".into(),
                project_id: None,
                branch: None,
                base: None,
                choices: vec!["Continue to implementation".into(), "Stop here".into()],
                changes: None,
                feature: seed.feature.clone(),
            }));
        }
        ids.insert(key, result.len() - 1);
    }
    Ok(result)
}
fn load(db: &Connection, thread: &str, id: Uuid) -> Result<Flow> {
    let raw: String = db
        .query_row(
            "SELECT body FROM bot_flows WHERE thread_id=? AND id=?",
            params![thread, id.to_string()],
            |r| r.get(0),
        )
        .map_err(|_| "Flow unavailable in this conversation.")?;
    serde_json::from_str(&raw).map_err(err)
}
pub(crate) fn folder_threads(db: &Connection, thread: &str) -> Result<Vec<String>> {
    let raw: Option<String> = db
        .query_row(
            "SELECT f.body FROM tasks t JOIN bot_flow_jobs j ON j.request=t.request JOIN bot_flows f ON f.id=j.flow_id WHERE t.child_thread_id=?1",
            [thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let steps = match raw {
        Some(raw) => serde_json::from_str::<Flow>(&raw).map_err(err)?.steps,
        None => vec![],
    };
    let holder = steps
        .iter()
        .find(|step| step.child.as_deref() == Some(thread))
        .and_then(|step| step.folder.clone());
    let Some(holder) = holder else {
        return Ok(vec![thread.to_owned()]);
    };
    let others = steps
        .iter()
        .filter(|step| step.folder.as_deref() == Some(holder.as_str()))
        .filter_map(|step| step.child.clone())
        .filter(|child| *child != holder)
        .collect::<Vec<_>>();
    Ok(std::iter::once(holder).chain(others).collect())
}
fn save(db: &Connection, f: &mut Flow) -> Result<()> {
    f.rev += 1;
    f.current = idx(f);
    db.execute(
        "UPDATE bot_flows SET body=? WHERE id=?",
        params![serde_json::to_string(f).map_err(err)?, f.id.to_string()],
    )
    .map_err(err)?;
    Ok(())
}
fn insert(db: &Connection, thread: &str, id: Uuid, draft: Draft, options: Options) -> Result<()> {
    let f = Flow {
        id,
        rev: 1,
        current: None,
        state: "draft".into(),
        steps: new_steps(db, thread, &draft)?,
        draft,
        options,
    };
    db.execute(
        "INSERT INTO bot_flows(id,thread_id,body) VALUES(?,?,?)",
        params![
            id.to_string(),
            thread,
            serde_json::to_string(&f).map_err(err)?
        ],
    )
    .map_err(err)?;
    Ok(())
}
fn listing(db: &Connection, thread: &str) -> Result<Value> {
    let (bot, _) = bot(db, thread)?;
    let query = |sql: &str, key: &str| -> Result<Vec<Value>> {
        let mut s = db.prepare(sql).map_err(err)?;
        let rows = s.query_map([key], |r| r.get::<_, String>(0)).map_err(err)?;
        rows.map(|r| serde_json::from_str(&r.map_err(err)?).map_err(err))
            .collect()
    };
    Ok(
        json!({"flows":query("SELECT body FROM bot_flows WHERE thread_id=? ORDER BY rowid DESC",thread)?,"templates":query("SELECT json_object('id',id,'title',json_extract(draft,'$.title')) FROM bot_flow_templates WHERE bot_id=? ORDER BY rowid",&bot)?}),
    )
}
fn idx(f: &Flow) -> Option<usize> {
    if f.state == "failed" {
        return f.steps.iter().position(|s| s.state == "failed");
    }
    f.steps
        .iter()
        .position(|s| s.state == "running")
        .or_else(|| (0..f.steps.len()).find(|&i| advance::ready(f, i)))
}
pub fn handle(
    root: &Path,
    thread: &str,
    action: Action,
    mut run: impl FnMut(&Turn, Options) -> Result<()>,
) -> Result<Value> {
    drive_flow(
        root,
        thread,
        action,
        |batch| {
            batch
                .into_iter()
                .map(|(turn, opts)| run(&turn, opts))
                .collect()
        },
        || {},
    )
}
type Batch = Vec<(Turn, Options)>;
fn drive_flow(
    root: &Path,
    thread: &str,
    action: Action,
    mut run: impl FnMut(Batch) -> Vec<Result<()>>,
    wake: impl FnOnce(),
) -> Result<Value> {
    let active_id = match &action {
        Action::Approve { id, .. }
        | Action::Resume { id, .. }
        | Action::Answer { id, .. }
        | Action::Complete { id, .. }
        | Action::Retry { id, .. } => Some(id),
        _ => None,
    };
    let mut db = database(root)?;
    let _lease = if let Some(id) = active_id {
        load(&db, thread, *id)?;
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join(format!("flow-{id}.lock")))
            .map_err(err)?;
        Some(
            crate::file_lock::FileLock::try_exclusive(file)
                .map_err(|_| "This flow is already running.")?,
        )
    } else {
        None
    };
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let (owner, _) = bot(&tx, thread)?;
    let mut drive = None;
    match action {
        Action::List => {}
        Action::Propose { id, draft, options } => insert(&tx, thread, id, draft, options)?,
        Action::UseTemplate {
            id,
            source,
            options,
        } => {
            let raw: String = tx
                .query_row(
                    "SELECT draft FROM bot_flow_templates WHERE id=? AND bot_id=?",
                    params![source.to_string(), owner],
                    |r| r.get(0),
                )
                .map_err(|_| "Unknown bot template")?;
            insert(
                &tx,
                thread,
                id,
                serde_json::from_str(&raw).map_err(err)?,
                options,
            )?;
        }
        other => {
            let (id, rev) = match &other {
                Action::Approve { id, rev }
                | Action::Answer { id, rev, .. }
                | Action::Complete { id, rev }
                | Action::Retry { id, rev }
                | Action::Cancel { id, rev }
                | Action::Template { id, rev }
                | Action::Resume { id, rev } => (*id, *rev),
                _ => unreachable!(),
            };
            let mut f = load(&tx, thread, id)?;
            if f.rev != rev {
                return Err("The flow changed; reopen its current progress.".into());
            }
            let current = idx(&f);
            match other {
                Action::Approve { .. } if f.state == "draft" => {
                    new_steps(&tx, thread, &f.draft)?;
                    f.state = "running".into();
                    drive = Some(id);
                }
                Action::Template { .. } if f.state == "done" => {
                    tx.execute("INSERT INTO bot_flow_templates(id,bot_id,draft) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING",params![id.to_string(),owner,serde_json::to_string(&f.draft).map_err(err)?]).map_err(err)?;
                }
                Action::Cancel { .. }
                    if matches!(f.state.as_str(), "draft" | "waiting" | "failed") =>
                {
                    f.state = "cancelled".into()
                }
                Action::Complete { .. }
                    if f.state == "waiting"
                        && current.is_some_and(|i| f.steps[i].seed.kind == Kind::User) =>
                {
                    f.steps[current.unwrap()].state = "done".into();
                    f.state = "running".into();
                    drive = Some(id);
                }
                Action::Answer { choice, .. }
                    if f.state == "waiting"
                        && current.is_some_and(|i| {
                            f.steps[i].seed.kind == Kind::Decision
                                && f.steps[i].seed.choices.contains(&choice)
                        }) =>
                {
                    let i = current.unwrap();
                    let stop =
                        i > 0 && f.steps[i - 1].seed.kind == Kind::Review && choice == "Stop here";
                    f.steps[i].answer = Some(choice);
                    f.steps[i].state = "done".into();
                    f.state = if stop { "cancelled" } else { "running" }.into();
                    if !stop {
                        drive = Some(id);
                    }
                }
                Action::Retry { .. } if f.state == "failed" => {
                    let i = current.ok_or("No failed step")?;
                    if f.steps[i].attempts >= 3 {
                        return Err("Flow step attempt limit reached.".into());
                    }
                    f.steps[i].state = "pending".into();
                    f.steps[i].error = None;
                    f.state = "running".into();
                    drive = Some(id);
                }
                Action::Resume { .. } if f.state == "running" => drive = Some(id),
                Action::Resume { .. }
                    if f.state == "waiting"
                        && current.is_some_and(|i| f.steps[i].state == "running") =>
                {
                    f.state = "running".into();
                    drive = Some(id);
                }
                _ => return Err("This flow action does not apply to the current step.".into()),
            }
            save(&tx, &mut f)?;
        }
    }
    tx.commit().map_err(err)?;
    if let Some(id) = drive {
        if advance(&mut db, thread, id, &mut run)? {
            wake();
        }
    }
    listing(&db, thread)
}
#[path = "flows/advance.rs"]
mod advance;
#[cfg(test)]
#[path = "flows/tests.rs"]
mod tests;
use advance::advance;
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FlowTemplate {
    id: String,
    title: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
pub struct SavedFlow {
    id: Uuid,
    rev: u32,
    state: String,
    #[serde(flatten)]
    saved: std::collections::BTreeMap<String, Value>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BotFlows {
    flows: Vec<SavedFlow>,
    templates: Vec<FlowTemplate>,
}

#[tauri::command]
pub async fn bot_flow(
    app: tauri::AppHandle,
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    thread: String,
    action: Action,
) -> Result<BotFlows> {
    let root = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || {
        let changed = !matches!(action, Action::List);
        let result = drive_desktop(&app, &root, thread, action);
        if changed {
            crate::routines::start(&app, &root);
        }
        result
    })
    .await
    .map_err(err)??;
    serde_json::from_value(value).map_err(err)
}

pub(crate) fn resume_due(app: &tauri::AppHandle, root: &Path, db: &Connection) -> Result<bool> {
    let (pending, actions) = advance::due(db)?;
    for (thread, action) in actions {
        let app = app.clone();
        let root = root.to_owned();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(reason) = drive_desktop(&app, &root, thread, action) {
                eprintln!("Automatic flow resume skipped: {reason}");
            }
            use tauri::Emitter;
            let _ = app.emit("t2e:jobs", ());
        });
    }
    Ok(pending)
}

fn drive_desktop(
    app: &tauri::AppHandle,
    root: &Path,
    thread: String,
    action: Action,
) -> Result<Value> {
    drive_flow(
        root,
        &thread,
        action,
        |batch| {
            advance::parallel(batch, |turn, opts| {
                workspace::run_locally(app, root, turn, opts, true)
            })
        },
        || {
            use tauri::Manager;
            let app = app.clone();
            let thread = thread.clone();
            tauri::async_runtime::spawn(async move {
                let profile = app.state::<crate::profile::ProfileRoot>();
                if let Err(reason) = workspace::workspace_drain(app.clone(), profile, thread).await
                {
                    eprintln!("Flow report delivery failed: {reason}");
                }
            });
        },
    )
}
