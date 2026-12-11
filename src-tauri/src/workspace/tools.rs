use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
pub mod addon_drafts;
mod background;
mod bot_calls;
mod bots;
mod briefing;
mod browser;
mod chrome;
pub mod connector_drafts;
mod connectors;
mod conversations;
mod deliverables;
mod deploy_reads;
mod deploy_writes;
mod external;
mod flow_calls;
mod git;
mod inbox;
mod inbox_manage;
mod inquiries;
mod journal;
mod memory;
mod migration;
mod mobile;
mod panels;
mod pet;
mod polish;
mod previews;
mod projects;
mod reads;
mod reconnect;
mod releases;
mod review;
mod routines;
mod scripts;
mod settings;
mod skills;
mod storage;
mod terminals;
#[cfg(test)]
#[path = "tools_tests.rs"]
mod tests;
mod tickets;
mod waits;
mod weather;
pub(super) type Result<T> = std::result::Result<T, String>;
pub const AVAILABLE: [&str; 79] = [
    "sessions",
    "conversation_history",
    "session_messages",
    "memory_list",
    "memory_save",
    "wait_for",
    "send_session",
    "routines",
    "routine_save",
    "journal_list",
    "journal_save",
    "todo_update",
    "journal_delete",
    "bots",
    "bot_run",
    "bot_stop",
    "background_tasks",
    "background_run",
    "background_stop",
    "bot_propose",
    "bot_remember",
    "bot_suggest_change",
    "bot_allow",
    "bot_plan",
    "bot_next",
    "flows",
    "flow_propose",
    "flow_cancel",
    "settings",
    "script_list",
    "script_save",
    "script_run",
    "storage",
    "desktop",
    "connector",
    "weather",
    "weather_places",
    "briefing",
    "connector_draft",
    "session_manage",
    "ticket",
    "deployments",
    "usage",
    "system_status",
    "notices",
    "open_panel",
    "terminal",
    "session_inquiry",
    "project_reconnect",
    "addon_draft",
    "artifact_share",
    "git",
    "dev_servers",
    "github_actions",
    "cloud_builds",
    "cloud_releases",
    "generate",
    "generation_status",
    "skills",
    "inbox_reply",
    "notice_rules",
    "notification_sources",
    "telegram_read",
    "memory_delete",
    "routine_manage",
    "browser",
    "chrome_profile",
    "mobile",
    "preview_share",
    "project_outputs",
    "mutual_review",
    "polish_text",
    "app_update",
    "desktop_pet",
    "migration",
    "start_project",
    "external_sessions",
    "inbox_mark",
    "inbox_todo",
];
pub enum Effect<'a> {
    Drain(&'a str),
    Start {
        thread: &'a str,
        request: &'a str,
        text: &'a str,
        options: super::Options,
    },
    Routines,
}
pub struct Context<'a> {
    pub db: &'a Connection,
    pub root: &'a std::path::Path,
    pub thread: &'a str,
    pub options: &'a super::Options,
    pub notify: &'a dyn Fn(Effect),
    pub read_only: bool,
}
pub(super) const TEXT_PAGE: usize = 4000;
pub(super) const SUMMARY: usize = 200;
pub(super) fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub(super) struct Scope {
    pub space: String,
    pub name: String,
    pub org: String,
    pub project: bool,
}
fn scope(db: &Connection, thread: &str) -> Result<Scope> {
    db.query_row(
        "SELECT s.id,s.name,s.org,s.kind='project' FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND s.connected=1",
        [thread],
        |r| {
            Ok(Scope {
                space: r.get(0)?,
                name: r.get(1)?,
                org: r.get(2)?,
                project: r.get(3)?,
            })
        },
    )
    .optional()
    .map_err(error)?
    .ok_or_else(|| "This conversation is no longer available.".into())
}
pub(super) fn number(args: &Value, key: &str, default: i64, max: i64) -> i64 {
    args[key].as_i64().unwrap_or(default).clamp(0, max)
}
pub(super) fn word(args: &Value, key: &str) -> String {
    args[key].as_str().unwrap_or("").trim().to_lowercase()
}
pub(crate) fn validate_org(root: &std::path::Path, org: &str) -> Result<()> {
    let org = org.trim();
    if org.is_empty() || org.eq_ignore_ascii_case("all") {
        return Err("Choose a valid organization ID (not \"all\").".into());
    }
    if let Ok(Some(doc)) = crate::profile::ProfileRoot(root.to_path_buf()).read("organizations") {
        if let Some(orgs) = doc["organizations"].as_array() {
            if !orgs.is_empty() && !orgs.iter().any(|o| o["id"].as_str() == Some(org)) {
                return Err(format!("Unknown organization: {org}."));
            }
        }
    }
    crate::today::dialogue::privacy(root, org)?;
    Ok(())
}
pub(super) fn organization(root: &std::path::Path, scope: &Scope, args: &Value) -> Result<String> {
    let requested = args["org"]
        .as_str()
        .map(str::trim)
        .filter(|o| !o.is_empty());
    if !scope.org.is_empty() {
        if let Some(req) = requested {
            if req != scope.org {
                return Err("This conversation is scoped to its own organization.".into());
            }
        }
        crate::today::dialogue::privacy(root, &scope.org)?;
        return Ok(scope.org.clone());
    }
    let org = requested.ok_or("Choose the account tag (org) for this request.")?;
    validate_org(root, org)?;
    Ok(org.to_owned())
}
pub(super) fn page(offset: i64, shown: usize, total: i64) -> Value {
    let next = offset + shown as i64;
    if next < total {
        json!(next)
    } else {
        Value::Null
    }
}
pub fn script_context(db: &Connection, thread: &str) -> Result<String> {
    scripts::context(db, &scope(db, thread)?)
}
#[derive(serde::Deserialize, serde::Serialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Declaration {
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub mutating: bool,
}
pub fn declared() -> Result<Vec<Declaration>> {
    serde_json::from_str(include_str!("../../declarations/core-tools.json")).map_err(error)
}
const IN_BRIDGE: [&str; 4] = ["help", "wait", "task_result", "ui_catalog"];
pub fn offered() -> Vec<&'static str> {
    AVAILABLE.iter().chain(IN_BRIDGE.iter()).copied().collect()
}
pub fn call(ctx: &Context, action: &str, args: &Value) -> Value {
    let (db, thread) = (ctx.db, ctx.thread);
    let outcome = scope(db, thread).and_then(|scope| match action {
        "sessions" => conversations::sessions(db, &scope, args),
        "conversation_history" | "session_messages" => {
            conversations::history(db, &scope, thread, args)
        }
        "memory_list" => memory::memory_list(db, &scope, args),
        "memory_save" => memory::memory_save(ctx, &scope, args),
        "memory_delete" => memory::memory_delete(ctx, &scope, args),
        "wait_for" => waits::wait_for(ctx, args),
        "journal_list" => journal::list(ctx, &scope, args),
        "journal_save" => journal::save(ctx, &scope, args),
        "todo_update" => journal::update(ctx, &scope, args),
        "journal_delete" => journal::delete(ctx, &scope, args),
        "background_tasks" => background::list(ctx),
        "background_run" => background::run(ctx, args),
        "background_stop" => background::stop(ctx, args),
        "bots" => bots::list(ctx, &scope),
        "bot_run" => bot_calls::run_step(ctx, args),
        "bot_propose" | "bot_remember" | "bot_suggest_change" | "bot_allow" | "bot_plan"
        | "bot_next" => bot_calls::call(ctx, action, args),
        "flows" | "flow_propose" | "flow_cancel" => flow_calls::call(ctx, action, args),
        "bot_stop" => bots::stop(ctx, args),
        "routines" => routines::list(ctx, &scope),
        "routine_save" => routines::save(ctx, &scope, args),
        "routine_manage" => routines::manage(ctx, &scope, args),
        "send_session" => conversations::send_session(ctx, &scope, args),
        "settings" => settings::call(ctx, args),
        "script_list" => scripts::list(db, &scope),
        "script_save" => scripts::save(ctx, &scope, args),
        "script_run" => scripts::run(ctx, &scope, args),
        "storage" => storage::call(ctx, args),
        "connector" => connectors::call(ctx, &scope, args),
        "weather" => weather::forecast(args),
        "weather_places" => weather::places(args),
        "briefing" => briefing::read(ctx, &scope, args),
        "connector_draft" => connector_drafts::call(ctx, &scope, args),
        "addon_draft" => addon_drafts::call(ctx, &scope, args),
        "artifact_share" => tickets::share(ctx, &scope, args),
        "skills" => skills::call(ctx, &scope, args),
        "git" => git::call(ctx, args),
        "dev_servers" => crate::workspace::dev_servers::chat(ctx.root, thread, ctx.read_only, args),
        "generate" => tickets::generate(ctx, &scope, args),
        "generation_status" => tickets::generations(ctx, &scope, args),
        "session_manage" => tickets::manage(ctx, &scope, args),
        "ticket" => tickets::read(ctx, args),
        "deployments" | "usage" | "system_status" | "notices" => {
            reads::call(ctx, &scope, action, args)
        }
        "github_actions" | "cloud_builds" | "cloud_releases" => {
            deploy_reads::call(ctx, &scope, action, args)
        }
        "inbox_reply" | "notice_rules" | "notification_sources" | "telegram_read" => {
            inbox::call(ctx, &scope, action, args)
        }
        "open_panel" => panels::open(
            ctx,
            &scope,
            args,
            crate::renderer::terminals::Terminals::shared(),
        ),
        "terminal" => terminals::call(ctx, &scope, args),
        "session_inquiry" => inquiries::call(ctx, &scope, args),
        "project_reconnect" => reconnect::call(ctx, &scope, args),
        "browser" => browser::call(ctx, &scope, args),
        "chrome_profile" => chrome::call(ctx, &scope, args),
        "mobile" => mobile::call(ctx, &scope, args),
        "preview_share" => previews::call(ctx, &scope, args),
        "project_outputs" => deliverables::call(ctx, &scope, args),
        "mutual_review" => review::call(ctx, &scope, args),
        "polish_text" => polish::call(ctx, &scope, args),
        "app_update" => releases::call(ctx, args),
        "desktop_pet" => pet::call(ctx, args),
        "migration" => migration::call(ctx, args),
        "start_project" => projects::call(ctx, &scope, args),
        "external_sessions" => external::call(ctx, &scope, args),
        "inbox_mark" | "inbox_todo" => inbox_manage::call(ctx, &scope, action, args),
        "desktop" => crate::agent_desktop::run(ctx.root, &scope.org, thread, ctx.read_only, args),
        _ => Err(format!(
            "{action} is not connected in t2e yet. Actions that work now: {}.",
            AVAILABLE.join(", ")
        )),
    });
    outcome.unwrap_or_else(|message| json!({"error":message}))
}
