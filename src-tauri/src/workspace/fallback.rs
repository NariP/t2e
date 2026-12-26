use super::{error, followups, Result, Turn};
use crate::language::Language;
use crate::{
    onboarding::{
        auth::{auth_adapter, Subscription},
        profiles, RunnerId,
    },
    workspace::Options,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

pub fn continue_prompt(language: Language) -> &'static str {
    language.text(
        "The previous run stopped at its usage limit, so a different runner continues. Don't repeat finished work. Check the chat and task history, then continue what is left.",
        "이전 실행이 사용 한도로 중단돼 실행기를 바꿔 이어서 진행해요. 이미 끝낸 작업은 반복하지 말고, 대화 기록과 작업 기록을 확인해 남은 일을 이어서 해 주세요.",
    )
}

pub struct FallbackContext<'a> {
    pub profile_root: Option<&'a Path>,
    pub current: RunnerId,
    pub tried: &'a [RunnerId],
}

pub trait RunnerReadiness: Send + Sync {
    fn is_ready(&self, profile_root: Option<&Path>, runner: RunnerId) -> bool;
}

pub trait FallbackStrategy: Send + Sync {
    fn select_next(&self, ctx: &FallbackContext<'_>) -> Option<RunnerId>;
}

pub struct LocalRunnerReadiness;

pub(super) fn fixture_allowed(test: bool, isolated: bool, custom_root: bool) -> bool {
    test || isolated || custom_root
}

impl RunnerReadiness for LocalRunnerReadiness {
    fn is_ready(&self, profile_root: Option<&Path>, runner: RunnerId) -> bool {
        let allowed = fixture_allowed(
            cfg!(test),
            crate::dev::isolated(),
            std::env::var_os("T2E_PROFILE_ROOT").is_some(),
        );
        Self::ready_with_probe(profile_root, runner, allowed, || {
            Self::probe(profile_root, runner)
        })
    }
}

impl LocalRunnerReadiness {
    pub(super) fn ready_with_probe(
        profile_root: Option<&Path>,
        runner: RunnerId,
        allowed: bool,
        probe: impl FnOnce() -> bool,
    ) -> bool {
        if let Some(root) = profile_root.filter(|_| allowed) {
            let fixture = root.join("fixture-engines.json");
            if fixture.is_file() {
                return std::fs::read(fixture)
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
                    .is_some_and(|val| {
                        val[runner.name()]["installed"] == true
                            && val[runner.name()]["subscription"] == true
                    });
            }
        }
        probe()
    }

    fn probe(profile_root: Option<&Path>, runner: RunnerId) -> bool {
        let Ok(executable) = runner.executable() else {
            return false;
        };
        let Some(root) = profile_root else {
            return true;
        };
        let Ok(profile) = profiles::active_profile(root, runner) else {
            return false;
        };
        let real_home = profiles::personal_home();
        let adapter = auth_adapter(runner);
        if adapter
            .prepare_profile_dir(&profile.dir, real_home.as_deref())
            .is_err()
        {
            return false;
        }
        adapter
            .check_subscription_in(&executable, &profile.dir, real_home.as_deref())
            .subscription
            == Subscription::Active
    }
}

pub struct ActiveProfileCrossRunnerStrategy<R> {
    readiness: R,
}

impl<R> ActiveProfileCrossRunnerStrategy<R> {
    pub fn new(readiness: R) -> Self {
        Self { readiness }
    }
}

pub(crate) fn runner_order(first: RunnerId) -> impl Iterator<Item = RunnerId> {
    let mut order = RunnerId::ALL;
    order.rotate_left(first.index());
    order.into_iter()
}

impl<R: RunnerReadiness> FallbackStrategy for ActiveProfileCrossRunnerStrategy<R> {
    fn select_next(&self, ctx: &FallbackContext<'_>) -> Option<RunnerId> {
        runner_order(ctx.current)
            .skip(1)
            .filter(|candidate| !ctx.tried.contains(candidate))
            .find(|candidate| self.readiness.is_ready(ctx.profile_root, *candidate))
    }
}

pub struct DisabledFallbackStrategy;

impl FallbackStrategy for DisabledFallbackStrategy {
    fn select_next(&self, _: &FallbackContext<'_>) -> Option<RunnerId> {
        None
    }
}

#[cfg(test)]
pub(crate) struct TestDefaultReadiness;

#[cfg(test)]
thread_local! {pub(super) static CHECK_WRITE:std::cell::Cell<bool>=const{std::cell::Cell::new(false)};}
#[cfg(test)]
impl RunnerReadiness for TestDefaultReadiness {
    fn is_ready(&self, profile: Option<&Path>, runner: RunnerId) -> bool {
        if CHECK_WRITE.get() {
            let db = super::database(profile.unwrap()).unwrap();
            db.busy_timeout(std::time::Duration::ZERO).unwrap();
            db.execute("UPDATE spaces SET name=name WHERE id='today'", [])
                .expect("readiness must not hold the profile writer");
            CHECK_WRITE.set(false);
        }
        LocalRunnerReadiness::ready_with_probe(profile, runner, true, || true)
    }
}

pub fn root(db: &Connection, id: &str, key: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT root FROM runner_switches WHERE thread_id=? AND target=?",
        params![id, key],
        |r| r.get(0),
    )
    .optional()
    .map_err(error)
}

pub fn target(db: &Connection, id: &str, key: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT target FROM runner_switches WHERE thread_id=? AND source=?",
        params![id, key],
        |r| r.get(0),
    )
    .optional()
    .map_err(error)
}

pub(super) struct Prepared {
    key: String,
    original: Options,
    next: Option<(Options, String)>,
    prompt: &'static str,
}
impl Prepared {
    pub(super) fn record(
        self,
        db: &rusqlite::Transaction<'_>,
        turn: &Turn,
    ) -> Result<Option<String>> {
        db.execute(
            "INSERT OR IGNORE INTO runner_switch_attempts(root,runner) VALUES(?,?)",
            params![self.key, self.original.runner.name()],
        )
        .map_err(error)?;
        let Some((next, notice)) = self.next else {
            return Ok(None);
        };
        if self.original.runner != next.runner {
            remember_switch(db, turn, &self.key, &self.original, next.runner)?;
        }
        enqueue(db, turn, &self.key, next, self.prompt)?;
        Ok(Some(notice))
    }
}
#[cfg(test)]
pub fn plan_with_strategy(
    db: &Connection,
    turn: &Turn,
    original: &str,
    options: &Options,
    strategy: &dyn FallbackStrategy,
) -> Result<Option<String>> {
    let plan = prepare_with_strategy(db, turn, original, options, strategy)?;
    crate::workspace::transitions::immediate(db, |tx| plan.record(tx, turn))
}

fn prepare_with_strategy(
    db: &Connection,
    turn: &Turn,
    original: &str,
    options: &Options,
    strategy: &dyn FallbackStrategy,
) -> Result<Prepared> {
    let root_key = root(db, &turn.id, &turn.request)?.unwrap_or_else(|| original.to_owned());
    let mut plan = Prepared {
        key: root_key.clone(),
        original: options.clone(),
        next: None,
        prompt: continue_prompt(Language::for_database(db)),
    };
    let mut tried = db
        .prepare("SELECT runner FROM runner_switch_attempts WHERE root=?")
        .map_err(error)?
        .query_map([&root_key], |row| row.get::<_, String>(0))
        .map_err(error)?
        .map(|row| row.map_err(error)?.parse::<RunnerId>())
        .collect::<Result<Vec<_>>>()?;
    let db_path = db.path().map(Path::new);
    let profile_root = db_path.and_then(|p| {
        if p.as_os_str().is_empty() {
            None
        } else {
            p.parent()
        }
    });
    if !tried.contains(&options.runner) {
        tried.push(options.runner);
        if let Some(next) = profile_root.and_then(|p| alternate(p, options)) {
            let notice = format!(
                "Subscription limit reached. Continuing this conversation with {} ({}).",
                options.runner.adapter().label(),
                next.model
            );
            plan.next = Some((next, notice));
            return Ok(plan);
        }
    }
    let Some(runner) = strategy.select_next(&FallbackContext {
        profile_root,
        current: options.runner,
        tried: &tried,
    }) else {
        return Ok(plan);
    };
    if tried.contains(&runner) {
        return Ok(plan);
    }
    let name = runner.adapter().label();
    let mut next = Options {
        attachments: options.attachments.clone(),
        ..Options::builtin(runner)
    };
    if let (Some(root), Some(tier)) = (profile_root, options.tier.as_deref()) {
        next = next.apply_tier_for_current_runner(root, tier);
    } else {
        next.tier = options.tier.clone();
    }
    let original = &mut plan.original;
    original.attachments.clear();
    if let (Some(path), Some(tier)) = (
        db.path().and_then(|s| Path::new(s).parent()),
        options.tier.as_deref(),
    ) {
        let primary = options.fresh().apply_tier_for_current_runner(path, tier);
        if alternate(path, &primary).is_some_and(|alt| alt.model == options.model) {
            original.model = primary.model;
        }
    }
    plan.next = Some((
        next,
        format!("Subscription limit reached. Continuing this conversation with {name}."),
    ));
    Ok(plan)
}

fn enqueue(
    db: &rusqlite::Transaction<'_>,
    turn: &Turn,
    root_key: &str,
    next: Options,
    prompt: &str,
) -> Result<()> {
    let row = followups::add(db, &turn.id, prompt, next)?;
    let id = row["id"].as_i64().ok_or("Missing fallback queue entry.")?;
    followups::control_in_tx(db, &turn.id, id, followups::Control::First, "", None)?;
    let new: String = db
        .query_row("SELECT request FROM followups WHERE id=?", [id], |r| {
            r.get(0)
        })
        .map_err(error)?;
    db.execute(
        "INSERT INTO runner_switches(source,target,thread_id,root) VALUES(?,?,?,?)",
        params![turn.request, new, turn.id, root_key],
    )
    .map_err(error)?;
    Ok(())
}

pub fn hand_up_prompt(language: Language) -> &'static str {
    language.text(
        "The light model handed this job over. A larger model takes it from here. Don't repeat finished work. Check the chat history and finish the user's request. Don't hand it over again.",
        "가벼운 모델이 이 일을 넘겼어요. 지금부터는 더 큰 모델이 맡습니다. 이미 끝낸 작업은 반복하지 말고, 대화 기록을 확인해 사용자의 요청을 끝까지 해 주세요. 다시 넘기지 마세요.",
    )
}
const LIGHT: &str = "light";

fn hands_up(reply: &str) -> Option<String> {
    let data = reply
        .trim()
        .strip_prefix("```t2e-escalate\n")?
        .strip_suffix("```")?;
    let value: serde_json::Value = serde_json::from_str(data.trim()).ok()?;
    let reason = value["reason"].as_str()?.trim();
    (!reason.is_empty() && value.as_object().is_some_and(|fields| fields.len() == 1))
        .then(|| reason.chars().take(200).collect())
}

pub(super) fn hand_up(
    path: &Path,
    turn: &Turn,
    original: &str,
    options: &Options,
    reply: &str,
) -> Option<Prepared> {
    if options.tier.as_deref() != Some(LIGHT) || options.custom_provider_id.is_some() {
        return None;
    }
    let reason = hands_up(reply)?;
    let language = Language::read(path);
    let saved = crate::profile::ProfileRoot(path.to_owned())
        .read("preferences")
        .ok()
        .flatten()
        .unwrap_or_default();
    let text = |group: &str| {
        saved[group][options.runner.name()]
            .as_str()
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    let next: Options = serde_json::from_value(serde_json::json!({
        "runner": options.runner.name(),
        "model": text("models").unwrap_or_default(),
        "effort": text("efforts"),
    }))
    .ok()?;
    let _ = turn;
    let model = if next.model.is_empty() {
        options.runner.adapter().label().to_owned()
    } else {
        format!("{} {}", options.runner.adapter().label(), next.model)
    };
    Some(Prepared {
        key: original.to_owned(),
        original: options.clone(),
        next: Some((
            next,
            language.text(
                format!("Handing over to a larger model ({model}) to continue: {reason}"),
                format!("더 큰 모델({model})로 넘겨 이어서 해요: {reason}"),
            ),
        )),
        prompt: hand_up_prompt(language),
    })
}

pub(super) fn prepare(
    db: &Connection,
    turn: &Turn,
    original: &str,
    options: &Options,
) -> Result<Prepared> {
    #[cfg(not(test))]
    let strategy = ActiveProfileCrossRunnerStrategy::new(LocalRunnerReadiness);
    #[cfg(test)]
    let strategy = ActiveProfileCrossRunnerStrategy::new(TestDefaultReadiness);
    prepare_with_strategy(db, turn, original, options, &strategy)
}

pub fn continue_if_needed(
    db: &mut Connection,
    source: &Turn,
    mut result: Result<()>,
    mut dispatch: impl FnMut(&mut Connection, &Turn, Options) -> Result<()>,
) -> Result<()> {
    let continuation = |db: &Connection, turn: &Turn, outcome: &Result<()>| {
        if outcome
            .as_ref()
            .is_err_and(|e| e == crate::workspace::USAGE_LIMIT)
        {
            target(db, &turn.id, &turn.request)
        } else {
            Ok(None)
        }
    };
    let mut next = continuation(db, source, &result)?;
    while let Some(key) = next {
        let Some(item) = followups::claim_selected(db, &source.id, &key)? else {
            return result;
        };
        let turn = Turn {
            id: source.id.clone(),
            request: item.request.clone(),
            text: item.text.clone(),
        };
        result = dispatch(db, &turn, item.options.clone());
        next = continuation(db, &turn, &result)?;
        let status = if next.is_some() {
            Ok(())
        } else {
            result.as_ref().map(|_| ()).map_err(String::as_str)
        };
        followups::finish(db, &item, status)?;
    }
    result
}

fn alternate(path: &Path, options: &Options) -> Option<Options> {
    use crate::workspace::tiers;
    let tier = options.tier.as_deref()?;
    let preferences = options.tier_table(path);
    let defaults: serde_json::Value = serde_json::from_str(include_str!(
        "../../../desktop-ui/src/lib/tier-defaults.json"
    ))
    .ok()?;
    let runner = options.runner;
    let saved = &preferences["tiers"][tier][runner.name()];
    let cell = if saved.is_object() {
        saved
    } else {
        &defaults[tier][runner.name()]
    };
    let fallback = cell["fallback"].as_str()?;
    let primary = cell["model"].as_str()?;
    let catalog = if tiers::needs_catalog(runner, primary, Some(fallback)) {
        tiers::catalog(runner)
    } else {
        vec![]
    };
    if tiers::resolve(&catalog, runner, primary)? != options.model {
        return None;
    }
    let model = tiers::resolve(&catalog, runner, fallback)?;
    if model == options.model {
        return None;
    }
    Some(Options {
        model,
        ..options.clone()
    })
}

fn profile(db: &Connection, runner: RunnerId) -> Result<String> {
    db.query_row(
        "SELECT id FROM runner_profiles WHERE runner=? AND is_active=1",
        [runner.name()],
        |r| r.get(0),
    )
    .map_err(error)
}
fn reset(db: &Connection, runner: RunnerId, profile: &str, now: i64) -> Result<Option<i64>> {
    db.query_row("SELECT max(reset) FROM usage_limits WHERE provider=?1 AND (profile_id=?2 OR (profile_id='' AND ?2=?3)) AND used>=99 AND reset>?4",params![runner.name(),profile,profiles::default_id(runner),now],|r|r.get(0)).map_err(error)
}
fn remember_switch(
    db: &Connection,
    turn: &Turn,
    key: &str,
    options: &Options,
    target: RunnerId,
) -> Result<()> {
    let now = chrono::Utc::now().timestamp();
    let active = profile(db, options.runner)?;
    let until = reset(db, options.runner, &active, now)?;
    db.execute("INSERT INTO runner_returns(thread_id,origin,profile,settings,target,reset,since) VALUES(?,?,?,?,?,?,?) ON CONFLICT(thread_id) DO UPDATE SET target=excluded.target",params![turn.id,key,active,serde_json::to_string(options).map_err(error)?,target.name(),until,now]).map_err(error)?;
    Ok(())
}

pub(crate) fn for_turn(
    db: &Connection,
    path: &Path,
    turn: &Turn,
    mut options: Options,
    now: i64,
    readiness: &dyn RunnerReadiness,
) -> Result<(Options, bool)> {
    if root(db, &turn.id, &turn.request)?.is_some() {
        return Ok((options, true));
    }
    let clear = || {
        db.execute("DELETE FROM runner_returns WHERE thread_id=?", [&turn.id])
            .map_err(error)
    };
    match saved_return(db, path, &turn.id, &options, now, readiness)? {
        SavedReturn::Missing => Ok((options, false)),
        SavedReturn::Stale => {
            clear()?;
            Ok((options, true))
        }
        SavedReturn::Waiting(next) => {
            if let Some(next) = next {
                db.execute(
                    "UPDATE runner_returns SET reset=? WHERE thread_id=?",
                    params![next, turn.id],
                )
                .map_err(error)?;
            }
            Ok((options, true))
        }
        SavedReturn::Due(original) => {
            let mut original = *original;
            original.attachments = std::mem::take(&mut options.attachments);
            original.enable_code_mode = options.enable_code_mode;
            clear()?;
            Ok((original, true))
        }
    }
}

enum SavedReturn {
    Missing,
    Stale,
    Waiting(Option<i64>),
    Due(Box<Options>),
}

fn saved_return(
    db: &Connection,
    path: &Path,
    thread: &str,
    options: &Options,
    now: i64,
    readiness: &dyn RunnerReadiness,
) -> Result<SavedReturn> {
    let pending = db
        .query_row(
            "SELECT profile,settings,target,reset,since FROM runner_returns WHERE thread_id=?",
            [thread],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            },
        )
        .optional()
        .map_err(error)?;
    let Some((active, settings, target, until, since)) = pending else {
        return Ok(SavedReturn::Missing);
    };
    let original: Options = serde_json::from_str(&settings).map_err(error)?;
    if options.runner.name() != target
        || options.custom_provider_id.is_some()
        || profile(db, original.runner)? != active
    {
        return Ok(SavedReturn::Stale);
    }
    if let Some(next) = reset(db, original.runner, &active, now)? {
        return Ok(SavedReturn::Waiting(Some(next)));
    }
    let refreshed:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM usage_limits WHERE provider=? AND profile_id=? AND used<99 AND seen>?)",params![original.runner.name(),active,since],|r|r.get(0)).map_err(error)?;
    if (until.is_some_and(|t| t <= now) || refreshed)
        && readiness.is_ready(Some(path), original.runner)
    {
        return Ok(SavedReturn::Due(Box::new(original)));
    }
    Ok(SavedReturn::Waiting(None))
}

fn bot_default(db: &Connection, thread: &str, mut options: Options) -> Result<Options> {
    if let Some((id, org)) = crate::today::bots::calls::this_bot(db, thread)? {
        if let Some(runner) = crate::today::bots::definition(db, &org, &id)?.runner {
            options.runner = runner;
        }
    }
    Ok(options)
}
pub(super) fn lead_route(
    db: &Connection,
    thread: &str,
    runner: RunnerId,
    manual: bool,
) -> Result<Value> {
    let root = db
        .path()
        .and_then(|s| Path::new(s).parent())
        .ok_or("Missing profile")?;
    if crate::today::bots::calls::this_bot(db, thread)?.is_none() {
        return Err("Choose a bot conversation.".into());
    }
    #[cfg(test)]
    let readiness = TestDefaultReadiness;
    #[cfg(not(test))]
    let readiness = LocalRunnerReadiness;
    let options = Options::builtin(runner).in_bot_preset(db, root, thread);
    let (options, source) = if manual {
        (
            options.apply_tier_for_current_runner(root, "lead"),
            "manual",
        )
    } else {
        let now = chrono::Utc::now().timestamp();
        match saved_return(db, root, thread, &options, now, &readiness)? {
            SavedReturn::Missing => (
                bot_default(db, thread, options)?.with_tier(root, "lead"),
                "tier",
            ),
            SavedReturn::Waiting(_) => {
                (options.apply_tier_for_current_runner(root, "lead"), "limit")
            }
            SavedReturn::Stale => (options.apply_tier_for_current_runner(root, "lead"), "tier"),
            SavedReturn::Due(original) if original.model.is_empty() => {
                (original.apply_tier_for_current_runner(root, "lead"), "tier")
            }
            SavedReturn::Due(original) => (*original, "tier"),
        }
    };
    Ok(
        json!({"runner":options.runner.name(),"model":options.model,"effort":options.effort,"source":source}),
    )
}

pub(crate) fn continuing(
    db: &Connection,
    turn: &Turn,
    default: Options,
    taken_over: &dyn Fn(RunnerId) -> Options,
) -> Result<Options> {
    let switched: Option<String> = db
        .query_row(
            "SELECT target FROM runner_returns WHERE thread_id=? AND json_extract(settings,'$.runner')=?",
            params![turn.id, default.runner.name()],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    match switched {
        Some(target) => next_options(db, turn, taken_over(target.parse()?), false),
        None => Ok(default),
    }
}

pub(crate) fn next_options(
    db: &Connection,
    turn: &Turn,
    options: Options,
    manual: bool,
) -> Result<Options> {
    let Some(root) = db.path().and_then(|s| Path::new(s).parent()) else {
        return Ok(options);
    };
    let options = options.in_bot_preset(db, root, &turn.id);
    #[cfg(test)]
    let readiness = TestDefaultReadiness;
    #[cfg(not(test))]
    let readiness = LocalRunnerReadiness;
    let (options, preserve) = if manual {
        db.execute("DELETE FROM runner_returns WHERE thread_id=?", [&turn.id])
            .map_err(error)?;
        (options, true)
    } else {
        for_turn(
            db,
            root,
            turn,
            options,
            chrono::Utc::now().timestamp(),
            &readiness,
        )?
    };
    if options.tier.is_none()
        && options.model.is_empty()
        && options.custom_provider_id.is_none()
        && crate::today::bots::calls::this_bot(db, &turn.id)?.is_some()
    {
        return Ok(if preserve {
            options.apply_tier_for_current_runner(root, "lead")
        } else {
            bot_default(db, &turn.id, options)?.with_tier(root, "lead")
        });
    }
    Ok(options)
}

#[tauri::command]
pub async fn workspace_run<R: crate::workspace::TurnRuntime>(
    app: tauri::AppHandle<R>,
    profile: tauri::State<'_, crate::profile::ProfileRoot>,
    request: Turn,
    options: Options,
    manual_runner: Option<bool>,
) -> Result<()> {
    let path = profile.0.clone();
    let (request, options) = tauri::async_runtime::spawn_blocking(move || {
        let db = super::database(&path)?;
        let options = next_options(&db, &request, options, manual_runner.unwrap_or(false))?;
        Ok::<_, String>((request, options))
    })
    .await
    .map_err(error)??;
    crate::workspace::workspace_run(app, profile, request, options).await
}
