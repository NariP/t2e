use super::{error, followups, Result, Turn};
use crate::{
    onboarding::{
        auth::{auth_adapter, Subscription},
        profiles, RunnerId,
    },
    workspace::Options,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

pub const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS runner_switches(source TEXT PRIMARY KEY,target TEXT NOT NULL UNIQUE,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,root TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runner_switch_attempts(root TEXT NOT NULL, runner TEXT NOT NULL, PRIMARY KEY(root, runner));";
pub const CONTINUE_PROMPT: &str = "이전 실행이 사용 한도로 중단돼 실행기를 바꿔 이어서 진행해요. 이미 끝낸 작업은 반복하지 말고, 대화 기록과 작업 기록을 확인해 남은 일을 이어서 해 주세요.";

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
impl RunnerReadiness for TestDefaultReadiness {
    fn is_ready(&self, _: Option<&Path>, _: RunnerId) -> bool {
        true
    }
}

pub fn root(db: &Connection, id: &str, key: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT root FROM runner_switches WHERE thread=? AND target=?",
        params![id, key],
        |r| r.get(0),
    )
    .optional()
    .map_err(error)
}

pub fn target(db: &Connection, id: &str, key: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT target FROM runner_switches WHERE thread=? AND source=?",
        params![id, key],
        |r| r.get(0),
    )
    .optional()
    .map_err(error)
}

pub fn plan_with_strategy(
    db: &Connection,
    turn: &Turn,
    original: &str,
    options: &Options,
    strategy: &dyn FallbackStrategy,
) -> Result<Option<String>> {
    let root_key = root(db, &turn.id, &turn.request)?.unwrap_or_else(|| original.to_owned());
    db.execute(
        "INSERT OR IGNORE INTO runner_switch_attempts(root,runner) VALUES(?,?)",
        params![root_key, options.runner.name()],
    )
    .map_err(error)?;
    let tried = db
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
    let Some(runner) = strategy.select_next(&FallbackContext {
        profile_root,
        current: options.runner,
        tried: &tried,
    }) else {
        return Ok(None);
    };
    if tried.contains(&runner) {
        return Ok(None);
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
    let row = followups::add(db, &turn.id, CONTINUE_PROMPT, next)?;
    let id = row["id"].as_i64().ok_or("Missing fallback queue entry.")?;
    followups::control(db, &turn.id, id, followups::Control::First, "", None)?;
    let new: String = db
        .query_row("SELECT request FROM followups WHERE id=?", [id], |r| {
            r.get(0)
        })
        .map_err(error)?;
    db.execute(
        "INSERT INTO runner_switches(source,target,thread,root) VALUES(?,?,?,?)",
        params![turn.request, new, turn.id, root_key],
    )
    .map_err(error)?;
    Ok(Some(format!(
        "Subscription limit reached. Continuing this conversation with {name}."
    )))
}

pub fn plan(
    db: &Connection,
    turn: &Turn,
    original: &str,
    options: &Options,
) -> Result<Option<String>> {
    #[cfg(not(test))]
    let strategy = ActiveProfileCrossRunnerStrategy::new(LocalRunnerReadiness);
    #[cfg(test)]
    let strategy = ActiveProfileCrossRunnerStrategy::new(TestDefaultReadiness);
    plan_with_strategy(db, turn, original, options, &strategy)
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
