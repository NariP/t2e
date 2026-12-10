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
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS bot_flows(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,body TEXT NOT NULL);CREATE INDEX IF NOT EXISTS bot_flow_thread ON bot_flows(thread);CREATE TABLE IF NOT EXISTS bot_flow_jobs(request TEXT PRIMARY KEY,flow TEXT NOT NULL REFERENCES bot_flows(id) ON DELETE CASCADE);CREATE TABLE IF NOT EXISTS bot_flow_templates(id TEXT PRIMARY KEY,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,draft TEXT NOT NULL);";
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Work,
    User,
    Decision,
    Design,
    Review,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Seed {
    kind: Kind,
    title: String,
    project: Option<String>,
    branch: Option<String>,
    #[serde(default)]
    base: Option<String>,
    #[serde(default)]
    choices: Vec<String>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    title: String,
    steps: Vec<Seed>,
}
#[derive(Deserialize, Serialize)]
struct Step {
    #[serde(flatten)]
    seed: Seed,
    state: String,
    child: Option<String>,
    answer: Option<String>,
    #[serde(default)]
    result: Option<String>,
    error: Option<String>,
}
#[derive(Deserialize, Serialize)]
struct Flow {
    id: Uuid,
    rev: u32,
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
    db.query_row("SELECT s.id,s.org FROM spaces s JOIN threads t ON t.space=s.id WHERE t.id=? AND s.kind='bot' AND s.connected=1 AND t.archived=0",[thread],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(err)?.ok_or_else(||"Choose an active bot conversation.".into())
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
        state: "pending".into(),
        child: None,
        answer: None,
        result: None,
        error: None,
    };
    for seed in &draft.steps {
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
                seed.project
                    .as_deref()
                    .ok_or("Choose a project for each agent step.")?,
            )?;
        }
        if seed.kind == Kind::Decision && seed.choices.len() < 2 {
            return Err("A decision needs at least two choices.".into());
        }
        result.push(step(seed.clone()));
        if seed.kind == Kind::Design {
            result.push(step(Seed {
                kind: Kind::Review,
                title: "Review design".into(),
                project: seed.project.clone(),
                branch: None,
                base: None,
                choices: vec![],
            }));
            result.push(step(Seed {
                kind: Kind::Decision,
                title: "Design review outcome".into(),
                project: None,
                branch: None,
                base: None,
                choices: vec!["Continue to implementation".into(), "Stop here".into()],
            }));
        }
    }
    Ok(result)
}
fn load(db: &Connection, thread: &str, id: Uuid) -> Result<Flow> {
    let raw: String = db
        .query_row(
            "SELECT body FROM bot_flows WHERE thread=? AND id=?",
            params![thread, id.to_string()],
            |r| r.get(0),
        )
        .map_err(|_| "Flow unavailable in this conversation.")?;
    serde_json::from_str(&raw).map_err(err)
}
fn save(db: &Connection, f: &mut Flow) -> Result<()> {
    f.rev += 1;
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
        state: "draft".into(),
        steps: new_steps(db, thread, &draft)?,
        draft,
        options,
    };
    db.execute(
        "INSERT INTO bot_flows(id,thread,body) VALUES(?,?,?)",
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
        json!({"flows":query("SELECT body FROM bot_flows WHERE thread=? ORDER BY rowid DESC",thread)?,"templates":query("SELECT json_object('id',id,'title',json_extract(draft,'$.title')) FROM bot_flow_templates WHERE bot=? ORDER BY rowid",&bot)?}),
    )
}
fn idx(f: &Flow) -> Option<usize> {
    f.steps.iter().position(|s| s.state != "done")
}
pub fn capture(
    db: &Connection,
    thread: &str,
    request: &str,
    body: &str,
    opts: &Options,
) -> Result<Option<String>> {
    let Some(raw) = body
        .trim()
        .strip_prefix("```t2e-flow\n")
        .and_then(|b| b.strip_suffix("```"))
    else {
        return Ok(None);
    };
    if body.len() > 32_000 || bot(db, thread).is_err() {
        return Ok(None);
    }
    let draft = match serde_json::from_str::<Draft>(raw) {
        Ok(v) => v,
        Err(_) => {
            return Ok(Some(
                "The proposed flow has an invalid format. No steps ran.".into(),
            ))
        }
    };
    use sha2::Digest;
    let bytes = sha2::Sha256::digest(format!("{thread}/{request}").as_bytes());
    let id = Uuid::from_slice(&bytes[..16]).map_err(err)?;
    match insert(db, thread, id, draft, opts.clone()) {
        Ok(()) => Ok(Some(format!(
            "Flow proposed. Open Plans and flows to review it. [{id}]"
        ))),
        Err(e) => Ok(Some(format!("Flow proposal could not be saved: {e}"))),
    }
}
pub fn handle(
    root: &Path,
    thread: &str,
    action: Action,
    mut run: impl FnMut(&Turn, Options) -> Result<()>,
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
        file.try_lock()
            .map_err(|_| "This flow is already running.")?;
        Some(file)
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
                    "SELECT draft FROM bot_flow_templates WHERE id=? AND bot=?",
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
                    tx.execute("INSERT INTO bot_flow_templates(id,bot,draft) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING",params![id.to_string(),owner,serde_json::to_string(&f.draft).map_err(err)?]).map_err(err)?;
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
        advance(&mut db, thread, id, &mut run)?;
    }
    listing(&db, thread)
}
#[path = "flows/advance.rs"]
mod advance;
#[cfg(test)]
#[path = "flows/tests.rs"]
mod tests;
use advance::advance;
#[tauri::command]
pub async fn bot_flow(
    app: tauri::AppHandle,
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    thread: String,
    action: Action,
) -> Result<Value> {
    let root = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        handle(&root, &thread, action, |turn, opts| {
            workspace::run_locally(&app, &root, turn, opts, true)
        })
    })
    .await
    .map_err(err)?
}
