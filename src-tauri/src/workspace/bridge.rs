use super::{
    model::decisions::{self, Opening, Settlement},
    transitions::immediate,
};
use crate::{onboarding::RunnerId, usage::context::Meter};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

#[path = "run_evidence.rs"]
pub(in crate::workspace) mod run_evidence;
#[path = "run_report.rs"]
pub(in crate::workspace) mod run_report;

const LAST_EVENTS: Duration = Duration::from_secs(5);
#[cfg(test)]
thread_local! {
    static LAST_EVENTS_ARE_OVER_IN_THIS_TEST: std::cell::RefCell<Option<Box<dyn Fn() -> bool>>> =
        const { std::cell::RefCell::new(None) };
}
fn last_events_are_over(exited: Instant) -> bool {
    #[cfg(test)]
    if let Some(over) = LAST_EVENTS_ARE_OVER_IN_THIS_TEST
        .with_borrow(|answer| answer.as_ref().map(|answer| answer()))
    {
        return over;
    }
    exited.elapsed() >= LAST_EVENTS
}
const LINE_CAP: u64 = 8 * 1024 * 1024;
const REPLY_CAP: usize = 100_000;

pub type Section = (&'static str, String);

pub struct Agent {
    pub message: String,
    pub preface: String,
    pub memory: Vec<Section>,
    pub history: String,
    pub permission: String,
    pub org: String,
    pub bot: bool,
    pub allow: Vec<String>,
    pub read_only: bool,
    pub overlay: bool,
    pub all_organizations: bool,
    pub task: String,
}

pub struct Finished {
    pub reply: String,
    pub meter: Meter,
}

type Input = Arc<Mutex<ChildStdin>>;
fn live() -> &'static Mutex<HashMap<String, Input>> {
    static LIVE: OnceLock<Mutex<HashMap<String, Input>>> = OnceLock::new();
    LIVE.get_or_init(Default::default)
}
fn send(input: &Input, value: &Value) -> Result<(), String> {
    let mut pipe = input.lock().map_err(|_| "Runner connection closed.")?;
    writeln!(pipe, "{value}")
        .and_then(|_| pipe.flush())
        .map_err(|_| "Runner connection closed.".to_owned())
}

pub fn bundle<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    use tauri::Manager;
    let path = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("agent-bridge/agent-bridge.mjs");
    if path.is_file() {
        Ok(path)
    } else {
        Err("The agent bridge is missing. Rebuild the app.".into())
    }
}

pub fn command(bundle: &Path, root: &Path) -> Result<Command, String> {
    let node = crate::onboarding::find_program("node", &[])?;
    let mut cmd = Command::new(node);
    cmd.arg(bundle);
    cmd.env("T2E_BRIDGE_ORGS", organizations(root).to_string());
    Ok(cmd)
}

pub fn route_git(
    cmd: &mut Command,
    root: &Path,
    thread: &str,
    secret: crate::organizations::git_routing::Secret,
    base: crate::organizations::git_routing::Base,
) -> Result<Option<crate::organizations::git_routing::Routing>, String> {
    let routing = crate::organizations::git_routing::prepare(root, thread, secret, base)?;
    if let Some(routing) = &routing {
        routing.apply(cmd);
    }
    Ok(routing)
}

fn hidden_organizations(root: &Path) -> Vec<String> {
    crate::profile::ProfileRoot(root.to_path_buf())
        .read("preferences")
        .ok()
        .flatten()
        .as_ref()
        .filter(|p| p["privacy"]["enabled"] == true)
        .and_then(|p| p["privacy"]["organizations"].as_array())
        .map(|rows| {
            rows.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

pub(super) fn organizations(root: &Path) -> Value {
    let hidden = hidden_organizations(root);
    let stored = std::fs::File::open(root.join("settings/organizations.json"))
        .ok()
        .and_then(|file| serde_json::from_reader::<_, Value>(file).ok());
    let rows = stored
        .as_ref()
        .and_then(|v| v["organizations"].as_array())
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    let id = row["id"].as_str()?;
                    if hidden.iter().any(|h| h == id) {
                        return None;
                    }
                    Some(json!({"id":id,"name":row["name"].as_str().unwrap_or(id),"personal":row["personal"]==true}))
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Value::Array(rows)
}

fn mode(permission: &str) -> &'static str {
    match permission {
        "allow" => "bypass",
        "ask" => "ask",
        _ => "guarded",
    }
}

pub fn resume(
    db: &Connection,
    thread: &str,
    runner: RunnerId,
    profile_id: &str,
) -> Result<Option<String>, String> {
    db.query_row(
        "SELECT remote FROM thread_sessions WHERE thread_id=? AND runner=? AND profile_id=?",
        params![thread, name(runner), profile_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}
fn name(runner: RunnerId) -> &'static str {
    runner.name()
}

pub struct Request<'a> {
    pub root: &'a Path,
    pub thread: &'a str,
    pub request: &'a str,
    pub runner: RunnerId,
    pub model: &'a str,
    pub effort: Option<&'a str>,
    pub cwd: &'a Path,
    pub agent: &'a Agent,
    pub attachments: Vec<Value>,
    pub options: &'a super::Options,
    pub notify: &'a dyn Fn(super::tools::Effect),
}

fn label(section: &str) -> &'static str {
    match section {
        "bot_rules" => "Bot delegation rules",
        "bot_soul" => "Role and work context",
        "bot_tasks" => "Bot tasks",
        "bot_log" => "Work log",
        "workspace_memory" => "Saved memory",
        "pinned_notes" => "Pinned notes",
        "scripts" => "Scripts",
        "scope" => "Workspace",
        "feedback" => "Answer feedback",
        _ => "Open items",
    }
}

const OPEN_ITEMS: usize = 10;
pub(crate) fn item_lines(items: impl Iterator<Item = (String, String)>, hint: &str) -> String {
    let mut items = items.peekable();
    let mut lines: Vec<String> = items
        .by_ref()
        .take(OPEN_ITEMS)
        .map(|(title, detail)| {
            let title: String = title.chars().take(80).collect();
            format!("- {title} ({detail})")
        })
        .collect();
    let more = items.count();
    if more > 0 {
        lines.push(format!("- {more} more; {hint}"));
    }
    lines.join("\n")
}

fn open_items(
    items: &[crate::today::open_threads::OpenThreadItem],
    project: Option<&str>,
) -> String {
    let visible = items.iter().filter(|i| {
        project.is_none() || i.project_id.is_none() || i.project_id.as_deref() == project
    });
    item_lines(
        visible.map(|i| {
            let detail = match &i.due_at {
                Some(due) => format!("due {due}, {}", i.source_ref),
                None => i.source_ref.clone(),
            };
            (i.title.clone(), detail)
        }),
        "read them with journal_list or notices.",
    )
}

fn visible_open(
    db: &Connection,
    request: &Request,
) -> Result<Vec<crate::today::open_threads::OpenThreadItem>, String> {
    let org = &request.agent.org;
    let hidden = hidden_organizations(request.root);
    let outside_work = request.agent.overlay;
    if outside_work
        || hidden.contains(org)
        || crate::today::bots::task_bot(db, request.thread)?.is_some()
    {
        return Ok(vec![]);
    }
    let project: Option<String> = db
        .query_row(
            "SELECT s.id FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=? AND s.kind='project'",
            [request.thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let items = crate::today::open_threads::list(db, org, &hidden)?;
    Ok(items
        .into_iter()
        .filter(|i| project.is_none() || i.project_id.is_none() || i.project_id == project)
        .collect())
}

fn open_threads(db: &Connection, request: &Request) -> Result<Section, String> {
    Ok((
        "open_threads",
        open_items(&visible_open(db, request)?, None),
    ))
}

const REFETCHABLE: [(&str, &str); 1] = [("scripts", "script_list")];

#[derive(Default)]
struct ContextUpdate {
    text: Option<String>,
    digests: Vec<(&'static str, String)>,
    reset: bool,
    helped: bool,
    notice: Option<i64>,
}

impl ContextUpdate {
    fn received(
        &mut self,
        db: &Connection,
        request: &Request,
        history: bool,
    ) -> Result<(), String> {
        if !history && self.notice.is_none() && self.digests.is_empty() && !self.reset {
            return Ok(());
        }
        let tx = super::model::completion_transaction(db, super::model::Saving::ContextReceipt)?;
        self.apply(&tx, request, history)?;
        tx.commit().map_err(|e| e.to_string())
    }

    fn apply(&mut self, tx: &Connection, request: &Request, history: bool) -> Result<(), String> {
        if history {
            tx.execute(
                "UPDATE threads SET handoff=0,compacted=0 WHERE id=?",
                [request.thread],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(through) = self.notice.take() {
            super::model::relay::received(tx, request.thread, through)?;
        }
        if std::mem::take(&mut self.reset) {
            let earlier = if self.helped {
                "DELETE FROM thread_context_sections WHERE thread_id=? AND section NOT LIKE 'help:%'"
            } else {
                "DELETE FROM thread_context_sections WHERE thread_id=?"
            };
            tx.execute(earlier, [request.thread])
                .map_err(|e| e.to_string())?;
        }
        for (section, digest) in self.digests.drain(..) {
            tx.execute("INSERT INTO thread_context_sections(thread_id,runner,section,digest) VALUES(?,?,?,?) ON CONFLICT(thread_id,runner,section) DO UPDATE SET digest=excluded.digest",
            params![request.thread,name(request.runner),section,digest]).map_err(|e|e.to_string())?;
        }
        Ok(())
    }
}
fn prepare_update(
    db: &Connection,
    request: &Request,
    resuming: bool,
    compacted: bool,
) -> Result<ContextUpdate, String> {
    let runner = name(request.runner);
    let open = open_threads(db, request)?;
    let mut update = ContextUpdate {
        reset: !resuming,
        ..Default::default()
    };
    let known: HashMap<String, String> = if !resuming {
        HashMap::new()
    } else {
        let mut stmt = db
            .prepare(
                "SELECT section,digest FROM thread_context_sections WHERE thread_id=? AND runner=? AND section NOT LIKE 'help:%'",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![request.thread, runner], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())?
    };
    let mut parts = vec![];
    for (section, text) in request.agent.memory.iter().chain(std::iter::once(&open)) {
        let text = text.trim();
        let digest = crate::sha256_hex(text.as_bytes());
        let before = known.get(*section);
        if before == Some(&digest) || (before.is_none() && text.is_empty()) {
            continue;
        }
        update.digests.push((*section, digest));
        let refetch = REFETCHABLE.iter().find(|(name, _)| name == section);
        if let (true, None, Some((_, tool))) = (compacted && !text.is_empty(), before, refetch) {
            parts.push(format!(
                "## {}\nUnchanged since before compaction; read it with {tool} when needed.",
                label(section)
            ));
            continue;
        }
        let body = if text.is_empty() { "(now empty)" } else { text };
        parts.push(format!("## {}\n{body}", label(section)));
    }
    if !parts.is_empty() && !known.is_empty() {
        parts.insert(
            0,
            "Only these context sections changed; each replaces its earlier version.".to_owned(),
        );
    }
    if let Some((through, notice)) = super::model::relay::notices(db, request.thread)? {
        update.notice = Some(through);
        parts.push(notice);
    }
    update.text = (!parts.is_empty()).then(|| parts.join("\n\n"));
    Ok(update)
}
fn checkpoint(db: &Connection, request: &Request) -> Result<String, String> {
    let open = visible_open(db, request)?;
    let shown = &open[..open.len().min(OPEN_ITEMS)];
    super::model::history::checkpoint(db, request.thread, request.request, shown)
}
fn after_compaction(db: &Connection, request: &Request) -> Result<String, String> {
    let sections = prepare_update(db, request, false, true)?.text;
    Ok([Some(checkpoint(db, request)?), sections]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("\n\n"))
}
fn given_help(
    db: &Connection,
    request: &Request,
) -> Result<serde_json::Map<String, Value>, String> {
    let mut stmt = db
        .prepare("SELECT substr(section,6),digest FROM thread_context_sections WHERE thread_id=? AND runner=? AND section LIKE 'help:%' ORDER BY section")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![request.thread, name(request.runner)], |r| {
            Ok((r.get::<_, String>(0)?, Value::String(r.get(1)?)))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|e| e.to_string())
}
fn start(request: &Request, resume: Option<&str>, memory: Option<&str>, bot_task: bool) -> Value {
    let agent = request.agent;
    let mut actions = super::tools::offered();
    let mut tools: Vec<_> = super::tools::declared()
        .unwrap_or_default()
        .iter()
        .collect();
    if agent.overlay {
        actions = super::tools::OVERLAY_ACTIONS.to_vec();
        tools.retain(|tool| actions.contains(&tool.name.as_str()));
    }
    let mut start = json!({
        "type":"start",
        "provider":name(request.runner),
        "sessionId":request.thread,
        "org":agent.org,
        "allOrganizations":agent.all_organizations,
        "language":crate::language::Language::read(request.root).code(),
        "cwd":request.cwd,
        "prompt":agent.message,
        "task":agent.task,
        "context":agent.preface,
        "actions":actions,
        "tools":tools,
        "contextUpdate":memory,
        "conversationHistory":if resume.is_some() || agent.history.is_empty() { Value::Null } else { json!(agent.history) },
        "resume":resume,
        "model":if request.model.is_empty() { Value::Null } else { json!(request.model) },
        "effort":request.effort,
        "permissionMode":mode(&agent.permission),
        "readOnly":agent.read_only,
        "botChat":agent.bot,
        "botTask":bot_task,
        "strictMcp":bot_task || agent.overlay,
        "overlay":agent.overlay,
        "appTools":true,
        "allowActions":agent.allow,
        "attachments":request.attachments,
        "skills":request.options.skill_tags(),
        "devServerRoot":request.root.join("dev-servers"),
    });
    crate::language::packs::attach_bridge_pack(request.root, &mut start);
    if let Some(context) = &request.options.untrusted_context {
        start["untrustedContext"] = json!(context);
    }
    if !request.options.found_files.is_empty() {
        start["foundFiles"] = json!(request.options.found_files);
    }
    if request.options.custom_provider_id.is_some() {
        return start;
    }
    let mut profile_dirs = serde_json::Map::new();
    let mut active_profile_id = crate::onboarding::profiles::default_id(request.runner);
    let mut active_profile_dir =
        crate::onboarding::profiles::profile_dir(request.root, request.runner, &active_profile_id)
            .unwrap_or_else(|_| {
                request
                    .root
                    .join("runner-profiles")
                    .join(name(request.runner))
            });
    let real_home = crate::onboarding::profiles::personal_home();
    for id in RunnerId::ALL {
        if let Ok(profile) = crate::onboarding::profiles::active_profile(request.root, id) {
            let _ = crate::onboarding::auth::auth_adapter(id)
                .prepare_profile_dir(&profile.dir, real_home.as_deref());
            profile_dirs.insert(id.name().to_owned(), json!(profile.dir));
            if id == request.runner {
                active_profile_id = profile.id;
                active_profile_dir = profile.dir;
            }
        }
    }
    let codex_root = profile_dirs
        .get("codex")
        .cloned()
        .unwrap_or_else(|| json!(request.root.join("codex")));
    start["runnerProfileId"] = json!(active_profile_id);
    start["runnerProfileDir"] = json!(active_profile_dir);
    start["runnerProfileDirs"] = Value::Object(profile_dirs);
    start["codexStorageRoot"] = codex_root;
    for id in RunnerId::ALL {
        start[id.adapter().bridge_path_key()] = json!(id.executable().ok());
    }
    if request.options.enable_code_mode == Some(true)
        && request.runner == RunnerId::Claude
        && !agent.read_only
        && !agent.bot
    {
        start["enableCodeMode"] = json!(true);
    }
    start
}

fn save_event(
    db: &Connection,
    write: impl FnOnce(&rusqlite::Transaction<'_>) -> Result<(), String>,
) -> Result<(), String> {
    let tx = super::model::run_transaction(db)?;
    write(&tx)?;
    tx.commit().map_err(crate::err)
}

fn ran_with(db: &Connection, request: &Request, event: &Value) -> Result<(), String> {
    let Some(model) = event["model"]
        .as_str()
        .filter(|model| !model.is_empty() && *model != "default")
    else {
        return Ok(());
    };
    save_event(db, |db| {
        db.execute(
            "INSERT INTO run_models(run,thread_id,model) VALUES(?,?,?)
         ON CONFLICT(run) DO UPDATE SET model=excluded.model WHERE model<>excluded.model",
            params![request.request, request.thread, model],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    })
}

fn bot_folder(db: &Connection, root: &Path, thread: &str) -> Result<Vec<PathBuf>, String> {
    let parent: Option<String> = db
        .query_row(
            "SELECT parent_thread_id AS parent FROM tasks WHERE child_thread_id=?",
            [thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let homes = root.join("agent-home");
    Ok(parent
        .map(|id| homes.join(id))
        .filter(|path| path.is_dir())
        .and_then(|path| {
            let real = path.canonicalize().ok()?;
            (real == homes.canonicalize().ok()?.join(path.file_name()?)).then_some(path)
        })
        .into_iter()
        .collect())
}

fn start_payload(
    db: &Connection,
    request: &Request,
    resume: Option<&str>,
    memory: Option<&str>,
    bot_task: bool,
    key: &impl crate::organizations::vault::WrappingKey,
) -> Result<Value, String> {
    use crate::runners::custom::{self, ProviderKind};
    let Some(id) = request.options.custom_provider_id.as_deref() else {
        return Ok(start(request, resume, memory, bot_task));
    };
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Deferred)
        .map_err(|e| e.to_string())?;
    let provider = custom::list_providers(&tx)?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or("Unknown custom provider.")?;
    let profile = custom::resolve_profile_for_run(
        &tx,
        id,
        request.options.custom_profile_id.as_deref(),
        Some(&request.agent.org),
    )?;
    tx.commit().map_err(|e| e.to_string())?;
    let protocol = match provider.kind {
        ProviderKind::AnthropicApi => "anthropic-api",
        ProviderKind::OpenAiCompatible
        | ProviderKind::LocalOllama
        | ProviderKind::LocalLmStudio => "openai-compatible",
    };
    let model = if request.model.trim().is_empty() {
        &provider.default_model
    } else {
        request.model.trim()
    };
    let mut payload = start(request, None, memory, bot_task);
    payload["api"] = json!({
        "protocol":protocol,
        "baseUrl":custom::validate_endpoint_url(provider.kind,&provider.base_url)?,
        "model":model
    });
    if let Some(effort) = request.effort {
        payload["api"]["effort"] = json!(effort);
    }
    let alias = custom::validate_vault_alias(provider.kind, &profile.vault_key_alias)?;
    if !alias.is_empty() {
        let secret = crate::organizations::vault::read_secret(request.root, key, &alias)?;
        let text = std::str::from_utf8(&secret).map_err(|_| "Invalid provider credential.")?;
        if text.trim().is_empty() || text.chars().any(char::is_control) {
            return Err("Invalid provider credential.".into());
        }
        payload["api"]["apiKey"] = Value::String(text.to_owned());
    }
    Ok(payload)
}

fn checked_event(event: Value, secret: Option<&str>) -> Result<Value, String> {
    fn contains(value: &Value, secret: &str) -> bool {
        match value {
            Value::String(text) => text.contains(secret),
            Value::Array(items) => items.iter().any(|item| contains(item, secret)),
            Value::Object(fields) => fields
                .iter()
                .any(|(key, item)| key.contains(secret) || contains(item, secret)),
            _ => false,
        }
    }
    if secret.is_some_and(|key| contains(&event, key)) {
        return Err("The provider returned a protected credential.".into());
    }
    Ok(event)
}

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        if let Some(pid) = rustix::process::Pid::from_raw(self.0.id() as i32) {
            let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::TERM);
        }
        for _ in 0..20 {
            if self.0.try_wait().ok().flatten().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        if let Some(pid) = rustix::process::Pid::from_raw(self.0.id() as i32) {
            let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::KILL);
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
struct Registered<'a>(&'a Path, &'a str);
impl Drop for Registered<'_> {
    fn drop(&mut self) {
        if let Ok(mut map) = live().lock() {
            map.remove(self.1);
        }
        if let Ok(db) = super::database(self.0) {
            let _ = immediate(&db, |tx| expire(tx, self.1));
        }
    }
}

pub(crate) fn expire(db: &rusqlite::Transaction<'_>, thread: &str) -> Result<(), String> {
    let open = super::tools::login_code::outlive(db, thread);
    release(db, thread, &open)
}
pub(crate) fn begin(db: &rusqlite::Transaction<'_>, thread: &str) -> Result<(), String> {
    super::tools::login_code::close(db, thread);
    release(db, thread, &[])
}
fn release(db: &rusqlite::Transaction<'_>, thread: &str, open: &[String]) -> Result<(), String> {
    db.execute(
        "UPDATE followups SET state='failed',error=? WHERE thread_id=? AND state='sending'",
        params![unconfirmed(db), thread],
    )
    .map_err(|e| e.to_string())?;
    decisions::settle(db, Settlement::ExpireLiveThread, [thread])?;
    decisions::settle(
        db,
        Settlement::CloseLoginThread,
        params![thread, json!(open).to_string()],
    )?;
    db.execute("DELETE FROM live_decisions WHERE decision_id IN (SELECT id FROM thread_decisions WHERE thread_id=?)", [thread])
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn ask(db: &Connection, request: &Request, event: &Value) -> Result<(), String> {
    let Some(id) = event["id"].as_str() else {
        return Ok(());
    };
    let questions = event["questions"].as_array().cloned().unwrap_or_default();
    let question = event["kind"] == "question";
    let presentation = event.get("presentation").filter(|p| {
        event["kind"] == "permission"
            && p["title"].is_string()
            && p["reason"].is_string()
            && p["targets"].is_array()
            && p["blocks"].is_array()
    });
    let (prompt, choices) = if question {
        let text = questions
            .iter()
            .filter_map(|q| q["question"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let choices = if questions.len() == 1 && questions[0]["multiSelect"] != true {
            questions[0]["options"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|o| o["label"].as_str())
                .map(str::to_owned)
                .collect::<Vec<_>>()
        } else {
            vec![]
        };
        (text, choices)
    } else {
        let title = presentation.unwrap_or(event)["title"]
            .as_str()
            .unwrap_or("Approval");
        let details = presentation
            .map_or(&event["details"], |p| &p["reason"])
            .as_str()
            .unwrap_or("");
        let groupable = presentation
            .and_then(|p| p["runGrant"].as_str())
            .is_some_and(|label| !label.trim().is_empty());
        let choices = if groupable {
            vec!["approve".into(), RUN_GRANT.into(), "deny".into()]
        } else {
            vec!["approve".into(), "deny".into()]
        };
        (format!("{title}\n{details}"), choices)
    };
    let prompt: String = prompt.trim().chars().take(2000).collect();
    let prompt = if prompt.is_empty() {
        "The runner is waiting for your answer.".to_owned()
    } else {
        prompt
    };
    let mut options = match event["operation"].as_str() {
        Some(op @ ("read" | "create" | "update" | "delete")) if !question => {
            json!({"operation": op})
        }
        _ => json!({}),
    };
    if !question && event["purpose"] == super::tools::projects::CREATE_PROJECT_PURPOSE {
        options["purpose"] = event["purpose"].clone();
    }
    if let Some(card) = presentation {
        options["presentation"] = card.clone();
    }
    save_event(db, |tx| {
        decisions::open(
            tx,
            Opening::Live,
            params![
                id,
                request.thread,
                format!("live:{id}"),
                request.request,
                if question { "question" } else { "approval" },
                prompt,
                json!(choices).to_string(),
                options.to_string()
            ],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO live_decisions(decision_id,questions) VALUES(?,?)",
            params![id, Value::Array(questions).to_string()],
        )
        .map_err(crate::err)?;
        Ok(())
    })
}

fn resolved(db: &Connection, id: &str) -> Result<(), String> {
    save_event(db, |tx| {
        decisions::settle(tx, Settlement::ExpireLiveCard, [id])?;
        tx.execute("DELETE FROM live_decisions WHERE decision_id=?", [id])
            .map_err(crate::err)?;
        Ok(())
    })
}

const RUN_GRANT: &str = "approve_run";

pub(crate) enum Answer {
    NotLive,
    Done(Value),
    Expired(String),
}

fn question_answers(questions: &[Value], text: &str) -> serde_json::Map<String, Value> {
    let mut answers = serde_json::Map::new();
    if let Ok(map) = serde_json::from_str::<serde_json::Map<String, Value>>(text) {
        if questions
            .iter()
            .any(|q| q["question"].as_str().is_some_and(|k| map.contains_key(k)))
        {
            for question in questions {
                if let Some(key) = question["question"].as_str() {
                    if let Some(value) = map.get(key) {
                        let formatted = match value {
                            Value::String(s) => Some(s.clone()),
                            Value::Array(items) => {
                                let joined: Vec<&str> =
                                    items.iter().filter_map(Value::as_str).collect();
                                (!joined.is_empty()).then(|| joined.join(", "))
                            }
                            other if !other.is_null() => Some(other.to_string()),
                            _ => None,
                        };
                        if let Some(val) = formatted {
                            answers.insert(key.to_owned(), json!(val));
                        }
                    }
                }
            }
            return answers;
        }
    }
    let lines: Vec<&str> = if questions.len() > 1 {
        text.lines().collect()
    } else {
        vec![text]
    };
    for (index, question) in questions.iter().enumerate() {
        if let Some(key) = question["question"].as_str() {
            let value = lines.get(index).or(lines.last()).copied().unwrap_or(text);
            answers.insert(key.to_owned(), json!(value));
        }
    }
    answers
}

pub(crate) fn answer(
    db: &rusqlite::Transaction<'_>,
    thread: &str,
    id: &str,
    input: &str,
) -> Result<Answer, String> {
    let row: Option<(String, String, String)> = db
        .query_row(
            "SELECT d.kind,d.choices,l.questions FROM live_decisions l JOIN thread_decisions d ON d.id=l.decision_id WHERE l.decision_id=? AND d.thread_id=? AND d.state='pending'",
            params![id, thread],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((kind, choices, questions)) = row else {
        return Ok(Answer::NotLive);
    };
    let pipe = live()
        .lock()
        .map_err(|_| "Runner state unavailable")?
        .get(thread)
        .cloned();
    let Some(pipe) = pipe else {
        expire(db, thread)?;
        return Ok(Answer::Expired(
            "This request expired because the run has ended.".into(),
        ));
    };
    let text = input.trim();
    if text.is_empty() || text.len() > 4000 {
        return Err("Enter an answer of 1–4000 characters.".into());
    }
    let choices: Vec<String> = serde_json::from_str(&choices).map_err(|e| e.to_string())?;
    let declined = text == "deny";
    if !declined && !choices.is_empty() && !choices.iter().any(|c| c == text) {
        return Err("Choose one of the displayed answers.".into());
    }
    let questions: Vec<Value> = serde_json::from_str(&questions).map_err(|e| e.to_string())?;
    let answers = if kind == "question" && !declined {
        question_answers(&questions, text)
    } else {
        serde_json::Map::new()
    };
    let mut reply = json!({"type":"answer","id":id,"allow":!declined,"answers":answers});
    if text == RUN_GRANT {
        reply["scope"] = json!("run");
    }
    send(&pipe, &reply)?;
    let state = if declined { "denied" } else { "answered" };
    decisions::settle(db, Settlement::AnswerLive, params![state, text, id])?;
    db.execute("DELETE FROM live_decisions WHERE decision_id=?", [id])
        .map_err(|e| e.to_string())?;
    Ok(Answer::Done(json!({"state":state})))
}

fn clip(text: &str) -> String {
    text.chars().take(REPLY_CAP).collect()
}
#[derive(Default)]
struct Transcript {
    parts: Vec<(String, String)>,
    shown: String,
}
impl Transcript {
    fn set(&mut self, id: &str, text: &str) {
        let text = clip(text);
        match self.parts.iter_mut().find(|(key, _)| key == id) {
            Some(part) => part.1 = text,
            None => self.parts.push((id.to_owned(), text)),
        }
    }
    fn result(&mut self, text: &str) {
        let text = clip(text);
        if !text.trim().is_empty() && !self.parts.iter().any(|(_, body)| *body == text) {
            self.parts
                .push((format!("result-{}", self.parts.len()), text));
        }
    }
    fn text(&self) -> String {
        self.parts
            .iter()
            .map(|(_, body)| body.trim())
            .filter(|body| !body.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n")
    }
    fn publish(&mut self, emit: &mut impl FnMut(bool, &str)) -> Result<(), String> {
        let next = self.text();
        if next == self.shown {
            return Ok(());
        }
        if !self.shown.is_empty() && next.starts_with(&self.shown) {
            emit(false, &next[self.shown.len()..]);
        } else {
            emit(!self.shown.is_empty(), &next);
        }
        self.shown = next;
        Ok(())
    }
}

fn meter(data: &Value, meter: &mut Meter) {
    let context = &data["context"];
    if let Some(used) = context["usedTokens"].as_i64() {
        meter.used = Some(used);
    }
    if let Some(window) = context["windowTokens"].as_i64() {
        meter.window = Some(window);
    }
    if let Some(cached) = data["cache_read_input_tokens"].as_i64() {
        meter.cached = Some(cached);
    }
    if let Some(input) = data["input_tokens"].as_i64() {
        meter.input = Some(input);
    }
}

const ACTIVITIES: i64 = 200;
fn note_fields(
    db: &Connection,
    thread: &str,
    request_id: &str,
    text: &str,
    detail: &str,
) -> Result<(), String> {
    let Some(tx) = super::model::activity_transaction(db)? else {
        return Ok(());
    };
    insert_activity(&tx, thread, request_id, text, detail)?;
    tx.commit().map_err(crate::err)
}

fn insert_activity(
    db: &Connection,
    thread: &str,
    request_id: &str,
    text: &str,
    detail: &str,
) -> Result<(), String> {
    let text: String = text.chars().take(200).collect();
    if text.trim().is_empty() {
        return Ok(());
    }
    let detail: String = detail.chars().take(2000).collect();
    db.execute(
        "INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES(?,?,?,?,unixepoch())",
        params![thread, request_id, text, detail],
    )
    .map_err(|e| e.to_string())?;
    db.execute(
        "DELETE FROM run_activities WHERE thread_id=?1 AND id<=(SELECT id FROM run_activities WHERE thread_id=?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)",
        params![thread, ACTIVITIES],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
fn note(
    db: &Connection,
    request: &Request,
    event: &Value,
    commands: &mut std::collections::HashMap<String, i64>,
) -> Result<(), String> {
    let command = event["commandId"].as_str().filter(|id| !id.is_empty());
    let previous = command.and_then(|id| commands.remove(id));
    let Some(tx) = super::model::activity_transaction(db)? else {
        return Ok(());
    };
    if let Some(id) = previous {
        let detail = event["detail"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(2000)
            .collect::<String>();
        let updated = tx
            .execute(
                "UPDATE run_activities SET detail=? WHERE id=? AND thread_id=? AND request=?",
                params![detail, id, request.thread, request.request],
            )
            .map_err(|e| e.to_string())?;
        if updated == 1 {
            return tx.commit().map_err(crate::err);
        }
    }
    insert_activity(
        &tx,
        request.thread,
        request.request,
        event["text"].as_str().unwrap_or(""),
        event["detail"].as_str().unwrap_or(""),
    )?;
    tx.commit().map_err(crate::err)?;
    if let Some(id) = command.filter(|_| {
        matches!(
            event["detail"].as_str(),
            Some(super::model::COMMAND_START | super::model::LEGACY_COMMAND_START)
        ) && event["text"]
            .as_str()
            .is_some_and(|text| !text.trim().is_empty())
    }) {
        commands.insert(id.to_owned(), db.last_insert_rowid());
    }
    Ok(())
}
fn unconfirmed(db: &Connection) -> &'static str {
    crate::language::Language::for_database(db).text(
        "The runner didn't confirm it received the message.",
        "실행기의 수신 확인을 받지 못했어요.",
    )
}
fn steer_id(request: &str) -> Option<String> {
    let hex = request.as_bytes();
    (hex.len() == 32 && hex.iter().all(u8::is_ascii_hexdigit)).then(|| {
        format!(
            "remote-{}-{}-{}-{}-{}",
            &request[..8],
            &request[8..12],
            &request[12..16],
            &request[16..20],
            &request[20..]
        )
    })
}
fn steer_failed(db: &Connection, thread: &str, request: &str, reason: &str) -> Result<(), String> {
    db.execute(
        "UPDATE followups SET state='failed',error=? WHERE thread_id=? AND request=? AND state='sending'",
        params![reason, thread, request],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
pub fn steer(root: &Path, db: &Connection, thread: &str, id: i64) -> Result<bool, String> {
    let Some(input) = live()
        .lock()
        .map_err(|_| "Runner state unavailable")?
        .get(thread)
        .cloned()
    else {
        return Ok(false);
    };
    let claimed: Option<(String, String, String)> = db
        .query_row(
            "UPDATE followups SET state='sending' WHERE thread_id=?1 AND id=?2 AND state='ready'
               AND NOT EXISTS(SELECT 1 FROM renderer_queue_submissions q JOIN thread_run_settings s ON s.thread_id=q.thread_id
                  WHERE q.thread_id=?1 AND q.row_id=?2 AND json_extract(q.body,'$.provider')<>json_extract(s.settings,'$.runner'))
               AND NOT EXISTS(SELECT 1 FROM followups WHERE thread_id=?1 AND state='sending') RETURNING request,text,options",
            params![thread, id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((request, text, options)) = claimed else {
        return Ok(false);
    };
    let packet = (|| {
        let options: super::Options = serde_json::from_str(&options).map_err(|e| e.to_string())?;
        let attachments = crate::storage::runner_files::stage(
            root,
            thread,
            &options.attachments,
            &root
                .join("run-files")
                .join(thread)
                .join(format!("steer-{request}")),
        )?;
        let id = steer_id(&request).ok_or("Invalid queued message")?;
        let mut packet = json!({"type":"steer","id":id,"prompt":text,"attachments":attachments,"skills":options.skill_tags()});
        if let Some(held) = crate::command_bar::held(thread, &text) {
            packet["notes"] = crate::command_bar::midrun::notes(held);
        }
        Ok::<_, String>(packet)
    })();
    match packet {
        Ok(packet) => {
            if send(&input, &packet).is_err() {
                steer_failed(db, thread, &request, unconfirmed(db))?;
            }
        }
        Err(reason) => steer_failed(db, thread, &request, &reason)?,
    }
    Ok(true)
}
fn steer_ack(db: &Connection, thread: &str, event: &Value) -> Result<(), String> {
    let request: String = event["id"]
        .as_str()
        .and_then(|id| id.strip_prefix("remote-"))
        .unwrap_or("")
        .chars()
        .filter(|c| *c != '-')
        .collect();
    save_event(db, |tx| {
        match event["status"].as_str() {
            Some("received") => {
                let client = super::model::followups::client_request(tx, thread, &request)?;
                let taken: Option<(String, String)> = tx
                .query_row(
                    "DELETE FROM followups WHERE thread_id=? AND request=? AND state='sending' RETURNING text,options",
                    params![thread, request],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
                if let Some((text, options)) = taken {
                    let message = super::messages::append_with(
                        tx,
                        thread,
                        "user",
                        &text,
                        super::messages::Fields {
                            request: Some(&client),
                            ..Default::default()
                        },
                    )
                    .map_err(|e| e.to_string())?;
                    if client != request {
                        crate::today::proposals::note(
                            tx,
                            message,
                            crate::clock::moment().timestamp(),
                        )?;
                    }
                    if let Ok(options) = serde_json::from_str::<super::Options>(&options) {
                        super::model::link_attachments(
                            tx,
                            thread,
                            Some(message),
                            &options.attachments,
                            false,
                        )?;
                    }
                }
            }
            Some("defer") => {
                tx.execute(
                "UPDATE followups SET state='ready' WHERE thread_id=? AND request=? AND state='sending'",
                params![thread, request],
            )
            .map_err(|e| e.to_string())?;
            }
            _ => steer_failed(tx, thread, &request, unconfirmed(db))?,
        }
        Ok(())
    })
}
enum OwnedEffect {
    Drain(String),
    Start {
        thread: String,
        request: String,
        text: String,
        options: Box<super::Options>,
    },
    Routines,
    Workflows,
}
impl From<super::tools::Effect<'_>> for OwnedEffect {
    fn from(effect: super::tools::Effect<'_>) -> Self {
        match effect {
            super::tools::Effect::Drain(thread) => Self::Drain(thread.to_owned()),
            super::tools::Effect::Start {
                thread,
                request,
                text,
                options,
            } => Self::Start {
                thread: thread.to_owned(),
                request: request.to_owned(),
                text: text.to_owned(),
                options,
            },
            super::tools::Effect::Routines => Self::Routines,
            super::tools::Effect::Workflows => Self::Workflows,
        }
    }
}
impl OwnedEffect {
    fn deliver(self, notify: &dyn Fn(super::tools::Effect)) {
        match self {
            Self::Drain(thread) => notify(super::tools::Effect::Drain(&thread)),
            Self::Start {
                thread,
                request,
                text,
                options,
            } => notify(super::tools::Effect::Start {
                thread: &thread,
                request: &request,
                text: &text,
                options,
            }),
            Self::Routines => notify(super::tools::Effect::Routines),
            Self::Workflows => notify(super::tools::Effect::Workflows),
        }
    }
}
pub(crate) type ToolHandler =
    Arc<dyn Fn(&super::tools::Context, &str, &Value) -> Value + Send + Sync>;
pub fn run(
    cmd: Command,
    request: &Request,
    emit: impl FnMut(bool, &str),
) -> Result<Finished, String> {
    run_with_tool(cmd, request, emit, Arc::new(super::tools::call))
}
pub(crate) fn run_with_tool(
    mut cmd: Command,
    request: &Request,
    mut emit: impl FnMut(bool, &str),
    tool_call: ToolHandler,
) -> Result<Finished, String> {
    let db = super::database(request.root)?;
    immediate(&db, |tx| begin(tx, request.thread))?;
    let custom = request.options.custom_provider_id.is_some();
    let (profile_id, resume) = if custom {
        (String::new(), None)
    } else {
        let profile_id = crate::onboarding::profiles::active_profile(request.root, request.runner)
            .map(|p| p.id)
            .unwrap_or_else(|_| crate::onboarding::profiles::default_id(request.runner));
        let resume = resume(&db, request.thread, request.runner, &profile_id)?;
        (profile_id, resume)
    };
    let command = crate::runners::is_command(&request.agent.message)
        && !super::model::delegation::is_task(&db, request.thread, request.request)?;
    let accepts_context = !command;
    let compacted = accepts_context
        && resume.is_some()
        && super::model::history::compacted(&db, request.thread)?;
    let mut handoff = if compacted {
        Some(checkpoint(&db, request)?)
    } else if accepts_context {
        super::model::history::handoff(&db, request.thread, request.request, resume.is_some())?
    } else {
        None
    };
    let mut update = if accepts_context {
        prepare_update(
            &db,
            request,
            resume.is_some() && (compacted || handoff.is_none()),
            compacted,
        )?
    } else {
        ContextUpdate::default()
    };
    let bot_task = crate::today::bots::task_bot(&db, request.thread)?.is_some();
    let mut payload = start_payload(
        &db,
        request,
        resume.as_deref(),
        update.text.as_deref(),
        bot_task,
        &crate::organizations::vault::Keychain,
    )?;
    payload["command"] = json!(command);
    if accepts_context && !custom && request.runner == RunnerId::Gemini {
        payload["afterCompaction"] = json!(after_compaction(&db, request)?);
    }
    if bot_task {
        payload["workDirs"] = json!(bot_folder(&db, request.root, request.thread)?);
        if let Some(envelope) = super::model::delegation::read_envelope(&db, request.thread)? {
            payload["taskEnvelope"] = json!({"grants": envelope.grants, "refs": envelope.refs});
        }
    }
    if resume.is_some() && !update.reset {
        let given = given_help(&db, request)?;
        if !given.is_empty() {
            payload["givenHelp"] = Value::Object(given);
        }
    }
    if let Some(packet) = &handoff {
        payload["conversationHistory"] = json!(packet);
    }
    let profile_dir = payload["runnerProfileDir"].as_str().map(str::to_owned);
    crate::runner_rpc::subscription_only(&mut cmd);
    crate::heavy_gate::apply(&mut cmd, request.root, request.thread);
    cmd.env(
        "TMPDIR",
        super::scratch::prepare(request.root, request.thread)?,
    );
    let mut child = Process(
        cmd.current_dir(request.cwd)
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?,
    );
    let input: Input = Arc::new(Mutex::new(
        child.0.stdin.take().ok_or("Runner input unavailable.")?,
    ));
    let output = child.0.stdout.take().ok_or("Runner output unavailable.")?;
    let sent = send(&input, &payload);
    let secret = match payload.get_mut("api").and_then(|api| api.get_mut("apiKey")) {
        Some(Value::String(key)) => Some(zeroize::Zeroizing::new(std::mem::take(key))),
        _ => None,
    };
    drop(payload);
    sent?;
    live()
        .lock()
        .map_err(|_| "Runner state unavailable")?
        .insert(request.thread.to_owned(), input.clone());
    let _registered = Registered(request.root, request.thread);
    let (tx, rx) = mpsc::sync_channel::<Result<Value, String>>(64);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(output);
        let mut line = Vec::new();
        loop {
            line.clear();
            match (&mut reader)
                .take(LINE_CAP + 1)
                .read_until(b'\n', &mut line)
            {
                Ok(0) | Err(_) => return,
                Ok(len) if len as u64 > LINE_CAP => {
                    let _ = tx.send(Err("The runner exceeded the protocol size limit.".into()));
                    return;
                }
                Ok(_) => {}
            }
            let Ok(event) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            if tx
                .send(checked_event(
                    event,
                    secret.as_ref().map(|key| key.as_str()),
                ))
                .is_err()
            {
                return;
            }
        }
    });
    let run_started = Instant::now();
    let mut commands = std::collections::HashMap::new();
    let mut transcript = Transcript::default();
    let made_media = |remote: &str| {
        let dir = profile_dir.as_deref().map(Path::new)?;
        let made = request.runner.adapter().made_media(remote);
        crate::storage::made_media::MadeMedia::for_run(
            request.root,
            request.thread,
            Some(dir),
            made,
        )
    };
    let mut media =
        crate::storage::made_media::MadeMedia::for_run(request.root, request.thread, None, None);
    let keep = |media: &Option<crate::storage::made_media::MadeMedia>, event: &Value| {
        let text = event["text"].as_str().unwrap_or("");
        media
            .as_ref()
            .map_or_else(|| text.to_owned(), |m| m.keep(text))
    };
    let mut usage = Meter::default();
    let mut heavy = crate::heavy_gate::Watch::new();
    let mut stopping: Option<Instant> = None;
    let mut exited: Option<Instant> = None;
    let (effect_tx, effect_rx) = mpsc::channel::<OwnedEffect>();
    let drain_effects = || {
        while let Ok(effect) = effect_rx.try_recv() {
            effect.deliver(request.notify);
        }
    };
    let outcome = (|| loop {
        drain_effects();
        if stopping.is_none() && super::cancel::check().is_err() {
            let _ = send(&input, &json!({"type":"stop"}));
            stopping = Some(Instant::now() + Duration::from_secs(5));
        }
        if stopping.is_some_and(|limit| Instant::now() >= limit) {
            return Err(super::cancel::stopped(
                crate::language::Language::for_database(&db),
            ));
        }
        let mut event = match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(event) => event?,
            Err(mpsc::RecvTimeoutError::Timeout)
                if child.0.try_wait().map_err(|e| e.to_string())?.is_none()
                    || !last_events_are_over(*exited.get_or_insert_with(Instant::now)) =>
            {
                if heavy.started_waiting(request.thread) {
                    note_fields(
                        &db,
                        request.thread,
                        request.request,
                        crate::heavy_gate::waiting_activity(
                            crate::language::Language::for_database(&db),
                        ),
                        "",
                    )?;
                }
                continue;
            }
            Err(_) => {
                return Err(if stopping.is_some() {
                    super::cancel::stopped(crate::language::Language::for_database(&db))
                } else {
                    crate::jobs::interruption::interrupted(crate::language::Language::for_database(
                        &db,
                    ))
                })
            }
        };
        if let Some(kept) = media.as_ref().filter(|_| event["outcome"].is_object()) {
            kept.keep_outcome(&mut event["outcome"]);
        }
        match event["type"].as_str().unwrap_or("") {
            "session" if !custom => {
                if let Some(remote) = event["id"].as_str().filter(|id| !id.is_empty()) {
                    if let Some(found) = made_media(remote) {
                        media = Some(found);
                    }
                    save_event(&db, |db| {
                        db.execute("INSERT INTO thread_sessions(thread_id,runner,remote,profile_id) VALUES(?,?,?,?) ON CONFLICT(thread_id) DO UPDATE SET runner=excluded.runner,remote=excluded.remote,profile_id=excluded.profile_id",params![request.thread,name(request.runner),remote,&profile_id]).map(|_| ()).map_err(crate::err)
                    })?;
                }
            }
            "message" => {
                transcript.set(
                    event["id"].as_str().unwrap_or("reply"),
                    &keep(&media, &event),
                );
                transcript.publish(&mut emit)?;
            }
            "result" => {
                transcript.result(&keep(&media, &event));
                transcript.publish(&mut emit)?;
            }
            "approval" => {
                ask(&db, request, &event)?;
                (request.notify)(super::tools::Effect::Routines);
                crate::jobs::awaiting_user(request.request, true);
            }
            "resolved" => {
                resolved(&db, event["id"].as_str().unwrap_or(""))?;
                crate::jobs::awaiting_user(request.request, false);
            }
            "steer_ack" => steer_ack(&db, request.thread, &event)?,
            "usage" => meter(&event["data"], &mut usage),
            "configuration" => ran_with(&db, request, &event)?,
            "diagnostic" => {
                if let Some(text) = event["text"].as_str().filter(|v| !v.trim().is_empty()) {
                    note_fields(
                        &db,
                        request.thread,
                        request.request,
                        "Runner diagnostic",
                        &run_report::diagnostic(text),
                    )?;
                }
            }
            "context_received" if accepts_context => {
                update.received(&db, request, handoff.take().is_some())?;
            }
            "help_given" => {
                if let (Some(action), Some(digest)) =
                    (event["action"].as_str(), event["digest"].as_str())
                {
                    save_event(&db, |db| {
                        if update.reset && !std::mem::replace(&mut update.helped, true) {
                            db.execute(
                                "DELETE FROM thread_context_sections WHERE thread_id=? AND section LIKE 'help:%'",
                                [request.thread],
                            ).map_err(crate::err)?;
                        }
                        db.execute("INSERT INTO thread_context_sections(thread_id,runner,section,digest) VALUES(?,?,?,?) ON CONFLICT(thread_id,runner,section) DO UPDATE SET digest=excluded.digest",
                    params![request.thread,name(request.runner),format!("help:{action}"),digest]).map_err(|e|e.to_string())?;
                        Ok(())
                    })?;
                }
            }
            "compaction" => {
                handoff = None;
                update.digests.clear();
                update.reset = false;
                save_event(&db, |db| {
                    super::model::history::mark_compacted(db, request.thread)?;
                    db.execute(
                        "DELETE FROM thread_context_sections WHERE thread_id=?",
                        [request.thread],
                    )
                    .map_err(|e| e.to_string())?;
                    Ok(())
                })?;
                usage = Meter::default();
            }
            "task_answer" => save_event(&db, |db| {
                super::model::delegation::answer(db, request.thread, &event["outcome"])
            })?,
            "activity" => note(&db, request, &event, &mut commands)?,
            "app_tool" => {
                let tool_root = request.root.to_path_buf();
                let tool_thread = request.thread.to_owned();
                let tool_req = request.request.to_owned();
                let tool_options = request.options.clone();
                let read_only = request.agent.read_only;
                let tool_input = Arc::clone(&input);
                let effect_tx = effect_tx.clone();
                let tool_call = Arc::clone(&tool_call);
                let call_id = event["id"].clone();
                let call_action = event["action"].as_str().unwrap_or("").to_owned();
                let call_args = event["args"].clone();
                std::thread::spawn(move || {
                    let mut reply = json!({"type":"tool_result","id":call_id});
                    let result = match super::database(&tool_root) {
                        Ok(tool_db) => {
                            let notify = |effect: super::tools::Effect| {
                                let _ = effect_tx.send(OwnedEffect::from(effect));
                            };
                            let result = tool_call(
                                &super::tools::Context {
                                    db: &tool_db,
                                    root: &tool_root,
                                    thread: &tool_thread,
                                    options: &tool_options,
                                    notify: &notify,
                                    read_only,
                                },
                                &call_action,
                                &call_args,
                            );
                            if result["panel"].is_string() {
                                let id_str = call_id.as_str().unwrap_or("");
                                let detail = json!({
                                    "event": "t2e-tool",
                                    "id": format!("{tool_req}:{id_str}"),
                                    "action": call_action,
                                    "result": result,
                                });
                                let _ = note_fields(
                                    &tool_db,
                                    &tool_thread,
                                    &tool_req,
                                    &format!("t2e · {call_action}"),
                                    &detail.to_string(),
                                );
                            }
                            result
                        }
                        Err(err) => json!({"error": err}),
                    };
                    match result.get("error").and_then(Value::as_str) {
                        Some(message) => reply["error"] = json!(message),
                        None => reply["result"] = result,
                    }
                    let _ = send(&tool_input, &reply);
                });
            }
            "done" => {
                let elapsed_secs = Some(run_started.elapsed().as_secs() as i64);
                let now = crate::clock::moment().timestamp();
                if event["status"] == "completed" {
                    let tx =
                        super::model::completion_transaction(&db, super::model::Saving::RunResult)?;
                    update.apply(&tx, request, false)?;
                    run_report::save(&tx, request, &event["outcome"])?;
                    run_evidence::record_from_outcome(
                        &tx,
                        request.thread,
                        &request.agent.org,
                        &event["outcome"],
                        elapsed_secs,
                        now,
                    )?;
                    tx.commit().map_err(|e| e.to_string())?;
                } else if event["status"] != "stopped" && event["code"] != "execution_interrupted" {
                    let detail = event["error"]
                        .as_str()
                        .filter(|e| !e.trim().is_empty())
                        .unwrap_or("The runner failed.");
                    if let Ok(tx) =
                        super::model::completion_transaction(&db, super::model::Saving::RunLessons)
                    {
                        let _ = run_evidence::record_run_failure(
                            &tx,
                            request.thread,
                            &request.agent.org,
                            name(request.runner),
                            detail,
                            elapsed_secs,
                            now,
                        );
                        let _ = tx.commit();
                    }
                }
                return match event["status"].as_str() {
                    Some("completed") => Ok(Finished {
                        reply: transcript.text(),
                        meter: std::mem::take(&mut usage),
                    }),
                    Some("stopped") => Err(super::cancel::stopped(
                        crate::language::Language::for_database(&db),
                    )),
                    _ if event["code"] == "execution_interrupted" => {
                        Err(crate::jobs::interruption::interrupted(
                            crate::language::Language::for_database(&db),
                        ))
                    }
                    _ if event["code"] == "usage_limit" => {
                        Err(crate::workspace::USAGE_LIMIT.into())
                    }
                    _ => Err(run_report::masked(
                        event["error"]
                            .as_str()
                            .filter(|e| !e.trim().is_empty())
                            .unwrap_or("The runner failed."),
                    )),
                };
            }
            _ => {}
        }
    })();
    drain_effects();
    if outcome.is_err() {
        let partial = transcript.text();
        if !partial.is_empty() {
            let tx = super::model::interrupted_transaction(&db)?;
            super::messages::append_with(
                &tx,
                request.thread,
                "assistant",
                &partial,
                super::messages::Fields {
                    run: Some(request.request),
                    ..Default::default()
                },
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        }
    }
    outcome
}

#[cfg(test)]
mod tests {
    include!("bridge_tests.rs");

    use crate::organizations::vault;
    use crate::runners::custom::{self, ProviderKind};

    struct FixtureKey;
    impl vault::WrappingKey for FixtureKey {
        fn load(&self, _: &Path, _: bool) -> Result<zeroize::Zeroizing<Vec<u8>>, String> {
            Ok(zeroize::Zeroizing::new(vec![17; 32]))
        }
    }

    const ALIAS: &str = "11111111-1111-4111-8111-111111111111";
    const OTHER: &str = "22222222-2222-4222-8222-222222222222";
    const TEST_VALUE: &str = "synthetic-private-fixture-value";

    fn custom_fixture(kind: ProviderKind) -> (Fixture, Connection) {
        let mut f = fixture();
        let mut db = database(f.profile.path()).unwrap();
        let local = matches!(
            kind,
            ProviderKind::LocalOllama | ProviderKind::LocalLmStudio
        );
        custom::register_provider(
            &mut db,
            custom::NewCustomProvider {
                id: "sample".into(),
                label: "Test".into(),
                kind,
                base_url: if local {
                    "http://127.0.0.1:11434/v1"
                } else {
                    "https://example.invalid/v1"
                }
                .into(),
                default_model: "default-model".into(),
                capabilities: custom::ProviderCapabilities {
                    supports_tools: true,
                    supports_vision: false,
                    supports_code_mode: false,
                    is_local: local,
                },
            },
            1,
        )
        .unwrap();
        for (id, alias) in [("first", ALIAS), ("second", OTHER)] {
            custom::add_profile(
                &mut db,
                custom::NewCustomProviderProfile {
                    id: id.into(),
                    provider_id: "sample".into(),
                    label: id.into(),
                    vault_key_alias: if local { "" } else { alias }.into(),
                    org_id: Some("personal".into()),
                },
                2,
            )
            .unwrap();
        }
        f.options = serde_json::from_value(json!({"runner":"claude","model":"example-model","effort":"high","customProviderId":"sample","customProfileId":"first","enableCodeMode":true})).unwrap();
        (f, db)
    }

    #[test]
    fn custom_pinned_profile_supplies_only_its_vault_value_to_start() {
        let (f, mut db) = custom_fixture(ProviderKind::OpenAiCompatible);
        vault::write_secret(f.profile.path(), &FixtureKey, ALIAS, TEST_VALUE.as_bytes()).unwrap();
        custom::switch_active_profile(&mut db, "sample", "second", 1, 3).unwrap();
        let agent = agent("allow");
        let req = request(&f, &agent, RunnerId::Claude);
        let payload = start_payload(&db, &req, Some("builtin"), None, false, &FixtureKey).unwrap();
        let api = &payload["api"];
        assert_eq!(api["protocol"], "openai-compatible");
        assert_eq!(api["baseUrl"], "https://example.invalid/v1");
        assert_eq!(api["model"], "example-model");
        assert_eq!(api["effort"], "high");
        assert!(api["apiKey"].as_str() == Some(TEST_VALUE));
        assert!(payload["resume"].is_null());
        assert!(payload.get("runnerProfileDirs").is_none());
        assert_eq!(payload["conversationHistory"], agent.history);
        assert!(payload.get("enableCodeMode").is_none());
        let turn = crate::workspace::Turn {
            id: f.thread.clone(),
            request: "synthetic-request".into(),
            text: "hello".into(),
        };
        model::turn_with_options(&mut db, &turn, &f.options, |_| Ok("hello back".into())).unwrap();
        let saved: String = db
            .query_row(
                "SELECT settings FROM thread_run_settings WHERE thread_id=?",
                [&f.thread],
                |r| r.get(0),
            )
            .unwrap();
        let saved: Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(saved["customProfileId"], "first");
        assert_eq!(saved["customProviderId"], "sample");
        assert!(!saved.to_string().contains(ALIAS));
        for file in ["workspace.sqlite3", "vault.sqlite"] {
            let bytes = fs::read(f.profile.path().join(file)).unwrap();
            assert!(!bytes
                .windows(TEST_VALUE.len())
                .any(|v| v == TEST_VALUE.as_bytes()));
        }
    }

    #[test]
    fn custom_local_active_profile_needs_no_vault_and_defaults_the_model() {
        for kind in [ProviderKind::LocalOllama, ProviderKind::LocalLmStudio] {
            let (mut f, db) = custom_fixture(kind);
            f.options = serde_json::from_value(
                json!({"runner":"codex","model":"","customProviderId":"sample"}),
            )
            .unwrap();
            let agent = agent("allow");
            let mut req = request(&f, &agent, RunnerId::Codex);
            req.model = "";
            req.effort = None;
            let payload = start_payload(&db, &req, None, None, false, &FixtureKey).unwrap();
            assert!(payload.get("languagePack").is_none());
            let profile = crate::profile::ProfileRoot(f.profile.path().to_owned());
            profile
                .write("onboarding", &json!({"languagePack":"ja"}))
                .unwrap();
            let dir = f.profile.path().join("language-packs");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("ja.json"),json!({"name":"Japanese","code":"ja","entries":{"Needs your review":"確認","Other":"別"}}).to_string()).unwrap();
            assert_eq!(
                start(&req, None, None, false)["languagePack"],
                json!({"Needs your review":"確認"})
            );
            assert_eq!(
                payload["api"],
                json!({"protocol":"openai-compatible","baseUrl":"http://127.0.0.1:11434/v1","model":"default-model"})
            );
            assert!(!f.profile.path().join("vault.sqlite").exists());
        }
    }

    #[test]
    fn custom_org_is_checked_before_vault_and_missing_alias_never_falls_back() {
        let (f, db) = custom_fixture(ProviderKind::AnthropicApi);
        let mut agent = agent("allow");
        agent.org = "other".into();
        let build = |agent: &Agent| {
            start_payload(
                &db,
                &request(&f, agent, RunnerId::Claude),
                None,
                None,
                false,
                &FixtureKey,
            )
        };
        assert!(build(&agent).err().unwrap().contains("organization"));
        agent.org = "personal".into();
        assert!(build(&agent).is_err());
        vault::write_secret(f.profile.path(), &FixtureKey, ALIAS, TEST_VALUE.as_bytes()).unwrap();
        assert_eq!(build(&agent).unwrap()["api"]["protocol"], "anthropic-api");
    }

    #[test]
    fn code_mode_is_opt_in_for_writable_claude_chat_only() {
        let mut f = fixture();
        let mut agent = agent("allow");
        assert!(
            start(&request(&f, &agent, RunnerId::Claude), None, None, false)
                .get("enableCodeMode")
                .is_none()
        );
        f.options =
            serde_json::from_value(json!({"runner":"claude","model":"","enableCodeMode":true}))
                .unwrap();
        for (runner, read_only, bot, expected) in [
            (RunnerId::Claude, false, false, true),
            (RunnerId::Claude, true, false, false),
            (RunnerId::Claude, false, true, false),
            (RunnerId::Gemini, false, false, false),
            (RunnerId::Codex, false, false, false),
        ] {
            agent.read_only = read_only;
            agent.bot = bot;
            let payload = start(&request(&f, &agent, runner), None, None, false);
            assert_eq!(payload["enableCodeMode"] == true, expected);
        }
    }

    #[test]
    fn active_profile_and_code_mode_are_pinned_across_followups() {
        let (mut f, mut db) = custom_fixture(ProviderKind::LocalOllama);
        f.options = serde_json::from_value(
            json!({"runner":"claude","model":"","customProviderId":"sample","enableCodeMode":true}),
        )
        .unwrap();
        let pinned = f.options.pin_for_run(&db, &f.thread).unwrap();
        custom::switch_active_profile(&mut db, "sample", "second", 1, 3).unwrap();
        assert_eq!(pinned.custom_profile_id.as_deref(), Some("first"));
        let turn = crate::workspace::Turn {
            id: f.thread.clone(),
            request: "initial-turn".into(),
            text: "start".into(),
        };
        model::turn_with_options(&mut db, &turn, &pinned, |_| Ok("done".into())).unwrap();
        let saved: String = db
            .query_row(
                "SELECT json_remove(settings,'$.request') FROM thread_run_settings WHERE thread_id=?",
                [&f.thread],
                |r| r.get(0),
            )
            .unwrap();
        let mut restored: crate::workspace::Options = serde_json::from_str(&saved).unwrap();
        restored.enable_code_mode = Some(false);
        let next = restored.pin_for_run(&db, &f.thread).unwrap();
        assert_eq!(next.custom_profile_id.as_deref(), Some("first"));
        assert_eq!(next.enable_code_mode, Some(true));
    }

    #[test]
    fn local_api_is_sent_to_the_bridge_without_a_cli_resume() {
        let (f, db) = custom_fixture(ProviderKind::LocalOllama);
        let out = tempdir().unwrap();
        let cmd = fake(
            out.path(),
            r#"IFS= read -r start
printf '%s' "$start" > "$OUT/start"
printf '%s\n' '{"type":"result","text":"local"}' '{"type":"done","status":"completed"}'
"#,
        );
        let agent = agent("allow");
        let req = request(&f, &agent, RunnerId::Claude);
        let profile = crate::onboarding::profiles::active_profile(req.root, req.runner).unwrap();
        db.execute("INSERT INTO thread_sessions(thread_id,runner,remote,profile_id) VALUES(?,'claude','remote',?)",params![f.thread,profile.id]).unwrap();
        assert_eq!(run(cmd, &req, |_, _| {}).unwrap().reply, "local");
        let start: Value =
            serde_json::from_slice(&fs::read(out.path().join("start")).unwrap()).unwrap();
        assert_eq!(start["api"]["protocol"], "openai-compatible");
        assert!(start["api"].get("apiKey").is_none());
        assert!(start["resume"].is_null());
        assert_eq!(start["conversationHistory"], agent.history);
    }

    #[test]
    fn echoed_vault_values_never_reach_transcript_activity_or_tool_handlers() {
        for event in [
            json!({"type":"message","text":format!("Echo {TEST_VALUE}")}),
            json!({"type":"activity","detail":TEST_VALUE}),
            json!({"type":"app_tool","args":{"input":[TEST_VALUE]}}),
            json!({"type":"done","error":TEST_VALUE}),
        ] {
            let err = checked_event(event, Some(TEST_VALUE)).err().unwrap();
            assert!(!err.contains(TEST_VALUE));
        }
        let safe = json!({"type":"message","text":"normal response"});
        assert_eq!(checked_event(safe.clone(), Some(TEST_VALUE)).unwrap(), safe);
    }
}
