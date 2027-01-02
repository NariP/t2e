use super::{error, Context, Result, Scope};
use crate::chrome::engine;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use t2e_chrome_host as host;

const READS: [&str; 10] = [
    "status",
    "capabilities",
    "tabs",
    "snapshot",
    "find",
    "inspect",
    "read",
    "screen",
    "publication_status",
    "skills",
];
const WRITES: [&str; 12] = [
    "open",
    "reopen",
    "reload",
    "navigate",
    "execute",
    "upload",
    "evaluate",
    "publish",
    "forget_skill",
    "close",
    "finish_tab",
    "close_group",
];
const HOUSEKEEPING: [&str; 2] = ["finish_session", "learning_flush"];

pub(super) trait Controller {
    fn session(
        &self,
        root: &Path,
        org: &str,
        profile: Option<&str>,
        group: (&str, &str),
    ) -> Result<(String, String)>;
    fn request(&self, kind: &str) -> Result<Value>;
    fn run(&self, org: &str, request: &Value) -> Result<Value>;
    fn flush(&self, org: &str, request: &Value) -> Result<Value>;
}

#[derive(Default)]
struct LiveController(std::cell::RefCell<Option<host::Session>>);
impl Controller for LiveController {
    fn session(
        &self,
        root: &Path,
        org: &str,
        profile: Option<&str>,
        group: (&str, &str),
    ) -> Result<(String, String)> {
        let session = host::session(root, org, profile, group, Duration::from_secs(35))?;
        let found = (session.endpoint()?, session.profile().to_owned());
        self.0.replace(Some(session));
        Ok(found)
    }
    fn request(&self, kind: &str) -> Result<Value> {
        let session = self.0.borrow();
        session
            .as_ref()
            .ok_or("Chrome is not connected.")?
            .request(kind)
    }
    fn run(&self, org: &str, request: &Value) -> Result<Value> {
        engine::run(org, request)
    }
    fn flush(&self, org: &str, request: &Value) -> Result<Value> {
        engine::flush(org, request)
    }
}

fn folder(ctx: &Context, scope: &Scope) -> Result<PathBuf> {
    if !scope.project {
        return Ok(ctx.root.join("agent-home").join(ctx.thread));
    }
    let source: Option<String> = ctx
        .db
        .query_row("SELECT path FROM spaces WHERE id=?", [&scope.space], |r| {
            r.get(0)
        })
        .map_err(error)?;
    crate::organizations::project_git::run_directory(ctx.db, ctx.thread, source)?
        .map(PathBuf::from)
        .ok_or_else(|| "Connect this project folder first.".into())
}

fn uploads(root: &Path, args: &Value) -> Result<Vec<String>> {
    let root = root
        .canonicalize()
        .map_err(|_| "Could not check the project folder.")?;
    let files = args["files"]
        .as_array()
        .filter(|files| (1..=20).contains(&files.len()))
        .ok_or("Give 1 to 20 project files to upload.")?;
    let mut found: Vec<String> = Vec::new();
    for file in files {
        let name = file.as_str().ok_or("Give each file path as text.")?;
        let path = root
            .join(name)
            .canonicalize()
            .map_err(|_| "The file to upload was not found.")?;
        let inside = path
            .strip_prefix(&root)
            .map_err(|_| "Only regular files inside the current project can be uploaded.")?;
        if !path.is_file() {
            return Err("Only regular files inside the current project can be uploaded.".into());
        }
        if inside
            .components()
            .any(|part| part.as_os_str().to_string_lossy().starts_with('.'))
        {
            return Err("Hidden files and settings folders can't be uploaded.".into());
        }
        let path = path
            .to_str()
            .ok_or("This file name isn't supported.")?
            .to_owned();
        if found.contains(&path) {
            return Err("The same file was given twice.".into());
        }
        found.push(path);
    }
    Ok(found)
}

fn sends_files(action: &str, args: &Value) -> bool {
    action == "upload"
        || args["steps"].as_array().is_some_and(|steps| {
            steps
                .iter()
                .any(|step| matches!(step["op"].as_str(), Some("upload" | "choose_files")))
        })
}

fn lookup(value: &mut Value) {
    let page = &value["page"];
    let found = &page["lookup"];
    if !found.is_object() {
        return;
    }
    let reason = if page["securityChallenge"]["requiresUser"] == true {
        Some("security_challenge")
    } else if found["truncated"] == true {
        Some("search_truncated_use_scope")
    } else if found["candidates"].as_array().is_none_or(Vec::is_empty) {
        Some("no_candidates")
    } else if found["method"] != "exact" {
        Some("inspect_candidates_or_narrow_query")
    } else {
        None
    };
    let found = &mut value["page"]["lookup"];
    found["executed"] = json!(false);
    found["requiresVerification"] = json!(true);
    found["fallback"] = json!(reason.is_some());
    if let Some(reason) = reason {
        found["selected"] = Value::Null;
        found["reason"] = json!(reason);
    }
}

fn private_fields(ctx: &Context, org: &str, profile: &str, args: &Value, value: &mut Value) {
    let Some(page) = value.as_object_mut() else {
        return;
    };
    let Some(found) = page.remove("privateFields") else {
        return;
    };
    let tab = [&page["targetId"], &args["tabId"]]
        .into_iter()
        .find(|id| !id.is_null())
        .cloned();
    let Some(tab) = tab else {
        return;
    };
    let target = json!({"kind":"chrome","tabId":tab,"profileId":profile});
    if let Some(advice) = super::login_code::advise(ctx, org, target, &found) {
        page.insert("privateFields".into(), advice);
    }
}

fn completed(args: &Value) -> bool {
    let outcome = &args["outcome"];
    outcome["status"] == "completed"
        && outcome["remaining"].as_array().is_some_and(Vec::is_empty)
        && outcome["evidence"]
            .as_array()
            .is_some_and(|rows| !rows.is_empty())
}

pub(super) fn call(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    call_with(ctx, scope, args, &LiveController::default())
}

pub(super) fn call_with(
    ctx: &Context,
    scope: &Scope,
    args: &Value,
    control: &dyn Controller,
) -> Result<Value> {
    let org = super::organization(ctx.root, scope, args)?;
    let action = match super::word(args, "action") {
        word if word.is_empty() => "status".to_owned(),
        word => word,
    };
    let reads = READS.contains(&action.as_str());
    if !reads && !WRITES.contains(&action.as_str()) && !HOUSEKEEPING.contains(&action.as_str()) {
        return Err(format!(
            "Choose action {} or {}.",
            READS.join(", "),
            WRITES.join(", ")
        ));
    }
    if ctx.read_only && WRITES.contains(&action.as_str()) {
        return Err("This chat is read-only; it cannot operate Chrome.".into());
    }
    let paired = host::profiles(ctx.root, &org, host::now())?
        .iter()
        .any(|profile| profile["status"] == "paired");
    if action == "capabilities" {
        return Ok(json!({
            "org": org,
            "paired": paired,
            "reads": READS,
            "writes": WRITES,
            "focus": "background",
            "remoteDebugging": false,
        }));
    }
    if action == "status" && !paired {
        return Ok(json!({
            "org": org,
            "status": "unpaired",
            "panelHint": "open_panel:{panel:\"chrome\"}",
        }));
    }
    let (sid, title) = crate::chrome::conversation_group(ctx.root, &org, ctx.thread)?;
    let data = ctx.root.join("chrome").join("control");
    let mut given = args.clone();
    if let Some(fields) = given.as_object_mut() {
        fields.remove("org");
        fields.remove("profileId");
        fields.insert("action".into(), json!(action));
    }
    if action == "learning_flush" {
        let request =
            json!({"org":org,"sid":sid,"args":given,"browserSkillsRoot":data.join("procedures")});
        return Ok(json!({"org":org,"value":control.flush(&org, &request)?}));
    }
    if action == "finish_session" && !completed(args) {
        return Err("Clean up the tabs only after finishing with no remaining work.".into());
    }
    let files = if sends_files(&action, args) {
        Some(uploads(&folder(ctx, scope)?, args)?)
    } else {
        None
    };
    let profile = args["profileId"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let (endpoint, profile) = control.session(ctx.root, &org, profile, (&sid, &title))?;
    let kind = match action.as_str() {
        "status" => Some("status"),
        "finish_session" => Some("finish"),
        "close_group" => Some("closeGroup"),
        _ => None,
    };
    if let Some(kind) = kind {
        return Ok(json!({"org":org,"profileId":profile,"value":control.request(kind)?}));
    }
    let mut request = json!({
        "endpoint": endpoint,
        "browserContextId": "default",
        "extensionTransport": true,
        "observationProtocol": 2,
        "sid": sid,
        "org": org,
        "readonly": ctx.read_only,
        "args": given,
        "publicationRoot": data.join("publications"),
        "browserSkillsRoot": data.join("procedures"),
        "workTabsRoot": data.join("tabs"),
        "skillContextId": profile,
    });
    if let Some(files) = files {
        request["uploadFiles"] = json!(files);
    }
    let mut value = control.run(&org, &request)?;
    if action == "find" {
        lookup(&mut value);
    }
    private_fields(ctx, &org, &profile, args, &mut value);
    let image = value.as_object_mut().and_then(|page| page.remove("image"));
    let mut result = json!({"org":org,"profileId":profile,"value":value});
    if let Some(image) = image {
        result["image"] = image;
    }
    Ok(result)
}

#[cfg(test)]
#[path = "browser_control_tests.rs"]
mod tests;
