pub mod cancel;
use crate::{onboarding::RunnerId, profile::ProfileRoot};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs::OpenOptions,
    io::{Read, Seek, Write},
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use tauri::State;
pub const USAGE_LIMIT: &str = "Subscription usage limit reached.";
pub(crate) mod bridge;
mod codex_stream;
pub mod dev_servers;
pub mod model;
#[path = "workspace/review.rs"]
pub mod review;
mod stream;
mod tiers;
pub mod tools;
use model::{database, Mutation, Query, RunContext, Turn};

#[tauri::command]
pub fn workspace_query(
    profile: State<'_, ProfileRoot>,
    request: Query,
    summary: Option<bool>,
    known: Option<String>,
) -> Result<Value, String> {
    if matches!(request, Query::RendererIndex) && summary == Some(true) {
        return renderer_summary(&profile.0, known.as_deref());
    }
    model::conditional_query(
        &database(&profile.0)?,
        request,
        summary == Some(true),
        known.as_deref(),
    )
}
fn renderer_summary(root: &Path, known: Option<&str>) -> Result<Value, String> {
    struct Cached {
        root: std::path::PathBuf,
        db: rusqlite::Connection,
        version: i64,
        revision: String,
    }
    static INDEX: std::sync::Mutex<Option<Cached>> = std::sync::Mutex::new(None);
    let mut guard = INDEX.lock().map_err(|_| "Could not read the workspace.")?;
    if guard.as_ref().is_none_or(|c| c.root != root) {
        *guard = Some(Cached {
            root: root.into(),
            db: database(root)?,
            version: -1,
            revision: String::new(),
        });
    }
    let cached = guard.as_mut().ok_or("Workspace unavailable.")?;
    let version: i64 = cached
        .db
        .query_row("PRAGMA data_version", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if known == Some(&cached.revision) && version == cached.version {
        return Ok(serde_json::json!({"revision": cached.revision}));
    }
    let response = model::conditional_query(&cached.db, Query::RendererIndex, true, known)?;
    cached.version = version;
    cached.revision = response["revision"]
        .as_str()
        .ok_or("Missing workspace revision.")?
        .to_owned();
    Ok(response)
}
#[tauri::command]
pub fn workspace_mutate<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    processes: State<'_, crate::organizations::process::Processes>,
    profile: State<'_, ProfileRoot>,
    request: Mutation,
) -> Result<Value, String> {
    let mut db = database(&profile.0)?;
    if let Mutation::ArchiveThread { id, archived: true } = &request {
        let lock = thread_lock(&profile.0, id)?;
        lock.try_lock().map_err(|_| {
            "This conversation is running. Finish the current reply before archiving it.".to_owned()
        })?;
        model::recover_interrupted(&mut db, id)?;
        return processes.mutate(&mut db, request);
    }
    let journal = matches!(
        &request,
        Mutation::SaveEntry { .. } | Mutation::DeleteEntry { .. }
    );
    let decision = matches!(&request, Mutation::AnswerDecision { .. });
    let first = match &request {
        Mutation::QueueControl {
            thread,
            id,
            op: model::followups::Control::First,
            ..
        } => Some((thread.clone(), Some(*id))),
        Mutation::QueueSubmission {
            thread,
            first: true,
            ..
        } => Some((thread.clone(), None)),
        _ => None,
    };
    let value = processes.mutate(&mut db, request)?;
    if let Some((thread, id)) = first {
        if let Some(id) = id.or_else(|| value["id"].as_i64()) {
            bridge::steer(&profile.0, &db, &thread, id)?;
        }
    }
    if decision {
        crate::jobs::notify_wakes(&profile.0);
    }
    if journal {
        use tauri::Emitter;
        let _ = app.emit("t2e:journal-scheduled", ());
    }
    Ok(value)
}
#[tauri::command]
pub async fn workspace_pick_folder() -> Result<Option<String>, String> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Use a fixture path in an isolated profile.".into());
    }
    Ok(rfd::AsyncFileDialog::new()
        .pick_folder()
        .await
        .map(|f| f.path().to_string_lossy().into_owned()))
}
#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Options {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    attachments: Vec<crate::storage::runner_files::Selected>,
    pub(crate) runner: RunnerId,
    model: String,
    effort: Option<Effort>,
}
#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Effort {
    None,
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
    Ultra,
}
impl Options {
    #[cfg(test)]
    pub(crate) fn model(&self) -> &str {
        &self.model
    }
    #[cfg(test)]
    pub(crate) fn effort_name(&self) -> Option<&'static str> {
        self.effort.map(Effort::arg)
    }
    pub(crate) fn fresh(&self) -> Self {
        Self {
            attachments: vec![],
            runner: self.runner,
            model: String::new(),
            effort: None,
        }
    }
    pub(crate) fn with_tier(mut self, root: &Path, tier: &str) -> Self {
        if !self.model.is_empty() {
            return self;
        }
        let preferences = ProfileRoot(root.to_owned())
            .read("preferences")
            .ok()
            .flatten()
            .unwrap_or_default();
        let runner = serde_json::to_value(self.runner)
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default();
        let defaults: serde_json::Value =
            serde_json::from_str(include_str!("../../desktop-ui/src/lib/tier-defaults.json"))
                .unwrap_or_default();
        let saved = &preferences["tiers"][tier][&runner];
        let cell = if saved.is_object() {
            saved
        } else {
            &defaults[tier][&runner]
        };
        let text =
            |value: &serde_json::Value| value.as_str().map(str::trim).unwrap_or("").to_owned();
        let (family, effort, fallback) = (
            text(&cell["model"]),
            text(&cell["effort"]),
            text(&cell["fallback"]),
        );
        let fallback = Some(fallback.as_str()).filter(|f| !f.is_empty());
        let models = if tiers::needs_catalog(self.runner, &family, fallback) {
            tiers::catalog(self.runner)
        } else {
            vec![]
        };
        self.model = tiers::pick(&models, self.runner, &family, fallback).unwrap_or_default();
        if self.effort.is_none() && !effort.is_empty() {
            self.effort = serde_json::from_value(serde_json::json!(effort)).ok();
        }
        self
    }
}
impl Effort {
    fn arg(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
            Self::Max => "max",
            Self::Ultra => "ultra",
        }
    }
}

pub(crate) fn execute(
    root: &Path,
    ctx: RunContext,
    options: Options,
    app: &tauri::AppHandle,
    turn: &Turn,
) -> Result<String, String> {
    use tauri::Emitter;
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Personal AI is disabled in isolated profiles.".into());
    }
    let _run = cancel::Run::begin(&turn.id)?;
    let executable = options.runner.executable()?;
    let send = |reset: bool, text: &str| {
        crate::renderer::replies::update(app, &turn.id, &turn.request, reset, text, false);
        let _=app.emit_to("main","t2e:reply",serde_json::json!({"thread":turn.id,"request":turn.request,"reset":reset,"text":text,"done":false}));
    };
    let reply = (|| {
        validate_model(&options.model)?;
        if let Some(agent) = ctx.agent.as_ref() {
            return execute_agent(root, &ctx, agent, &options, app, turn, send);
        }
        if options.runner == RunnerId::Codex {
            if let Some(reply) =
                codex_stream::try_private(root, &executable, &ctx, &options, &turn.id, send)?
            {
                return Ok(reply);
            }
        }
        cancel::check()?;
        execute_stream(
            root,
            ctx,
            options,
            Command::new(&executable),
            Some(&turn.id),
            send,
        )
    })();
    crate::renderer::replies::update(app, &turn.id, &turn.request, false, "", true);
    let _=app.emit_to("main","t2e:reply",serde_json::json!({"thread":turn.id,"request":turn.request,"reset":false,"text":"","done":true}));
    reply
}
fn execute_agent(
    root: &Path,
    ctx: &RunContext,
    agent: &bridge::Agent,
    options: &Options,
    app: &tauri::AppHandle,
    turn: &Turn,
    emit: impl FnMut(bool, &str),
) -> Result<String, String> {
    let lead;
    let options = if agent.bot {
        lead = options.clone().with_tier(root, "lead");
        &lead
    } else {
        options
    };
    let plain = |e: std::io::Error| e.to_string();
    let bundle = bridge::bundle(app)?;
    let home;
    let cwd = match ctx.cwd.as_deref() {
        Some(path) => Path::new(path),
        None => {
            home = root.join("agent-home").join(&turn.id);
            std::fs::create_dir_all(&home).map_err(plain)?;
            home.as_path()
        }
    };
    let attachments = crate::storage::runner_files::stage(
        root,
        &turn.id,
        &options.attachments,
        &root.join("run-files").join(&turn.id),
    )?;
    let mut cmd = bridge::command(&bundle, root)?;
    let _git = bridge::route_git(
        &mut cmd,
        root,
        &turn.id,
        &|id| {
            crate::organizations::vault::read_secret(
                root,
                &crate::organizations::vault::Keychain,
                id,
            )
        },
        &|name| std::env::var_os(name),
    )?;
    let finished = bridge::run(
        cmd,
        &bridge::Request {
            root,
            thread: &turn.id,
            request: &turn.request,
            runner: options.runner,
            model: &options.model,
            effort: options.effort.map(Effort::arg),
            cwd,
            agent,
            attachments,
            options,
            notify: &|effect| {
                use tauri::Manager;
                match effect {
                    tools::Effect::Drain(thread) => {
                        let app = app.clone();
                        let thread = thread.to_owned();
                        tauri::async_runtime::spawn(async move {
                            let _ =
                                workspace_drain(app.clone(), app.state::<ProfileRoot>(), thread)
                                    .await;
                        });
                    }
                    tools::Effect::Routines => crate::routines::start(app, root),
                    tools::Effect::Start {
                        thread,
                        request,
                        text,
                        options: task,
                    } => {
                        let turn = Turn {
                            id: thread.to_owned(),
                            request: request.to_owned(),
                            text: text.to_owned(),
                        };
                        let (app, root, options) = (app.clone(), root.to_owned(), task);
                        std::thread::spawn(move || {
                            if let Err(reason) = run_locally(&app, &root, &turn, options, true) {
                                if let Ok(db) = database(&root) {
                                    let _ = model::delegation::abandon(
                                        &db,
                                        &turn.id,
                                        &turn.request,
                                        &reason,
                                    );
                                }
                            }
                        });
                    }
                }
            },
        },
        emit,
    )?;
    finished.meter.save(&database(root)?, &turn.id)?;
    Ok(finished.reply.trim().to_owned())
}
fn validate_model(model: &str) -> Result<(), String> {
    if model.len() <= 150
        && model
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.:/".contains(&c))
    {
        Ok(())
    } else {
        Err("Invalid model identifier.".into())
    }
}
#[cfg(test)]
fn execute_with(
    root: &Path,
    ctx: RunContext,
    options: Options,
    cmd: Command,
) -> Result<String, String> {
    execute_stream(root, ctx, options, cmd, None, |_, _| {})
}
pub(crate) fn run_one_shot(
    root: &Path,
    ctx: RunContext,
    options: Options,
) -> Result<String, String> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Personal AI is disabled in isolated profiles.".into());
    }
    cancel::check()?;
    let executable = options.runner.executable()?;
    validate_model(&options.model)?;
    execute_stream(
        root,
        ctx,
        options,
        Command::new(&executable),
        None,
        |_, _| {},
    )
}
fn execute_stream(
    root: &Path,
    ctx: RunContext,
    options: Options,
    mut cmd: Command,
    thread: Option<&str>,
    mut emit: impl FnMut(bool, &str),
) -> Result<String, String> {
    let plain = |e: std::io::Error| e.to_string();
    crate::runner_rpc::subscription_only(&mut cmd);
    let scratch = tempfile::tempdir_in(root).map_err(plain)?;
    cmd.current_dir(ctx.cwd.as_deref().map(Path::new).unwrap_or(scratch.path()));
    let last = scratch.path().join("response");
    let stdout = tempfile::tempfile_in(scratch.path()).map_err(plain)?;
    let mut reader = stream::OutputReader::new(&stdout);
    let mut stdin = tempfile::tempfile_in(scratch.path()).map_err(plain)?;

    match options.runner {
        RunnerId::Claude => {
            cmd.args([
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--no-session-persistence",
                "--tools",
                "",
                "--strict-mcp-config",
            ]);
        }
        RunnerId::Codex => {
            cmd.args([
                "exec",
                "--json",
                "--ignore-user-config",
                "--sandbox",
                "read-only",
                "--ephemeral",
                "--skip-git-repo-check",
                "-o",
            ])
            .arg(&last);
            std::fs::File::create_new(&last).map_err(plain)?;
        }
        RunnerId::Gemini => {
            cmd.args([
                "--print",
                "--mode",
                "plan",
                "--disable-slash-commands",
                "--sandbox",
                "--output-format",
                "stream-json",
            ]);
        }
    };
    let input = crate::storage::runner_files::prepare(
        root,
        thread,
        &options.attachments,
        scratch.path(),
        options.runner,
        &ctx.prompt,
    )?;
    input.configure(&mut cmd);
    stdin.write_all(input.input.as_bytes()).map_err(plain)?;
    stdin.rewind().map_err(plain)?;
    if !options.model.is_empty() {
        validate_model(&options.model)?;
        cmd.arg("--model").arg(&options.model);
    }
    if let Some(effort) = options.effort {
        match options.runner {
            RunnerId::Codex => {
                cmd.arg("-c")
                    .arg(format!("model_reasoning_effort=\"{}\"", effort.arg()));
            }
            _ => {
                cmd.arg("--effort").arg(effort.arg());
            }
        }
    }
    use std::os::unix::process::CommandExt;
    cmd.process_group(0)
        .stdin(stdin)
        .stdout(stdout.try_clone().map_err(plain)?)
        .stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(plain)?;
    let end = Instant::now() + Duration::from_secs(600);
    let mut stream = stream::Stream::new(options.runner);
    let mut pending = Vec::new();
    let status = loop {
        let status = child.try_wait().map_err(plain)?;
        let overflow = stdout.metadata().map_err(plain)?.len() > 16 * 1024 * 1024;
        let update = if let Err(e) = cancel::check() {
            Err(e)
        } else if overflow || Instant::now() >= end {
            Err("AI CLI exceeded the run limit.".to_owned())
        } else {
            stream::pump(
                &mut reader,
                &mut pending,
                status.is_some(),
                &mut stream,
                &mut emit,
            )
        };
        if let Err(e) = update {
            let _ = Command::new("/bin/kill")
                .args(["-KILL", "--", &format!("-{}", child.id())])
                .status();
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
        if let Some(status) = status {
            break status;
        }
        std::thread::sleep(Duration::from_millis(45));
    };
    let answer = stream.finish(status.success())?;
    if let Some(thread) = thread {
        stream.meter.save(&database(root)?, thread)?;
    }
    let provider = match options.runner {
        RunnerId::Claude => "claude",
        RunnerId::Codex => "codex",
        RunnerId::Gemini => "gemini",
    };
    if !stream.receipt.is_empty() {
        crate::usage::capture(root, provider, &options.model, &stream.receipt)?;
    }
    if options.runner == RunnerId::Codex {
        let file = std::fs::File::open(last).map_err(plain)?;
        let mut result = String::new();
        file.take(stream::REPLY_CAP as u64 + 1)
            .read_to_string(&mut result)
            .map_err(plain)?;
        if result.len() > stream::REPLY_CAP {
            return Err("Reply exceeded the supported size.".into());
        }
        if !result.trim().is_empty() {
            return Ok(result.trim().to_owned());
        }
    }
    if answer.len() > stream::REPLY_CAP {
        return Err("Reply exceeded the supported size.".into());
    }
    Ok(answer.trim().to_owned())
}

#[tauri::command]
pub async fn workspace_run(
    app: tauri::AppHandle,
    profile: State<'_, ProfileRoot>,
    request: Turn,
    options: Options,
) -> Result<(), String> {
    let root = profile.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let db = database(&root)?;
        let delegated = model::delegation::is_task(&db, &request.id, &request.request)?;
        run_locally(&app, &root, &request, options, delegated)
    })
    .await
    .map_err(|e| e.to_string())?
}
pub(crate) fn run_locally(
    app: &tauri::AppHandle,
    root: &Path,
    request: &Turn,
    options: Options,
    delegated: bool,
) -> Result<(), String> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Personal AI is disabled in isolated profiles.".into());
    }
    if request.id.len() != 32 || !request.id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid conversation.".into());
    }
    let lock = thread_lock(root, &request.id)?;
    lock.try_lock()
        .map_err(|_| "This conversation is already running.".to_owned())?;
    let result = run_locked(app, root, request, options, delegated);
    if result.as_ref().err().is_none_or(|e| e != USAGE_LIMIT) {
        return result;
    }
    model::fallback::continue_if_needed(
        &mut database(root)?,
        request,
        result,
        |_, turn, options| run_locked(app, root, turn, options, delegated),
    )
}
pub(crate) fn thread_lock(root: &Path, id: &str) -> Result<std::fs::File, String> {
    if id.len() != 32 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid conversation.".into());
    }
    let dir = root.join("running");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join(id))
        .map_err(|e| e.to_string())?;
    Ok(lock)
}
fn run_locked(
    app: &tauri::AppHandle,
    root: &Path,
    request: &Turn,
    options: Options,
    delegated: bool,
) -> Result<(), String> {
    let mut db = database(root)?;
    model::query(
        &db,
        Query::Thread {
            id: request.id.clone(),
        },
    )?;
    model::recover_interrupted(&mut db, &request.id)?;
    let result = crate::jobs::with_options(root, request, &options.clone(), delegated, || {
        let _guard = crate::storage::local_work(app);
        model::turn_with_options(&mut db, request, &options.clone(), |ctx| {
            execute(root, ctx, options, app, request)
        })
    });
    crate::jobs::start_wakes(app, root);
    crate::routines::start(app, root);
    result
}
#[cfg(test)]
#[path = "workspace/runner_tests.rs"]
mod runner_tests;
#[tauri::command]
pub async fn workspace_drain(
    app: tauri::AppHandle,
    profile: State<'_, ProfileRoot>,
    id: String,
) -> Result<(), String> {
    use std::{
        collections::HashMap,
        path::PathBuf,
        sync::{LazyLock, Mutex},
    };
    use tauri::Emitter;
    static ACTIVE: LazyLock<Mutex<HashMap<(PathBuf, String), bool>>> =
        LazyLock::new(Mutex::default);
    if crate::dev::isolated() {
        return Err("Personal AI is disabled in isolated profiles.".into());
    }
    let root = profile.0.clone();
    let key = (root.clone(), id.clone());
    {
        let mut workers = ACTIVE.lock().map_err(|e| e.to_string())?;
        if let Some(pending) = workers.get_mut(&key) {
            *pending = true;
            return Ok(());
        }
        workers.insert(key.clone(), false);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| {
            let lock = thread_lock(&root, &id)?;
            lock.lock().map_err(|e| e.to_string())?;
            let mut db = database(&root)?;
            model::followups::recover(&db, &id)?;
            loop {
                model::followups::drain(
                    &mut db,
                    &id,
                    |db, turn, options| {
                        let request = model::decisions::root_request(db, &turn.id, &turn.request)?;
                        let delegated = model::delegation::is_task(db, &turn.id, &request)?;
                        run_locked(&app, &root, turn, options, delegated)
                    },
                    || {
                        let _ = app.emit("t2e:jobs", ());
                    },
                )?;
                let mut workers = ACTIVE.lock().map_err(|e| e.to_string())?;
                if workers.get(&key) == Some(&true) {
                    workers.insert(key.clone(), false);
                    continue;
                }
                workers.remove(&key);
                return Ok(());
            }
        })();
        if result.is_err() {
            if let Ok(mut workers) = ACTIVE.lock() {
                workers.remove(&key);
            }
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
