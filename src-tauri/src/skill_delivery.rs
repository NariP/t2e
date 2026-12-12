pub(crate) mod improvement;
use crate::{
    artifacts,
    external_logs::skills,
    profile::ProfileRoot,
    workspace::{
        self,
        model::{database, RunContext, Turn},
        Options,
    },
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
const SCHEMA:&str="CREATE TABLE IF NOT EXISTS skill_routes(id TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES spaces(id),topic TEXT NOT NULL,organization TEXT NOT NULL,source TEXT NOT NULL REFERENCES spaces(id),runner TEXT NOT NULL,folder TEXT NOT NULL,workflow TEXT NOT NULL, UNIQUE(actor,topic,organization));CREATE INDEX IF NOT EXISTS skill_routes_workflow ON skill_routes(workflow);CREATE TABLE IF NOT EXISTS skill_drafts(thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,route TEXT NOT NULL REFERENCES skill_routes(id) ON DELETE CASCADE,revision TEXT NOT NULL,report TEXT NOT NULL,PRIMARY KEY(thread,route));CREATE TABLE IF NOT EXISTS skill_last(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,topic TEXT NOT NULL);";
#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    List {
        workflow: Uuid,
        organization: String,
    },
    Bind {
        workflow: Uuid,
        organization: String,
        source: String,
        runner: String,
        folder: String,
        actor: String,
    },
    Remove {
        id: Uuid,
        workflow: Uuid,
        organization: String,
    },
    Prepare {
        thread: String,
        topic: Option<String>,
        additional: Option<String>,
    },
}
#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Guard {
    pub thread: String,
    pub route: Uuid,
    pub skill_revision: String,
}
#[derive(Serialize)]
struct Route {
    id: String,
    actor: String,
    topic: String,
    organization: String,
    source: String,
    runner: String,
    folder: String,
    workflow: String,
}
fn route(r: &rusqlite::Row) -> rusqlite::Result<Route> {
    Ok(Route {
        id: r.get(0)?,
        actor: r.get(1)?,
        topic: r.get(2)?,
        organization: r.get(3)?,
        source: r.get(4)?,
        runner: r.get(5)?,
        folder: r.get(6)?,
        workflow: r.get(7)?,
    })
}
const FIELDS: &str = "id,actor,topic,organization,source,runner,folder,workflow";
fn actor(db: &Connection, id: &str) -> Result<(String, String)> {
    db.query_row(
        "SELECT kind,org FROM spaces WHERE id=? AND connected=1 AND kind IN('project','bot')",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .map_err(err)?
    .ok_or_else(|| "The authorized project or bot is unavailable.".into())
}
fn thread_actor(db: &Connection, id: &str) -> Result<String> {
    db.query_row(
        "SELECT space FROM threads WHERE id=? AND archived=0",
        [id],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)?
    .ok_or_else(|| "This conversation is unavailable.".into())
}
fn artifact(root: &ProfileRoot, id: &str, context: &Value) -> Result<Value> {
    artifacts::handle(&root.0, json!({"op":"get","id":id,"context":context}))
}
fn profile_skill(root: &ProfileRoot, r: &Route) -> Result<Value> {
    let change = serde_json::from_value(json!({"op":"read","scope":"Project","folder":r.folder}))
        .map_err(err)?;
    let doc = skills::handle(root, Some(r.source.clone()), r.runner.clone(), change)?;
    if doc["enabled"] != true {
        return Err("The configured project skill is disabled.".into());
    }
    Ok(doc)
}
fn authorized(root: &ProfileRoot, db: &Connection, r: &Route) -> Result<(Value, Value, String)> {
    let (kind, org) = actor(db, &r.actor)?;
    if kind == "project" && org == r.organization && r.actor != r.source {
        return Err("Use this project’s own skill for its default organization.".into());
    }
    let path: String = db
        .query_row(
            "SELECT path FROM spaces WHERE id=? AND kind='project' AND org=? AND connected=1",
            params![r.source, r.organization],
            |v| v.get(0),
        )
        .optional()
        .map_err(err)?
        .ok_or("The source project changed organization or was disconnected.")?;
    if kind == "bot" && !crate::today::bots::covers(db, &r.actor, &org, &r.source)? {
        return Err("The source project is outside this bot's approved scope.".into());
    }
    let source = json!({"organization":r.organization,"project":r.source});
    let requester =
        json!({"organization":org,"project":if kind=="project"{Some(&r.actor)}else{None}});
    let f = artifact(root, &r.workflow, &source)?;
    if f["owner"] != r.organization || f["bundle"]["manifest"]["kind"] != "workflow" {
        return Err("Choose a workflow owned by the skill's organization.".into());
    }
    artifact(root, &r.workflow, &requester)?;
    let calls = f["bundle"]["manifest"]["calls"]
        .as_array()
        .filter(|a| !a.is_empty())
        .ok_or("Assign connector steps to this workflow first.")?;
    for call in calls {
        let c = call["connector"]
            .as_str()
            .ok_or("Unknown workflow connector.")?;
        artifact(root, c, &requester)?;
        let target = artifact(root, c, &source)?;
        if target["revision"] != call["revision"] {
            return Err("The report connector was revised. Review its workflow again.".into());
        }
        if !target["bundle"]["manifest"]["actions"]
            .as_array()
            .is_some_and(|list| {
                list.iter()
                    .any(|a| a["id"] == call["action"] && a["operation"] == "create")
            })
            || call["input"].as_str().is_none()
        {
            return Err(
                "A delivery workflow needs create actions with named report inputs.".into(),
            );
        }
    }
    Ok((f, profile_skill(root, r)?, path))
}
pub fn guard(
    root: &ProfileRoot,
    g: &Guard,
    id: Uuid,
    organization: &str,
    project: Option<&str>,
) -> Result<()> {
    let db = database(&root.0)?;
    let space = thread_actor(&db, &g.thread)?;
    let r = db
        .query_row(
            &format!("SELECT {FIELDS} FROM skill_routes WHERE id=? AND actor=?"),
            params![g.route.to_string(), space],
            route,
        )
        .optional()
        .map_err(err)?
        .ok_or("The actor's skill delivery permission was removed.")?;
    if r.organization != organization
        || Some(r.source.as_str()) != project
        || r.workflow != id.to_string()
    {
        return Err("The requested delivery scope changed.".into());
    }
    let (_, doc, _) = authorized(root, &db, &r)?;
    if doc["revision"] != g.skill_revision {
        return Err("The project skill changed. Review the report again.".into());
    }
    Ok(())
}
fn list(db: &Connection, workflow: Uuid, org: &str) -> Result<Value> {
    let mut q = db
        .prepare(&format!(
            "SELECT {FIELDS} FROM skill_routes WHERE workflow=? AND organization=? ORDER BY actor"
        ))
        .map_err(err)?;
    let rows = q
        .query_map(params![workflow.to_string(), org], route)
        .map_err(err)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(err)?;
    Ok(json!(rows))
}
pub fn handle(
    root: &ProfileRoot,
    action: Action,
    mut generate: impl FnMut(&str, &str, &str, &str) -> Result<String>,
) -> Result<Value> {
    let db = database(&root.0)?;
    db.execute_batch(SCHEMA).map_err(err)?;
    match action {
        Action::Prepare {
            thread,
            topic,
            additional,
        } => prepare(
            root,
            &db,
            &thread,
            topic.as_deref(),
            additional.as_deref(),
            &mut generate,
        ),
        Action::List {
            workflow,
            organization,
        } => list(&db, workflow, &organization),
        Action::Remove {
            id,
            workflow,
            organization,
        } => {
            db.execute(
                "DELETE FROM skill_routes WHERE id=? AND workflow=? AND organization=?",
                params![id.to_string(), workflow.to_string(), organization],
            )
            .map_err(err)?;
            list(&db, workflow, &organization)
        }
        Action::Bind {
            workflow,
            organization,
            source,
            runner,
            folder,
            actor,
        } => {
            let row = skills::list_for(root, Some(source.clone()), runner.clone())?
                .into_iter()
                .find(|s| s["scope"] == "Project" && s["folder"] == folder && s["enabled"] == true)
                .ok_or("Choose an enabled project skill.")?;
            let topic = row["name"]
                .as_str()
                .ok_or("Missing skill name.")?
                .to_lowercase();
            let id = Uuid::new_v4().to_string();
            let r = Route {
                id,
                actor,
                topic,
                organization,
                source,
                runner,
                folder,
                workflow: workflow.to_string(),
            };
            authorized(root, &db, &r)?;
            let tx =
                rusqlite::Transaction::new_unchecked(&db, rusqlite::TransactionBehavior::Immediate)
                    .map_err(err)?;
            tx.execute(
                "DELETE FROM skill_routes WHERE actor=? AND topic=? AND organization=?",
                params![r.actor, r.topic, r.organization],
            )
            .map_err(err)?;
            tx.execute("INSERT INTO skill_routes(id,actor,topic,organization,source,runner,folder,workflow) VALUES(?,?,?,?,?,?,?,?)",params![r.id,r.actor,r.topic,r.organization,r.source,r.runner,r.folder,r.workflow]).map_err(err)?;
            tx.commit().map_err(err)?;
            list(&db, workflow, &r.organization)
        }
    }
}
#[path = "skill_delivery/prepare.rs"]
mod draft;
use draft::prepare;
#[tauri::command]
pub async fn skill_delivery(
    root: tauri::State<'_, ProfileRoot>,
    app: tauri::AppHandle,
    request: Action,
) -> Result<Value> {
    let root = ProfileRoot(root.0.clone());
    tauri::async_runtime::spawn_blocking(move || {
        handle(&root, request, |thread, runner, path, prompt| {
            let opts: Options =
                serde_json::from_value(json!({"runner":runner,"model":"","effort":null}))
                    .map_err(err)?;
            workspace::execute(
                &root.0,
                RunContext {
                    cwd: Some(path.to_owned()),
                    prompt: prompt.into(),
                    agent: None,
                },
                opts,
                &app,
                &Turn {
                    id: thread.into(),
                    request: Uuid::new_v4().to_string(),
                    text: prompt.into(),
                },
            )
        })
    })
    .await
    .map_err(err)?
}
