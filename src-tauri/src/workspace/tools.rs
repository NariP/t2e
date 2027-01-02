use crate::jobs::codemode_batch as batch;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
pub mod addon_drafts;
pub(super) mod approval;
mod ask_lead;
mod background;
mod bot_calls;
mod bot_consult;
mod bot_handoff;
mod bots;
mod briefing;
mod browser;
mod browser_control;
mod chrome;
mod code_graph;
pub mod connector_drafts;
mod connectors;
mod conversations;
mod deliverables;
mod deploy_reads;
mod deploy_writes;
mod external;
mod flow_calls;
mod git;
pub(crate) mod github_connection;
mod inbox;
mod inbox_manage;
mod inquiries;
mod journal;
pub(crate) mod login_code;
pub(super) mod memory;
mod mobile;
mod overlay;
mod panels;
mod pet;
mod polish;
pub use polish::call_with as polish_text_with;
mod previews;
pub mod projects;
mod reads;
mod releases;
mod review;
mod routines;
mod scripts;
mod settings;
mod skills;
mod storage;
mod swarm;
mod task_changes;
mod terminals;
#[cfg(test)]
#[path = "tools_tests.rs"]
mod tests;
mod tickets;
mod waits;
mod weather;
pub mod workflows;
mod write_paths;
pub(super) type Result<T> = std::result::Result<T, String>;
pub enum Effect<'a> {
    Drain(&'a str),
    Start {
        thread: &'a str,
        request: &'a str,
        text: &'a str,
        options: Box<super::Options>,
    },
    Routines,
    Workflows,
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
pub(super) use crate::err as error;
pub(super) struct Scope {
    pub space: String,
    pub name: String,
    pub org: String,
    pub project: bool,
}
fn scope(db: &Connection, thread: &str) -> Result<Scope> {
    db.query_row(
        "SELECT s.id,s.name,s.org,s.kind='project' FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=? AND s.connected=1",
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
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Declaration {
    pub name: String,
    pub description: String,
    #[serde(default, skip_serializing)]
    pub(crate) batch: batch::BatchPolicy,
    #[serde(default)]
    pub mutating: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub read_only_actions: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub bot_chat: bool,
}
static DECLARED: std::sync::LazyLock<Result<Vec<Declaration>>> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!("../../declarations/core-tools.json")).map_err(error)
});
pub fn declared() -> Result<&'static [Declaration]> {
    DECLARED.as_deref().map_err(Clone::clone)
}
pub fn available() -> Vec<&'static str> {
    declared()
        .unwrap_or_default()
        .iter()
        .map(|t| t.name.as_str())
        .collect()
}
pub fn is_available(name: &str) -> bool {
    declared()
        .unwrap_or_default()
        .iter()
        .any(|t| t.name == name)
}
pub const IN_BRIDGE: [&str; 5] = ["help", "wait", "task_result", "ui_catalog", "approval_plan"];
pub(crate) const OVERLAY_ACTIONS: &[&str] = &["desktop", "wait", "help"];

pub fn offered() -> Vec<&'static str> {
    let mut names = available();
    names.extend(IN_BRIDGE);
    names
}
fn codemode_batch(ctx: &Context, args: &Value) -> Result<Value> {
    let steps: Vec<batch::BatchStep> =
        serde_json::from_value(args["steps"].clone()).map_err(error)?;
    let read_only = Context {
        read_only: true,
        ..*ctx
    };
    let decision = batch::run_read_only_batch(
        &steps,
        batch::BatchLimits::default(),
        |name| {
            let safety = batch::classify_tool_safety(name);
            if safety == batch::ToolSafetyClass::ReadOnly && !is_available(name) {
                return batch::ToolSafetyClass::ApprovalRequired;
            }
            safety
        },
        |tool, input| {
            let result = call(&read_only, tool, input);
            if let Some(message) = result["error"].as_str() {
                return Err(message.to_owned());
            }
            Ok(result)
        },
    )?;
    serde_json::to_value(decision).map_err(error)
}

macro_rules! dispatch {
    ($ctx:ident, $scope:ident, $action:ident, $args:ident; $($($name:literal)|+ => $run:expr,)+) => {
        #[cfg(test)]
        const ROUTED: &[&str] = &[$($($name),+),+];
        fn route($ctx: &Context, $scope: &Scope, $action: &str, $args: &Value) -> Option<Result<Value>> {
            Some(match $action {
                $($($name)|+ => $run,)+
                _ => return None,
            })
        }
    };
}
dispatch! { ctx, scope, action, args;
    "codemode_batch" => codemode_batch(ctx, args),
    "code_map" | "symbol_impact" => code_graph::call(ctx, scope, action, args),
    "sessions" => conversations::sessions(ctx, scope, args),
    "message_search" => conversations::message_search(ctx,scope,args),
    "conversation_history" | "session_messages" => conversations::history(ctx, scope, args),
    "memory_list" => memory::memory_list(ctx, scope, args),
    "memory_save" => memory::memory_save(ctx, scope, args),
    "memory_delete" => memory::memory_delete(ctx, scope, args),
    "wait_for" => waits::wait_for(ctx, args),
    "journal_list" => super::model::journal::list_with_sources(ctx.db, || journal::list(ctx, scope, args)),
    "journal_save" => super::model::journal::save_with_source(ctx.db, args, || journal::save(ctx, scope, args)),
    "todo_update" => super::model::journal::save_with_source(ctx.db, args, || journal::update(ctx, scope, args)),
    "journal_delete" => journal::delete(ctx, scope, args),
    "background_tasks" => background::list(ctx),
    "background_run" => background::run(ctx, args),
    "background_stop" => background::stop(ctx, args),
    "bots" => bots::list(ctx, scope),
    "bot_consult" => bot_consult::call(ctx, scope, args),
    "bot_handoff" => bot_handoff::handoff(ctx, scope, args),
    "bot_run" => bot_calls::run_step(ctx, args),
    "task_changes" => task_changes::call(ctx, scope, args),
    "bot_log" => bot_calls::log(ctx, args),
    "bot_propose" | "bot_remember" | "bot_memory_reset" | "bot_suggest_change" | "bot_allow" | "bot_plan" | "bot_next" => bot_calls::call(ctx, action, args),
    "swarm_board" => swarm::call(ctx, scope, args),
    "ask_lead" => ask_lead::call(ctx, scope, args),
    "flows" | "flow_propose" | "flow_cancel" => flow_calls::call(ctx, action, args),
    "bot_stop" => bots::stop(ctx, args),
    "bot_settle" => bots::settle(ctx, args),
    "routines" => routines::list(ctx, scope, args),
    "routine_save" => routines::save(ctx, scope, args),
    "routine_set_timezone" => routines::set_timezone(ctx, scope, args),
    "routine_manage" => routines::manage(ctx, scope, args),
    "send_session" => conversations::send_session(ctx, scope, args),
    "settings" => settings::call(ctx, args),
    "script_list" => scripts::list(ctx.db, scope),
    "script_save" => scripts::save(ctx, scope, args),
    "script_run" => scripts::run(ctx, scope, args),
    "workflows" => workflows::list(ctx, scope, args),
    "workflow_save" => workflows::draft(ctx, scope, args),
    "workflow_run" => workflows::begin(ctx, scope, args),
    "workflow_control" => workflows::control(ctx, scope, args, false),
    "storage" => storage::call(ctx, args),
    "connector" => connectors::call(ctx, scope, args),
    "weather" => weather::forecast(args),
    "weather_places" => weather::places(args),
    "briefing" => briefing::read(ctx, scope, args),
    "connector_draft" => connector_drafts::call(ctx, scope, args),
    "addon_draft" => addon_drafts::call(ctx, scope, args),
    "artifact_share" => tickets::share(ctx, scope, args),
    "skills" => skills::call(ctx, scope, args),
    "git" => git::call(ctx, args),
    "run_evidence" => super::bridge::run_evidence::tool_read(ctx, args),
    "dev_servers" => crate::workspace::dev_servers::chat(ctx.root, ctx.thread, ctx.read_only, args),
    "generate" => tickets::generate(ctx, scope, args),
    "generation_status" => tickets::generations(ctx, scope, args),
    "session_manage" => tickets::manage(ctx, scope, args),
    "ticket" => tickets::read(ctx, args),
    "deployments" | "usage" | "system_status" | "notices" => reads::call(ctx, scope, action, args),
    "github_actions" | "cloud_builds" | "cloud_releases" => deploy_reads::call(ctx, scope, action, args),
    "inbox_reply" | "notice_rules" | "notification_sources" | "telegram_read" => inbox::call(ctx, scope, action, args),
    "open_panel" => panels::open(ctx, scope, args, crate::renderer::terminals::Terminals::shared()),
    "terminal" => terminals::call(ctx, scope, args),
    "session_inquiry" => inquiries::call(ctx, scope, args),
    "browser" => browser::call(ctx, scope, args),
    "github_connection" => github_connection::call(ctx,scope,args),
    "ask_secret" => login_code::call(ctx,scope,args),
    "browser_control" => browser_control::call(ctx, scope, args),
    "open_links" => chrome::open_links(ctx,scope,args),
    "chrome_profile" => chrome::call(ctx, scope, args),
    "mobile" => mobile::call(ctx, scope, args),
    "preview_share" => previews::call(ctx, scope, args),
    "project_outputs" => deliverables::call(ctx, scope, args),
    "mutual_review" => review::call(ctx, scope, args),
    "polish_text" => polish::call(ctx, args),
    "app_update" => releases::call(ctx, args),
    "desktop_pet" => pet::call(ctx, args),
    "overlay_settings" => overlay::call(ctx, args),
    "start_project" => projects::call(ctx, scope, args),
    "external_sessions" => external::call(ctx, scope, args),
    "inbox_mark" | "inbox_todo" => inbox_manage::call(ctx, scope, action, args),
    "desktop" => desktop(ctx, scope, args),
}
fn desktop(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if scope.space == super::model::OVERLAY_SPACE {
        let said = crate::command_bar::latest_requests(ctx.db, ctx.thread)?;
        let result = crate::agent_desktop::run_for(
            ctx.root,
            &scope.org,
            ctx.thread,
            ctx.read_only,
            args,
            Some(&said),
        );
        crate::command_bar::offer::observe(&scope.org, ctx.thread, &result);
        crate::command_bar::permission::observe(ctx.thread, &result);
        crate::command_bar::shortcuts::observe(ctx.thread, args, &result);
        return result;
    }
    crate::agent_desktop::run(ctx.root, &scope.org, ctx.thread, ctx.read_only, args)
        .map(with_permission_card)
}

const PERMISSION_CARD: &str = "```t2e-permission\n{\"permission\":\"accessibility\"}\n```";
const PERMISSION_CARD_INSTRUCTION: &str = "Put the card block in your reply exactly as given.\nThe user opens the Accessibility settings from the card.\nSay what you could not do.\nDo not retry until the user says the permission is on.";

fn with_permission_card(mut result: Value) -> Value {
    if crate::agent_desktop::permission_denied(&result) {
        result["card"] = json!(PERMISSION_CARD);
        result["instruction"] = json!(PERMISSION_CARD_INSTRUCTION);
    }
    result
}
pub fn call(ctx: &Context, action: &str, args: &Value) -> Value {
    let outcome = scope(ctx.db, ctx.thread).and_then(|scope| {
        if scope.space == super::model::OVERLAY_SPACE && !OVERLAY_ACTIONS.contains(&action) {
            return Err(format!(
                "{action} is not available in the Tii Overlay. Actions that work there: {}.",
                OVERLAY_ACTIONS.join(", ")
            ));
        }
        route(ctx, &scope, action, args).unwrap_or_else(|| {
            Err(format!(
                "{action} is not connected in t2e yet. Actions that work now: {}.",
                available().join(", ")
            ))
        })
    });
    outcome.unwrap_or_else(|message| json!({"error":message}))
}

#[cfg(test)]
#[path = "tools/login_code_tests.rs"]
pub(crate) mod login_code_tests;
