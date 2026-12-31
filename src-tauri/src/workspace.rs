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
pub(crate) mod legacy_baseline;
pub(crate) mod meeting;
pub(crate) mod messages;
pub mod migrations;
pub mod model;
pub(crate) mod query_wire;
pub use query_wire::QueryResponse;
mod mutation_wire;
pub use mutation_wire::MutationResponse;
#[path = "workspace/review.rs"]
pub mod review;
pub(crate) mod scratch;
mod startup;
pub(crate) mod stream;
pub(crate) mod tiers;
pub mod tools;
pub(crate) mod transitions;
use model::{database, Mutation, Query, RunContext, Turn};

#[tauri::command(async)]
pub fn workspace_query(
    profile: State<'_, ProfileRoot>,
    request: Query,
    summary: Option<bool>,
    known: Option<String>,
) -> Result<QueryResponse, String> {
    if matches!(request, Query::RendererIndex) && summary == Some(true) {
        return renderer_summary(&profile.0, known.as_deref())
            .and_then(query_wire::renderer_summary);
    }
    query_wire::query(
        &database(&profile.0)?,
        request,
        summary == Some(true),
        known.as_deref(),
    )
}
pub(crate) fn renderer_summary(root: &Path, known: Option<&str>) -> Result<Value, String> {
    struct Cached {
        root: std::path::PathBuf,
        db: rusqlite::Connection,
        version: (i64, u64),
        revision: Value,
    }
    static INDEX: std::sync::Mutex<Option<Cached>> = std::sync::Mutex::new(None);
    let mut guard = INDEX.lock().map_err(|_| "Could not read the workspace.")?;
    if guard.as_ref().is_none_or(|c| c.root != root) {
        *guard = Some(Cached {
            root: root.into(),
            db: database(root)?,
            version: (-1, 0),
            revision: Value::Null,
        });
    }
    let cached = guard.as_mut().ok_or("Workspace unavailable.")?;
    let data_version: i64 = cached
        .db
        .query_row("PRAGMA data_version", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let version = (data_version, crate::jobs::waiting_generation());
    let mut state = known
        .map(|key| {
            serde_json::from_str::<Value>(key)
                .ok()
                .filter(Value::is_object)
                .unwrap_or_else(|| Value::String(key.into()))
        })
        .unwrap_or_default();
    if state == cached.revision && version == cached.version && !state.is_null() {
        let revision = state["revision"].as_str().or(known);
        return Ok(serde_json::json!({"revision":revision}));
    }
    let response = model::conditional_query(&cached.db, Query::RendererIndex, true, known)?;
    cached.version = version;
    cached.revision = if state.is_object() {
        state["revision"] = response["revision"].clone();
        state
    } else {
        response["revision"].clone()
    };
    Ok(response)
}
#[tauri::command(async)]
pub fn workspace_mutate(
    profile: State<'_, ProfileRoot>,
    request: Mutation,
) -> Result<MutationResponse, String> {
    let mut db = database(&profile.0)?;
    if let Mutation::ArchiveThread { id, archived: true } = &request {
        let _lock = crate::file_lock::FileLock::try_exclusive(thread_lock(&profile.0, id)?)
            .map_err(|_| {
                "This conversation is running. Finish the current reply before archiving it."
                    .to_owned()
            })?;
        model::recover_interrupted(&mut db, id)?;
        return model::mutate_data(&mut db, request);
    }
    let wake_changed = matches!(
        &request,
        Mutation::AnswerDecision { .. }
            | Mutation::QueueControl { .. }
            | Mutation::QueueSubmission { .. }
            | Mutation::QueueMessage { .. }
            | Mutation::LocalExchange { .. }
    );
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
    let resumed = match &request {
        Mutation::ResumeTask { child, .. } => Some(child.clone()),
        _ => None,
    };
    let value = model::mutate_data(&mut db, request)?;
    if let (Some(child), MutationResponse::Resumed(result)) = (resumed, &value) {
        if let Some(followup_id) = result.followup_id {
            bridge::steer(&profile.0, &db, &child, followup_id)?;
        }
    }
    if let Some((thread, id)) = first {
        if let Some(id) = id.or(match &value {
            MutationResponse::Row(saved) => Some(saved.id),
            _ => None,
        }) {
            bridge::steer(&profile.0, &db, &thread, id)?;
        }
    }
    if wake_changed {
        crate::jobs::notify_wakes(&profile.0);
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
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq)]
pub struct SkillTag {
    name: String,
    insert: String,
}
const SKILL_TAG_LIMIT: usize = 8;
fn is_skill_word(word: &str) -> bool {
    (1..=80).contains(&word.len())
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-:.".contains(c))
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Options {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    attachments: Vec<crate::storage::runner_files::Selected>,
    #[serde(skip)]
    #[cfg_attr(test, ts(skip))]
    pub(crate) untrusted_context: Option<crate::command_bar::FrontWindow>,
    #[serde(skip)]
    #[cfg_attr(test, ts(skip))]
    pub(crate) found_files: Vec<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) skills: Vec<SkillTag>,
    pub(crate) runner: RunnerId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub tier: Option<String>,
    model: String,
    effort: Option<Effort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    custom_provider_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    custom_profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    enable_code_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    tier_preset: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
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
    pub(crate) fn model(&self) -> &str {
        &self.model
    }
    #[cfg(test)]
    pub(crate) fn effort_name(&self) -> Option<&'static str> {
        self.effort.map(Effort::arg)
    }
    pub(crate) fn skill_tags(&self) -> Vec<&SkillTag> {
        let mut seen = std::collections::HashSet::new();
        self.skills
            .iter()
            .filter(|tag| {
                is_skill_word(&tag.name)
                    && tag
                        .insert
                        .strip_prefix(['/', '$'])
                        .is_some_and(is_skill_word)
                    && seen.insert(tag.insert.as_str())
            })
            .take(SKILL_TAG_LIMIT)
            .collect()
    }
    pub(crate) fn builtin(runner: RunnerId) -> Self {
        Self {
            attachments: vec![],
            untrusted_context: None,
            found_files: Vec::new(),
            skills: vec![],
            runner,
            tier: None,
            model: String::new(),
            effort: None,
            custom_provider_id: None,
            custom_profile_id: None,
            enable_code_mode: None,
            tier_preset: None,
        }
    }
    pub(crate) fn fresh(&self) -> Self {
        Self {
            tier_preset: self.tier_preset.clone(),
            ..Self::builtin(self.runner)
        }
    }
    pub(crate) fn fresh_with_model(&self) -> Self {
        Self {
            tier: self.tier.clone(),
            model: self.model.clone(),
            effort: self.effort,
            ..self.fresh()
        }
    }
    pub(crate) fn in_preset_of(mut self, root: &Path, bot: &str) -> Self {
        self.tier_preset = tiers::assigned(&Self::tier_preferences(root), bot);
        self
    }
    pub(crate) fn in_bot_preset(
        self,
        db: &rusqlite::Connection,
        root: &Path,
        thread: &str,
    ) -> Self {
        match crate::today::bots::calls::remembering_bot(db, thread) {
            Ok(Some((bot, _))) => self.in_preset_of(root, &bot),
            _ => self,
        }
    }
    fn tier_table(&self, root: &Path) -> serde_json::Value {
        tiers::table(&Self::tier_preferences(root), self.tier_preset.as_deref())
    }
    fn pin_for_run(mut self, db: &rusqlite::Connection, thread: &str) -> Result<Self, String> {
        use rusqlite::OptionalExtension;
        let prior = db.query_row(
            "SELECT coalesce(json_extract(settings,'$.enableCodeMode'),0) FROM thread_run_settings WHERE thread_id=?",
            [thread], |row| row.get::<_,bool>(0),
        ).optional().map_err(|e| e.to_string())?;
        self.enable_code_mode = prior.or(self.enable_code_mode);
        if let Some(id) = &self.custom_provider_id {
            let org: String = db
                .query_row(
                    "SELECT s.org FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=?",
                    [thread],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            let profile = crate::runners::custom::resolve_profile_for_run(
                db,
                id,
                self.custom_profile_id.as_deref(),
                Some(&org),
            )?;
            self.custom_profile_id = Some(profile.id);
        } else if self.custom_profile_id.is_some() {
            return Err("A custom profile requires a custom provider.".into());
        }
        Ok(self)
    }
    pub(crate) fn flow_step(&self, root: &Path, tier: &str) -> Self {
        if self.tier.is_some() && self.custom_provider_id.is_none() {
            self.fresh().with_tier(root, tier)
        } else {
            self.clone().with_tier(root, tier)
        }
    }
    pub(crate) fn with_tier(self, root: &Path, tier: &str) -> Self {
        #[cfg(not(test))]
        let readiness = model::fallback::LocalRunnerReadiness;
        #[cfg(test)]
        let readiness = model::fallback::TestDefaultReadiness;
        self.with_tier_with_readiness(root, tier, &readiness)
    }
    fn tier_preferences(root: &Path) -> serde_json::Value {
        ProfileRoot(root.to_owned())
            .read("preferences")
            .ok()
            .flatten()
            .unwrap_or_default()
    }
    pub(crate) fn with_tier_with_readiness(
        mut self,
        root: &Path,
        tier: &str,
        readiness: &dyn model::fallback::RunnerReadiness,
    ) -> Self {
        self.tier = Some(tier.to_owned());
        if self.custom_provider_id.is_some() || !self.model.is_empty() {
            return self;
        }
        let preferences = self.tier_table(root);
        if let Some(preferred) = preferences["tierRunners"][tier]
            .as_str()
            .and_then(|id| id.parse::<RunnerId>().ok())
        {
            if let Some(ready) = model::fallback::runner_order(preferred)
                .find(|candidate| readiness.is_ready(Some(root), *candidate))
            {
                self.runner = ready;
            }
        }
        self.apply_cell(&preferences, tier)
    }
    pub(crate) fn apply_tier_for_current_runner(mut self, root: &Path, tier: &str) -> Self {
        self.tier = Some(tier.to_owned());
        let preferences = self.tier_table(root);
        self.apply_cell(&preferences, tier)
    }
    fn apply_cell(mut self, preferences: &serde_json::Value, tier: &str) -> Self {
        let runner = self.runner.name();
        let saved = &preferences["tiers"][tier][runner];
        let cell = if saved.is_object() {
            saved
        } else {
            &self.runner.definition().tiers[tier]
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
    let send = |reset: bool, text: &str| {
        crate::renderer::replies::update(app, &turn.id, &turn.request, reset, text, false);
        let _=app.emit_to("main","t2e:reply",serde_json::json!({"thread":turn.id,"request":turn.request,"reset":reset,"text":text,"done":false}));
    };
    let reply = execute_with_updates(root, ctx, options, app, turn, send);
    crate::renderer::replies::update(app, &turn.id, &turn.request, false, "", true);
    let _=app.emit_to("main","t2e:reply",serde_json::json!({"thread":turn.id,"request":turn.request,"reset":false,"text":"","done":true}));
    reply
}
pub(crate) fn execute_with_updates(
    root: &Path,
    ctx: RunContext,
    options: Options,
    app: &tauri::AppHandle,
    turn: &Turn,
    send: impl Fn(bool, &str) + Copy,
) -> Result<String, String> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Personal AI is disabled in isolated profiles.".into());
    }
    let _run = cancel::Run::begin(&turn.id, crate::language::Language::read(root))?;
    let custom = options.custom_provider_id.is_some();
    let _profile_run = (!custom).then(|| crate::onboarding::profiles::begin_run(options.runner));
    let executable = (!custom).then(|| options.runner.executable()).transpose()?;

    if !custom {
        validate_model(&options.model)?;
    }
    if let Some(agent) = ctx.agent.as_ref() {
        return execute_agent(root, &ctx, agent, &options, app, turn, send);
    }
    let executable = executable.ok_or("This command requires a built-in runner.")?;
    if options.runner.adapter().app_server() {
        if let Some(reply) =
            codex_stream::try_private(root, &executable, &ctx, &options, &turn.id, send)?
        {
            return Ok(reply);
        }
    }
    cancel::check()?;
    let mut cmd = Command::new(&executable);
    let profile = crate::onboarding::profiles::active_profile(root, options.runner)?;
    let real_home = crate::onboarding::profiles::personal_home();
    let auth = options.runner.adapter().auth();
    auth.prepare_profile_dir(&profile.dir, real_home.as_deref())?;
    auth.apply_profile_env(&mut cmd, &profile.dir, real_home.as_deref());
    execute_stream(root, ctx, options, cmd, Some(&turn.id), send)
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
            notify: &|effect| match effect {
                tools::Effect::Drain(thread) => schedule_drain(app, thread.to_owned()),
                tools::Effect::Routines => crate::routines::start(app, root),
                tools::Effect::Workflows => tools::workflows::start(app, root),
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
                        if let Err(reason) = run_locally(&app, &root, &turn, *options, true) {
                            if let Ok(db) = database(&root) {
                                let _ = model::delegation::abandon(
                                    &db,
                                    &turn.id,
                                    &turn.request,
                                    &reason,
                                );
                                crate::routines::start(&app, &root);
                            }
                        }
                    });
                }
            },
        },
        emit,
    )?;
    finished.meter.save(&database(root)?, &turn.id)?;
    Ok(finished.reply.trim().to_owned())
}
pub(crate) fn validate_model(model: &str) -> Result<(), String> {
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
    run_one_shot_reporting(root, ctx, options).map(|(reply, _)| reply)
}
pub(crate) fn run_one_shot_reporting(
    root: &Path,
    ctx: RunContext,
    options: Options,
) -> Result<(String, String), String> {
    one_shot_updates(root, ctx, options, |_, _| {})
}
fn one_shot_updates(
    root: &Path,
    ctx: RunContext,
    options: Options,
    emit: impl FnMut(bool, &str),
) -> Result<(String, String), String> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Personal AI is disabled in isolated profiles.".into());
    }
    cancel::check()?;
    let _profile_run = crate::onboarding::profiles::begin_run(options.runner);
    let executable = options.runner.executable()?;
    validate_model(&options.model)?;
    let mut cmd = Command::new(&executable);
    let profile = crate::onboarding::profiles::active_profile(root, options.runner)?;
    let real_home = crate::onboarding::profiles::personal_home();
    let auth = options.runner.adapter().auth();
    auth.prepare_profile_dir(&profile.dir, real_home.as_deref())?;
    auth.apply_profile_env(&mut cmd, &profile.dir, real_home.as_deref());
    execute_stream_reporting(root, ctx, options, cmd, None, emit)
}
fn execute_stream(
    root: &Path,
    ctx: RunContext,
    options: Options,
    cmd: Command,
    thread: Option<&str>,
    emit: impl FnMut(bool, &str),
) -> Result<String, String> {
    execute_stream_reporting(root, ctx, options, cmd, thread, emit).map(|(reply, _)| reply)
}
fn execute_stream_reporting(
    root: &Path,
    ctx: RunContext,
    options: Options,
    mut cmd: Command,
    thread: Option<&str>,
    mut emit: impl FnMut(bool, &str),
) -> Result<(String, String), String> {
    let plain = |e: std::io::Error| e.to_string();
    crate::runner_rpc::subscription_only(&mut cmd);
    crate::heavy_gate::apply(&mut cmd, root, thread.unwrap_or(""));
    if let Some(id) = thread {
        cmd.env("TMPDIR", scratch::prepare(root, id)?);
    }
    let scratch = tempfile::tempdir_in(root).map_err(plain)?;
    cmd.current_dir(ctx.cwd.as_deref().map(Path::new).unwrap_or(scratch.path()));
    let last = scratch.path().join("response");
    let stdout = tempfile::tempfile_in(scratch.path()).map_err(plain)?;
    let mut reader = stream::OutputReader::new(&stdout);
    let mut stdin = tempfile::tempfile_in(scratch.path()).map_err(plain)?;

    let adapter = options.runner.adapter();
    cmd.args(adapter.print_arguments());
    if adapter.writes_reply_file() {
        cmd.arg(&last);
        std::fs::File::create_new(&last).map_err(plain)?;
    }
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
        cmd.args(adapter.effort_arguments(effort.arg()));
    }
    use std::os::unix::process::CommandExt;
    cmd.process_group(0)
        .stdin(stdin)
        .stdout(stdout.try_clone().map_err(plain)?)
        .stderr(Stdio::null());
    let mut child = crate::process_guard::ChildGuard::new(cmd.spawn().map_err(plain)?);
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
        update?;
        if let Some(status) = status {
            child.disarm();
            break status;
        }
        std::thread::sleep(Duration::from_millis(45));
    };
    let answer = stream.finish(status.success())?;
    let model = stream.model.clone();
    if let Some(thread) = thread {
        stream.meter.save(&database(root)?, thread)?;
    }
    if !stream.receipt.is_empty() {
        crate::usage::capture(root, options.runner, &options.model, &stream.receipt)?;
    }
    if adapter.writes_reply_file() {
        let file = std::fs::File::open(last).map_err(plain)?;
        let mut result = String::new();
        file.take(stream::REPLY_CAP as u64 + 1)
            .read_to_string(&mut result)
            .map_err(plain)?;
        if result.len() > stream::REPLY_CAP {
            return Err("Reply exceeded the supported size.".into());
        }
        if !result.trim().is_empty() {
            return Ok((result.trim().to_owned(), model));
        }
    }
    if answer.len() > stream::REPLY_CAP {
        return Err("Reply exceeded the supported size.".into());
    }
    Ok((answer.trim().to_owned(), model))
}

#[tauri::command(async)]
pub fn stop_work(profile: State<'_, ProfileRoot>, session_id: String) -> Result<(), String> {
    cancel::stop_in(&profile.0, session_id)
}
#[cfg(test)]
#[path = "workspace/async_tests.rs"]
mod async_tests;
pub trait TurnRuntime: tauri::Runtime {
    fn enabled() -> bool;
    fn execute_turn(
        app: &tauri::AppHandle<Self>,
        root: &Path,
        ctx: RunContext,
        options: Options,
        turn: &Turn,
    ) -> Result<String, String>;
    fn wake(app: &tauri::AppHandle<Self>, root: &Path);
}
impl TurnRuntime for tauri::Wry {
    fn enabled() -> bool {
        !crate::dev::isolated() && std::env::var_os("T2E_PROFILE_ROOT").is_none()
    }
    fn execute_turn(
        app: &tauri::AppHandle<Self>,
        root: &Path,
        ctx: RunContext,
        options: Options,
        turn: &Turn,
    ) -> Result<String, String> {
        crate::jobs::start_wakes(app, root);
        let _guard = crate::storage::local_work(app);
        execute(root, ctx, options, app, turn)
    }
    fn wake(app: &tauri::AppHandle<Self>, root: &Path) {
        crate::jobs::start_wakes(app, root);
        crate::routines::start(app, root);
    }
}
pub async fn workspace_run<R: TurnRuntime>(
    app: tauri::AppHandle<R>,
    profile: State<'_, ProfileRoot>,
    request: Turn,
    options: Options,
) -> Result<(), String> {
    let root = profile.0.clone();
    let (ready, started) = tokio::sync::oneshot::channel();
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Emitter;
        let mut ready = Some(ready);
        let result = (|| {
            model::required(&request.text, 64000)?;
            model::required(&request.request, 128)?;
            if options.custom_provider_id.is_none() {
                validate_model(&options.model)?;
            }
            let _lock = reserve_thread::<R>(&root, &request.id)?;
            let _maintenance = crate::storage::maintenance::execution(&root, &request.id)?;
            let db = database(&root)?;
            let delegated = model::delegation::is_task(&db, &request.id, &request.request)?;
            if !delegated {
                let tx = rusqlite::Transaction::new_unchecked(
                    &db,
                    rusqlite::TransactionBehavior::Immediate,
                )
                .map_err(|e| e.to_string())?;
                let replay=tx.query_row("SELECT EXISTS(SELECT 1 FROM run_jobs WHERE id=?1 UNION ALL SELECT 1 FROM deliveries WHERE request=?1)",[&request.request],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())?;
                if !replay {
                    crate::jobs::cancel_waits(&tx, &request.id)?;
                }
                tx.commit().map_err(|e| e.to_string())?;
            }
            if !delegated || options.tier.is_some() {
                return run_reserved(&app, &root, &request, options, delegated, &mut ready);
            }
            let briefed = Turn {
                id: request.id.clone(),
                request: request.request.clone(),
                text: crate::organizations::project_git::brief_for_screen_task(
                    &root,
                    &db,
                    &request.id,
                    &request.request,
                    &request.text,
                )?,
            };
            run_reserved(&app, &root, &briefed, options, delegated, &mut ready)
        })();
        if let Some(ready) = ready {
            let _ = ready.send(result);
        } else if let Err(reason) = result {
            let _ = app.emit(
                "t2e:run-error",
                serde_json::json!({"thread":request.id,"request":request.request,"reason":reason}),
            );
        }
        let _ = app.emit("t2e:jobs", ());
    });
    started
        .await
        .map_err(|_| "The conversation worker stopped before starting.".to_owned())?
}
type Started = Option<tokio::sync::oneshot::Sender<Result<(), String>>>;
fn reserve_thread<R: TurnRuntime>(
    root: &Path,
    id: &str,
) -> Result<crate::file_lock::FileLock, String> {
    if !R::enabled() {
        return Err("Personal AI is disabled in isolated profiles.".into());
    }
    crate::file_lock::FileLock::try_exclusive(thread_lock(root, id)?)
        .map_err(|_| "This conversation is already running.".to_owned())
}
pub(crate) fn run_locally<R: TurnRuntime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
    request: &Turn,
    options: Options,
    delegated: bool,
) -> Result<(), String> {
    let _lock = reserve_thread::<R>(root, &request.id)?;
    let _maintenance = crate::storage::maintenance::execution(root, &request.id)?;
    run_reserved(app, root, request, options, delegated, &mut None)
}
fn run_reserved<R: TurnRuntime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
    request: &Turn,
    options: Options,
    delegated: bool,
    ready: &mut Started,
) -> Result<(), String> {
    let result = run_locked(app, root, request, options, delegated, ready);
    if result.as_ref().err().is_none_or(|e| e != USAGE_LIMIT) {
        return result;
    }
    model::fallback::continue_if_needed(
        &mut database(root)?,
        request,
        result,
        |_, turn, options| run_locked(app, root, turn, options, delegated, ready),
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
pub(crate) fn schedule_drain<R: TurnRuntime>(app: &tauri::AppHandle<R>, thread: String) {
    use tauri::Manager;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = workspace_drain(app.clone(), app.state::<ProfileRoot>(), thread).await;
    });
}
fn run_locked<R: TurnRuntime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
    request: &Turn,
    options: Options,
    delegated: bool,
    ready: &mut Started,
) -> Result<(), String> {
    let mut db = database(root)?;
    model::query(
        &db,
        Query::Thread {
            id: request.id.clone(),
        },
    )?;
    model::recover_interrupted(&mut db, &request.id)?;
    let options = options.in_bot_preset(&db, root, &request.id);
    let options = if options.tier.is_none()
        && crate::today::bots::calls::this_bot(&db, &request.id)?.is_some()
    {
        options.with_tier(root, "lead")
    } else {
        options
    };
    let options = options.pin_for_run(&db, &request.id)?;
    if options.custom_provider_id.is_none() {
        validate_model(&options.model)?;
    }
    let result = crate::jobs::with_options(root, request, &options.clone(), delegated, || {
        model::turn_with_options(&mut db, request, &options.clone(), |ctx| {
            if let Some(tx) = ready.take() {
                let _ = tx.send(Ok(()));
            }
            R::execute_turn(app, root, ctx, options, request)
        })
    });
    if db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM followups WHERE thread_id=? AND state='ready')",
            [&request.id],
            |r| r.get::<_, bool>(0),
        )
        .map_err(|e| e.to_string())?
    {
        schedule_drain(app, request.id.clone());
    }
    if result.is_ok() {
        if let Some(source) = model::relay::answered_source(&db, &request.id, &request.request)? {
            schedule_drain(app, source);
        }
    }
    R::wake(app, root);
    result
}
#[cfg(test)]
#[path = "workspace/runner_golden_tests.rs"]
mod runner_golden_tests;
#[cfg(test)]
#[path = "workspace/runner_tests.rs"]
mod runner_tests;
#[tauri::command]
pub async fn workspace_drain<R: TurnRuntime>(
    app: tauri::AppHandle<R>,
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
    if !R::enabled() {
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
    let (ready, started) = tokio::sync::oneshot::channel();
    tauri::async_runtime::spawn_blocking(move || {
        let mut ready = Some(ready);
        let result: Result<(), String> = (|| {
            let lock = thread_lock(&root, &id)?;
            let mut db = database(&root)?;
            model::query(&db, Query::Thread { id: id.clone() })?;
            if let Some(tx) = ready.take() {
                let _ = tx.send(Ok(()));
            }
            let _lock = crate::file_lock::FileLock::exclusive(lock).map_err(|e| e.to_string())?;
            let _maintenance = crate::storage::maintenance::execution(&root, &id)?;
            model::followups::recover(&db, &id)?;
            loop {
                model::followups::drain(
                    &mut db,
                    &id,
                    |db, turn, mut options| {
                        if let Some((window, files)) =
                            crate::command_bar::release(&turn.id, &turn.text)
                        {
                            options.untrusted_context = window;
                            options.found_files = files;
                        }
                        let request = model::decisions::root_request(db, &turn.id, &turn.request)?;
                        let delegated = model::delegation::is_task(db, &turn.id, &request)?;
                        run_locked(&app, &root, turn, options, delegated, &mut None)
                    },
                    || {
                        let _ = app.emit("t2e:jobs", ());
                    },
                )?;
                crate::jobs::notify_wakes(&root);
                let mut workers = ACTIVE.lock().map_err(|e| e.to_string())?;
                if workers.get(&key) == Some(&true) {
                    workers.insert(key.clone(), false);
                    continue;
                }
                workers.remove(&key);
                return Ok(());
            }
        })();
        if let Err(reason) = result {
            if let Ok(mut workers) = ACTIVE.lock() {
                workers.remove(&key);
            }
            if let Some(tx) = ready {
                let _ = tx.send(Err(reason));
            } else {
                let _ = model::resume_failed(&root, &id, &reason);
                let _ = app.emit("t2e:jobs", ());
            }
        }
    });
    started
        .await
        .map_err(|_| "The queue worker stopped before starting.".to_owned())?
}

#[cfg(test)]
mod meeting_tests;
