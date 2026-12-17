mod download;
mod engine;
mod queue;
use super::{media_host, outputs, Result};
use crate::{artifacts::ResultSource, profile::ProfileRoot};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::State;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn spec() -> Result<Value> {
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../../addons/creative-studio/artifact.json"
    ))
    .map_err(err)?;
    let view: Value = serde_json::from_str(include_str!(
        "../../../../addons/creative-studio/panels/materials.json"
    ))
    .map_err(err)?;
    Ok(json!({"manifest":manifest,"files":{"panels/materials.json":view}}))
}
fn privacy(root: &ProfileRoot, org: &str) -> Result<String> {
    let dir = root.read("organizations").map_err(err)?;
    let known = dir.map_or(org == "personal", |d| {
        d["organizations"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|v| v["id"] == org))
    });
    if !known {
        return Err("Choose an available organization".into());
    }
    let p = root
        .read("preferences")
        .map_err(err)?
        .unwrap_or(Value::Null);
    if p["privacy"]["enabled"] != true {
        return Ok("[]".into());
    }
    if p["privacy"]["organizations"]
        .as_array()
        .is_some_and(|items| items.iter().any(|v| v == org))
    {
        return Err("Choose a visible organization".into());
    }
    Ok(p["privacy"]["bots"].to_string())
}
pub(crate) fn prepare(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS creative_jobs(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,org TEXT NOT NULL,input TEXT NOT NULL,state TEXT NOT NULL,due INTEGER NOT NULL,created INTEGER NOT NULL,remote TEXT NOT NULL DEFAULT '',outputs TEXT NOT NULL DEFAULT '[]',error TEXT NOT NULL DEFAULT '',attempts INTEGER NOT NULL DEFAULT 0); CREATE INDEX IF NOT EXISTS creative_jobs_due ON creative_jobs(state,due); CREATE TABLE IF NOT EXISTS creative_outputs(job TEXT NOT NULL,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,digest TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(job,digest,name));
    CREATE TRIGGER IF NOT EXISTS creative_receipt AFTER UPDATE OF state ON creative_jobs
    WHEN new.state<>old.state AND new.state IN ('done','failed','uncertain','blocked')
    AND EXISTS(SELECT 1 FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=new.thread AND s.org=new.org)
    BEGIN
        INSERT INTO async_results(thread,kind,target,summary)
        VALUES(new.thread,'generation',new.id,'Generation '||new.state||': '||substr(CASE WHEN new.state='done' THEN
            coalesce((SELECT group_concat(name,', ') FROM creative_outputs WHERE job=new.id),new.outputs)
            ELSE new.error END,1,2000))
        ON CONFLICT(thread,kind,target) DO UPDATE SET summary=excluded.summary;
        INSERT INTO messages(thread,role,body) SELECT new.thread,'system','Generation '||new.state||': '||new.error WHERE new.state<>'done';
    END;").map_err(err)
}
const THREADS:&str=" FROM threads t JOIN spaces s ON t.space=s.id WHERE s.org=?1 AND s.connected=1 AND t.archived=0 AND NOT EXISTS(SELECT 1 FROM json_each(?2) WHERE value=s.id)";
pub fn index(root: &ProfileRoot, org: &str, search: &str, offset: u32) -> Result<Value> {
    crate::artifacts::require_installed(&root.0, &spec()?, "Creative studio")?;
    let bots = privacy(root, org)?;
    let db = media_host::db(&root.0)?;
    prepare(&db)?;
    let mut items = Vec::with_capacity(60);
    let mut total = 0;
    let mut add = |make: &mut dyn FnMut() -> Value| {
        if total >= offset as usize && items.len() < 60 {
            items.push(make());
        }
        total += 1;
    };
    let needle = search.to_lowercase();
    let mut threads = vec![];
    let mut unavailable = vec![];
    let mut st = db
        .prepare(&format!(
            "SELECT t.id,t.title,s.name {THREADS} ORDER BY s.name,t.title,t.id"
        ))
        .map_err(err)?;
    for row in st
        .query_map(params![org, bots], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(err)?
    {
        let (id, title, space) = row.map_err(err)?;
        threads.push(json!({"id":id,"title":title,"space":space}));
    }
    let mut st=db.prepare(&format!("SELECT l.thread,l.digest,l.name,o.size,EXISTS(SELECT 1 FROM creative_outputs g WHERE g.thread=l.thread AND g.name=l.name AND g.digest=l.digest) FROM media_links l JOIN media_objects o ON l.digest=o.digest WHERE l.thread IN(SELECT t.id {THREADS}) AND instr(lower(l.name),lower(?3))>0 ORDER BY l.rowid DESC")).map_err(err)?;
    for row in st
        .query_map(params![org, bots, search], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, u32>(3)?,
                r.get::<_, bool>(4)?,
            ))
        })
        .map_err(err)?
    {
        let (thread, digest, name, bytes, generated) = row.map_err(err)?;
        if !matches!(
            outputs::kind(std::path::Path::new(&name)),
            Some("audio" | "image" | "video")
        ) {
            continue;
        }
        add(
            &mut || json!({"thread":thread,"digest":digest,"name":name,"bytes":bytes,"category":if generated{"generated"}else{"attachment"}}),
        );
    }
    let mut folders=db.prepare("SELECT id,path,name FROM spaces WHERE org=? AND kind='project' AND connected=1 ORDER BY name").map_err(err)?;
    for r in folders
        .query_map([org], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(err)?
    {
        let (project, path, name) = r.map_err(err)?;
        let project_items = match outputs::outputs(&PathBuf::from(path)) {
            Ok(v) => v,
            Err(_) => {
                unavailable.push(name);
                continue;
            }
        };
        for item in project_items
            .into_iter()
            .filter(|v| v.kind != "document" && v.name.to_lowercase().contains(&needle))
        {
            add(
                &mut || json!({"name":item.name,"bytes":item.bytes,"digest":item.version,"source":{"project":project,"item":item},"category":"project"}),
            );
        }
    }
    Ok(json!({"items":items,"total":total,"threads":threads,"unavailable":unavailable}))
}
#[tauri::command(async)]
pub fn creative_index(
    root: State<ProfileRoot>,
    organization: String,
    search: String,
    offset: u32,
) -> Result<Value> {
    if search.chars().count() > 200 {
        return Err("Search is too long".into());
    }
    index(&root, &organization, &search, offset)
}
#[cfg(test)]
mod tests;

#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Review { input: Value },
    Confirm { organization: String, id: String },
    Cancel { organization: String, id: String },
    Retry { organization: String, id: String },
    History { organization: String },
    Engines { organization: String },
}
pub(crate) fn draft(root: &ProfileRoot, input: Value) -> Result<Value> {
    queue::review(root, input, chrono::Utc::now().timestamp())
}
pub(crate) fn engines(root: &ProfileRoot, org: &str) -> Result<Vec<Value>> {
    queue::engines(root, org)
}
pub(crate) fn enqueue(root: &ProfileRoot, org: &str, id: &str) -> Result<()> {
    queue::confirm(root, org, id, chrono::Utc::now().timestamp())
}
pub(crate) fn pending(root: &ProfileRoot, org: &str, id: &str) -> Result<bool> {
    let db = media_host::db(&root.0)?;
    prepare(&db)?;
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM creative_jobs WHERE id=? AND org=? AND state='draft')",
        params![id, org],
        |r| r.get(0),
    )
    .map_err(err)
}
pub(crate) fn history(root: &ProfileRoot, org: &str) -> Result<Vec<Value>> {
    queue::list(root, org)
}
#[tauri::command(async)]
pub fn creative_action(root: State<ProfileRoot>, request: Action) -> Result<Value> {
    let now = chrono::Utc::now().timestamp();
    match request {
        Action::Review { input } => queue::review(&root, input, now),
        Action::Confirm { organization, id } => {
            queue::confirm(&root, &organization, &id, now)?;
            Ok(Value::Null)
        }
        Action::Engines { organization } => Ok(json!(queue::engines(&root, &organization)?)),
        Action::History { organization } => Ok(json!(queue::list(&root, &organization)?)),
        Action::Cancel { organization, id } => {
            let db = media_host::db(&root.0)?;
            prepare(&db)?;
            privacy(&root, &organization)?;
            if db.execute("UPDATE creative_jobs SET state='cancelled' WHERE org=? AND id=? AND state IN ('draft','queued')",params![organization,id]).map_err(err)?!=1{return Err("Only pending local submissions can be cancelled".into())}
            Ok(Value::Null)
        }
        Action::Retry { organization, id } => {
            let db = media_host::db(&root.0)?;
            prepare(&db)?;
            privacy(&root, &organization)?;
            if db.execute("UPDATE creative_jobs SET state=CASE WHEN remote!='' THEN 'polling' ELSE 'saving' END,due=?,attempts=0,error='' WHERE org=? AND id=? AND state='blocked' AND (remote!='' OR outputs!='[]')",params![now,organization,id]).map_err(err)?!=1{return Err("There is no saved provider result to check".into())}
            Ok(Value::Null)
        }
    }
}
pub struct Download {
    pub url: String,
    pub server: Option<ResultSource>,
}
pub fn tick_with(
    root: &ProfileRoot,
    now: i64,
    mut call: impl FnMut(Value) -> Result<Value>,
    mut fetch: impl FnMut(&Download) -> Result<std::fs::File>,
) -> Result<usize> {
    engine::tick(root, now, &mut call, &mut fetch)
}
pub fn start(app: &tauri::AppHandle, path: &std::path::Path) {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return;
    }
    let root = ProfileRoot(path.to_owned());
    let handle = app.clone();
    std::thread::spawn(move || {
        use tauri::Emitter;
        loop {
            std::thread::sleep(std::time::Duration::from_secs(8));
            if !root.0.join("creative-queue.enabled").exists() {
                continue;
            }
            match tick_with(
                &root,
                chrono::Utc::now().timestamp(),
                |c| crate::artifacts::run_local_action(&root, c),
                |wanted| download::fetch(&root, wanted),
            ) {
                Ok(0) => {}
                Ok(_) => {
                    let _ = handle.emit("t2e:jobs", ());
                    let _ = handle.emit("t2e:creative", ());
                    crate::jobs::start_wakes(&handle, &root.0);
                }
                Err(e) => eprintln!("Creative queue: {e}"),
            }
        }
    });
}

pub fn job_state(
    db: &Connection,
    organization: &str,
    thread: Option<&str>,
    id: &str,
) -> Result<Option<String>> {
    use rusqlite::OptionalExtension;
    if uuid::Uuid::parse_str(id).is_err() {
        return Ok(None);
    }
    let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='creative_jobs')",[],|r|r.get(0)).map_err(err)?;
    if !exists {
        return Ok(None);
    }
    db.query_row(
        "SELECT state FROM creative_jobs WHERE id=?1 AND org=?2 AND (?3 IS NULL OR thread=?3)",
        params![id, organization, thread],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}
