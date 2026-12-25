use crate::agent_desktop::letters;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

const KEPT: i64 = 200;
const READS: &[&str] = &["", "status", "list_apps", "list_windows", "snapshot", "get"];

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Opened {
    Path(String),
    App(String),
}

impl Opened {
    fn stored(&self) -> (&'static str, &str) {
        match self {
            Self::Path(path) => ("open", path),
            Self::App(app) => ("launch", app),
        }
    }

    fn restored(action: &str, target: String) -> Option<Self> {
        match action {
            "open" => Some(Self::Path(target)),
            "launch" => Some(Self::App(target)),
            _ => None,
        }
    }

    pub(super) fn call(&self) -> Value {
        match self {
            Self::Path(path) => json!({"action":"open","path":path}),
            Self::App(app) => json!({"action":"launch","app":app}),
        }
    }

    pub(super) fn label(&self) -> String {
        match self {
            Self::Path(path) => Path::new(path)
                .file_name()
                .map_or_else(|| path.clone(), |name| name.to_string_lossy().into_owned()),
            Self::App(app) => app.clone(),
        }
    }
}

impl Opened {
    fn lasts(&self, request: &str, home: &Path) -> bool {
        let Self::Path(target) = self else {
            return true;
        };
        let path = Path::new(target);
        let is_app = path.extension().is_some_and(|ext| ext == "app");
        let is_home_folder = path.parent() == Some(home) && path.extension().is_none();
        if !path.is_absolute() || is_app || is_home_folder {
            return true;
        }
        let request = letters(request);
        [path.file_stem(), path.file_name()]
            .into_iter()
            .flatten()
            .map(|name| letters(&name.to_string_lossy()))
            .any(|name| name.chars().count() > 1 && request.contains(&name))
    }
}

fn home() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default()
}

enum Seen {
    Nothing,
    Opened(Opened),
    Other,
}

fn seen(args: &Value, result: &Result<Value, String>) -> Seen {
    let action = args["action"].as_str().unwrap_or("");
    if READS.contains(&action) {
        return Seen::Nothing;
    }
    let done = result.as_ref().ok().filter(|value| value["ok"] == true);
    if done.is_some_and(|value| value["runsCode"] == true || value["waiting"].is_string()) {
        return Seen::Other;
    }
    match (action, done) {
        ("find", done) => done
            .and_then(|value| value["opened"].as_str())
            .filter(|_| args["reveal"] != true)
            .map_or(Seen::Nothing, |path| {
                Seen::Opened(Opened::Path(path.into()))
            }),
        ("open", Some(value)) if value["revealed"] != true => value["opened"]
            .as_str()
            .map_or(Seen::Other, |path| Seen::Opened(Opened::Path(path.into()))),
        ("launch", Some(_)) => args["app"]
            .as_str()
            .map_or(Seen::Other, |app| Seen::Opened(Opened::App(app.into()))),
        ("open" | "launch", None) => Seen::Nothing,
        _ => Seen::Other,
    }
}

pub(super) fn opened_by(args: &Value, result: &Result<Value, String>) -> Option<Opened> {
    match seen(args, result) {
        Seen::Opened(opened) => Some(opened),
        Seen::Nothing | Seen::Other => None,
    }
}

struct Trace {
    session: String,
    request: String,
    text: String,
    opened: Vec<Opened>,
    other: bool,
}

#[derive(Default)]
pub(super) struct Tracker(Option<Trace>);

impl Tracker {
    pub(super) fn begin(&mut self, session: &str, request: &str, text: &str) {
        self.0 = Some(Trace {
            session: session.into(),
            request: request.into(),
            text: text.into(),
            opened: Vec::new(),
            other: false,
        });
    }

    fn current(&mut self, session: &str) -> Option<&mut Trace> {
        self.0.as_mut().filter(|trace| trace.session == session)
    }

    pub(super) fn spoil(&mut self, session: &str) {
        if let Some(trace) = self.current(session) {
            trace.other = true;
        }
    }

    pub(super) fn observe(&mut self, session: &str, args: &Value, result: &Result<Value, String>) {
        let Some(trace) = self.current(session) else {
            return;
        };
        match seen(args, result) {
            Seen::Nothing => {}
            Seen::Opened(opened) => trace.opened.push(opened),
            Seen::Other => trace.other = true,
        }
    }

    pub(super) fn finished(
        &mut self,
        session: &str,
        request: &str,
    ) -> Option<(String, Option<Opened>)> {
        let is_wanted = self
            .0
            .as_ref()
            .is_some_and(|trace| trace.session == session && trace.request == request);
        let done = is_wanted.then(|| self.0.take()).flatten()?;
        let only = (done.opened.len() == 1 && !done.other).then(|| done.opened[0].clone());
        Some((done.text, only))
    }
}

static TRACE: Mutex<Tracker> = Mutex::new(Tracker(None));

pub(super) fn begin(session: &str, request: &str, text: &str) {
    if let Ok(mut trace) = TRACE.lock() {
        trace.begin(session, request, text);
    }
}

pub(super) fn spoil(session: &str) {
    if let Ok(mut trace) = TRACE.lock() {
        trace.spoil(session);
    }
}

pub(crate) fn observe(session: &str, args: &Value, result: &Result<Value, String>) {
    if let Ok(mut trace) = TRACE.lock() {
        trace.observe(session, args, result);
    }
}

pub(super) fn settle(
    db: &Connection,
    session: &str,
    request: &str,
    succeeded: bool,
    now: i64,
) -> Result<(), String> {
    let done = TRACE
        .lock()
        .ok()
        .and_then(|mut trace| trace.finished(session, request));
    match done {
        Some((text, Some(opened))) if succeeded => remember(db, &text, &opened, now),
        _ => Ok(()),
    }
}

pub(super) fn key(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn spaceless(text: &str) -> String {
    text.split_whitespace().collect::<String>().to_lowercase()
}

pub(crate) fn remember(
    db: &Connection,
    text: &str,
    opened: &Opened,
    now: i64,
) -> Result<(), String> {
    if !opened.lasts(text, &home()) {
        return forget(db, Some(text)).map(|_| ());
    }
    let (action, target) = opened.stored();
    let renewed = db
        .execute(
            "UPDATE overlay_shortcuts SET action=?2,target=?3,used_at=?4 WHERE replace(request,' ','')=?1",
            params![spaceless(text), action, target, now],
        )
        .map_err(crate::err)?;
    if renewed == 0 {
        db.execute(
            "INSERT INTO overlay_shortcuts(request,action,target,uses,used_at,created_at) VALUES(?1,?2,?3,0,?4,?4)",
            params![key(text), action, target, now],
        )
        .map_err(crate::err)?;
    }
    db.execute(
        "DELETE FROM overlay_shortcuts WHERE request NOT IN (SELECT request FROM overlay_shortcuts ORDER BY used_at DESC,request LIMIT ?)",
        [KEPT],
    )
    .map_err(crate::err)?;
    Ok(())
}

pub(super) fn recall(db: &Connection, text: &str) -> Result<Option<Opened>, String> {
    let row: Option<(String, String)> = db
        .query_row(
            "SELECT action,target FROM overlay_shortcuts WHERE replace(request,' ','')=?",
            [spaceless(text)],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(crate::err)?;
    let opened = row.and_then(|(action, target)| Opened::restored(&action, target));
    if opened
        .as_ref()
        .is_some_and(|opened| !opened.lasts(text, &home()))
    {
        forget(db, Some(text))?;
        return Ok(None);
    }
    Ok(opened)
}

pub(super) fn used(db: &Connection, text: &str, now: i64) -> Result<(), String> {
    db.execute(
        "UPDATE overlay_shortcuts SET uses=uses+1,used_at=? WHERE replace(request,' ','')=?",
        params![now, spaceless(text)],
    )
    .map_err(crate::err)?;
    Ok(())
}

pub(crate) fn forget(db: &Connection, text: Option<&str>) -> Result<usize, String> {
    match text {
        Some(text) => db.execute(
            "DELETE FROM overlay_shortcuts WHERE replace(request,' ','')=?",
            [spaceless(text)],
        ),
        None => db.execute("DELETE FROM overlay_shortcuts", []),
    }
    .map_err(crate::err)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Remembered {
    request: String,
    name: String,
    target: String,
    opens_app: bool,
    uses: i64,
    used_at: i64,
}

pub(crate) fn list(db: &Connection) -> Result<Vec<Remembered>, String> {
    let mut rows = db
        .prepare("SELECT request,action,target,uses,used_at FROM overlay_shortcuts ORDER BY used_at DESC,request")
        .map_err(crate::err)?;
    let found = rows
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get(3)?,
                r.get(4)?,
            ))
        })
        .map_err(crate::err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(crate::err)?;
    Ok(found
        .into_iter()
        .filter_map(|(request, action, target, uses, used_at)| {
            let opened = Opened::restored(&action, target.clone())?;
            Some(Remembered {
                request,
                name: opened.label(),
                target,
                opens_app: matches!(opened, Opened::App(_)),
                uses,
                used_at,
            })
        })
        .collect())
}

#[cfg(test)]
#[path = "shortcuts_tests.rs"]
mod tests;
