mod download;
mod engine;
mod queue;
mod status;
mod transition;

#[cfg(test)]
pub(crate) fn set_test_state(db: &Connection, id: &str, state: &str, error: &str) -> Result<()> {
    crate::workspace::transitions::immediate(db, |tx| {
        transition::set_state(
            tx,
            id,
            transition::Change::Set {
                state,
                error,
                due: 0,
            },
        )?;
        Ok(())
    })
}
use super::{media_host, outputs, Result};
use crate::err;
use crate::{artifacts::ResultSource, profile::ProfileRoot};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::State;
#[cfg(test)]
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
pub(crate) const EVERY_ORGANIZATION: &str = "all";
fn privacy(root: &ProfileRoot, org: &str) -> Result<String> {
    if org == EVERY_ORGANIZATION {
        return Ok("[]".into());
    }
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
const THREADS:&str=" FROM threads t JOIN spaces s ON t.space_id=s.id WHERE s.org=?1 AND s.connected=1 AND (t.archived=0 OR EXISTS(SELECT 1 FROM tasks k JOIN threads p ON p.id=k.parent_thread_id JOIN spaces b ON b.id=p.space_id WHERE k.child_thread_id=t.id AND b.connected=1 AND p.archived=0 AND NOT EXISTS(SELECT 1 FROM json_each(?2) WHERE value=b.id))) AND NOT EXISTS(SELECT 1 FROM json_each(?2) WHERE value=s.id)";
#[cfg(test)]
pub fn index(root: &ProfileRoot, org: &str, search: &str, offset: u32) -> Result<Value> {
    results(root, org, search, offset, None, None)
}
pub(crate) fn results(
    root: &ProfileRoot,
    org: &str,
    search: &str,
    offset: u32,
    thread: Option<&str>,
    kind: Option<&str>,
) -> Result<Value> {
    if search.chars().count() > 200 {
        return Err("Search is too long".into());
    }

    let bots = privacy(root, org)?;
    let db = media_host::db(&root.0)?;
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
    let mut st=db.prepare(&format!("SELECT l.rowid,l.thread_id,l.digest,l.name,o.size,EXISTS(SELECT 1 FROM creative_outputs g WHERE g.thread_id=l.thread_id AND g.name=l.name AND g.digest=l.digest) FROM media_links l JOIN media_store.media_objects o ON l.digest=o.digest WHERE l.thread_id IN(SELECT t.id {THREADS}) AND instr(lower(l.name),lower(?3))>0 AND (?4 IS NULL OR l.thread_id=?4) UNION ALL SELECT l.rowid,l.thread_id,l.digest,l.name,o.size,1 FROM creative_jobs j JOIN threads t ON t.id=j.thread_id JOIN spaces s ON s.id=t.space_id JOIN creative_outputs g ON g.job=j.id JOIN media_links l ON l.thread_id=g.thread_id AND l.digest=g.digest AND l.name=g.name JOIN media_store.media_objects o ON l.digest=o.digest WHERE j.org=?1 AND s.id='today' AND s.org='' AND s.connected=1 AND t.archived=0 AND instr(lower(l.name),lower(?3))>0 AND (?4 IS NULL OR l.thread_id=?4) UNION ALL SELECT l.rowid,l.thread_id,l.digest,l.name,o.size,0 FROM threads t JOIN spaces s ON s.id=t.space_id JOIN media_links l ON l.thread_id=t.id JOIN media_store.media_objects o ON l.digest=o.digest WHERE ?5 AND s.id='today' AND s.org='' AND s.connected=1 AND t.archived=0 AND NOT EXISTS(SELECT 1 FROM creative_outputs g WHERE g.thread_id=l.thread_id AND g.name=l.name AND g.digest=l.digest) AND instr(lower(l.name),lower(?3))>0 AND (?4 IS NULL OR l.thread_id=?4) ORDER BY 1 DESC")).map_err(err)?;
    for row in st
        .query_map(
            params![org, bots, search, thread, org == EVERY_ORGANIZATION],
            |r| {
                Ok((
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, u32>(4)?,
                    r.get::<_, bool>(5)?,
                ))
            },
        )
        .map_err(err)?
    {
        let (thread, digest, name, bytes, generated) = row.map_err(err)?;
        if kind.is_some() && outputs::kind(std::path::Path::new(&name)) != kind
            || !matches!(
                outputs::kind(std::path::Path::new(&name)),
                Some("audio" | "image" | "video")
            )
        {
            continue;
        }
        add(
            &mut || json!({"thread":thread,"digest":digest,"name":name,"bytes":bytes,"category":if generated{"generated"}else{"attachment"}}),
        );
    }
    if thread.is_none() {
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
            for item in project_items.into_iter().filter(|v| {
                v.kind != "document"
                    && kind.is_none_or(|k| k == v.kind)
                    && v.name.to_lowercase().contains(&needle)
            }) {
                add(
                    &mut || json!({"name":item.name,"bytes":item.bytes,"digest":item.version,"source":{"project":project,"item":item},"category":"project"}),
                );
            }
        }
    }
    Ok(json!({"items":items,"total":total,"threads":threads,"unavailable":unavailable}))
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct CreativeThread {
    id: String,
    title: String,
    space: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct CreativeSource {
    project: String,
    item: super::outputs::Output,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct CreativeItem {
    name: String,
    bytes: u64,
    digest: String,
    category: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    source: Option<CreativeSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    thread: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct CreativeIndex {
    items: Vec<CreativeItem>,
    threads: Vec<CreativeThread>,
    total: usize,
    unavailable: Vec<String>,
}

#[tauri::command(async)]
pub fn creative_index(
    root: State<ProfileRoot>,
    organization: String,
    search: String,
    offset: u32,
    thread: Option<String>,
    kind: Option<String>,
) -> Result<CreativeIndex> {
    let reply = results(
        &root,
        &organization,
        &search,
        offset,
        thread.as_deref(),
        kind.as_deref(),
    )?;
    serde_json::from_value(reply).map_err(err)
}
#[cfg(test)]
mod tests;

#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Engines {
        #[serde(alias = "organization")]
        org: String,
    },
    Status {
        #[serde(alias = "organization")]
        org: String,
        #[serde(rename = "sessionId", alias = "thread")]
        thread_id: Option<String>,
    },
    Cancel {
        #[serde(alias = "organization")]
        org: String,
        id: String,
    },
    Retry {
        #[serde(alias = "organization")]
        org: String,
        id: String,
    },
    Acknowledge {
        #[serde(alias = "organization")]
        org: String,
        id: String,
    },
}
pub(crate) use status::handle;
pub(crate) fn draft(root: &ProfileRoot, input: Value) -> Result<Value> {
    queue::review(root, input, crate::clock::moment().timestamp())
}
pub(crate) fn engines(root: &ProfileRoot, org: &str) -> Result<Vec<Value>> {
    queue::engines(root, org)
}
pub(crate) fn enqueue(root: &ProfileRoot, org: &str, id: &str) -> Result<()> {
    queue::confirm(root, org, id, crate::clock::moment().timestamp())
}
pub(crate) fn check_draft(root: &ProfileRoot, org: &str, id: &str) -> Result<()> {
    queue::checked(root, org, id, crate::clock::moment().timestamp()).map(|_| ())
}
pub(crate) fn history(root: &ProfileRoot, org: &str) -> Result<Vec<Value>> {
    queue::list(root, org)
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct CreativeModelChoice {
    kind: String,
    models: Vec<String>,
    resolutions: Vec<String>,
    duration: Option<crate::artifacts::engine::Range>,
    references: usize,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreativeEngine {
    connector: String,
    revision: u64,
    name: String,
    requires_auth: bool,
    account: Option<String>,
    makes: Vec<CreativeModelChoice>,
    ratios: Vec<String>,
    paid: bool,
    own_server: bool,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct CreativeJob {
    id: String,
    #[serde(rename = "sessionId")]
    thread_id: String,
    state: String,
    created: i64,
    prompt: String,
    model: String,
    engine: String,
    saved: bool,
    title: String,
    org: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum CreativeReply {
    Engines(Vec<CreativeEngine>),
    Jobs(Vec<CreativeJob>),
    Changed,
}

#[tauri::command(async)]
pub fn creative_action(root: State<ProfileRoot>, request: Action) -> Result<CreativeReply> {
    serde_json::from_value(handle(&root, request)?).map_err(err)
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
                crate::clock::moment().timestamp(),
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
        "SELECT state FROM creative_jobs WHERE id=?1 AND org=?2 AND (?3 IS NULL OR thread_id=?3)",
        params![id, organization, thread],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}
