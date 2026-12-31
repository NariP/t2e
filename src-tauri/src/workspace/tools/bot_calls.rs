use super::{error, Context, Result};
use crate::onboarding::RunnerId;
use crate::today::bots::{
    calls::{self, Change, Creation},
    plans, Definition,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
#[cfg(test)]
#[path = "bot_calls_tests.rs"]
mod tests;

const ASK: [&str; 4] = ["publish", "merge", "send", "delete-outside"];

pub(super) fn parse<T: DeserializeOwned>(args: &Value) -> Result<T> {
    serde_json::from_value(args.clone()).map_err(|e| format!("the arguments do not match: {e}"))
}
pub(super) fn writable(db: &Connection, thread: &str) -> Result<()> {
    let locked: bool = db
        .query_row(
            "SELECT t.archived OR EXISTS(SELECT 1 FROM peer_reviews p WHERE p.thread_id=t.id) FROM threads t WHERE t.id=?",
            [thread],
            |r| r.get(0),
        )
        .map_err(error)?;
    if locked {
        return Err(
            "this is a read-only conversation, so it cannot propose or change anything.".into(),
        );
    }
    Ok(())
}
pub(super) fn current_request(db: &Connection, thread: &str) -> Result<Option<String>> {
    let request: Option<String> = db
        .query_row(
            "SELECT request FROM thread_run_settings WHERE thread_id=?",
            [thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    request
        .map(|r| crate::workspace::model::decisions::root_request(db, thread, &r))
        .transpose()
}
pub(super) fn user_turn(db: &Connection, thread: &str) -> Result<()> {
    let request = current_request(db, thread)?;
    let automatic = match &request {
        Some(id) => db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_auto WHERE id=?)",
                [id],
                |r| r.get::<_, bool>(0),
            )
            .map_err(error)?,
        None => true,
    };
    if automatic {
        return Err("change this only when the user says so in this conversation.".into());
    }
    Ok(())
}
fn own_bot(db: &Connection, thread: &str, args: &Value) -> Result<(String, String)> {
    let (bot, org) =
        calls::this_bot(db, thread)?.ok_or("only a bot conversation can use this tool.")?;
    if args["id"].as_str() != Some(bot.as_str()) {
        return Err(format!("id must be this conversation's bot ({bot})."));
    }
    Ok((bot, org))
}
fn text(value: &str, name: &str, max: usize) -> Result<String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > max {
        return Err(format!("{name} must be 1 to {max} characters."));
    }
    Ok(value.to_owned())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Propose {
    key: String,
    name: String,
    responsibility: String,
    reason: String,
    provider: Option<RunnerId>,
    #[serde(default)]
    project_ids: Vec<String>,
    #[serde(default)]
    skills: Vec<String>,
    message_ids: Vec<Value>,
    #[serde(default)]
    org: Option<String>,
}
fn propose(ctx: &Context, args: &Value) -> Result<Value> {
    let (db, thread) = (ctx.db, ctx.thread);
    let input: Propose = parse(args)?;
    let (kind, scoped, all): (String, String, bool) = db
        .query_row(
            "SELECT s.kind,s.org,s.id='today' AND s.org='' FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=? AND s.connected=1",
            [thread],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(error)?;
    let chosen = input
        .org
        .as_deref()
        .map(str::trim)
        .filter(|o| !o.is_empty());
    let org = match (all, chosen) {
        (true, Some(org)) if crate::artifacts::manifest::identifier(org) => {
            super::validate_org(ctx.root, org)?;
            org.to_owned()
        }
        (true, Some(_)) => return Err("org must be an organization ID.".into()),
        (true, None) => {
            crate::today::dialogue::privacy(ctx.root, "personal")?;
            "personal".to_owned()
        }
        (false, Some(org)) if org != scoped => {
            return Err("this conversation can only propose bots for its own organization.".into())
        }
        (false, _) => {
            crate::today::dialogue::privacy(ctx.root, &scoped)?;
            scoped
        }
    };
    if !matches!(kind.as_str(), "today" | "project") {
        return Err("a bot proposes changes to itself with bot_suggest_change.".into());
    }
    if input.message_ids.is_empty() || input.message_ids.len() > 20 {
        return Err("messageIds must list 1 to 20 user message IDs from this conversation.".into());
    }
    let mut messages = vec![];
    for raw in &input.message_ids {
        let id = raw
            .as_i64()
            .or_else(|| raw.as_str().and_then(|s| s.trim().parse().ok()))
            .ok_or("messageIds must be message IDs from conversation_history.")?;
        let user: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE id=? AND thread_id=? AND internal=0 AND role='user')",
                params![id, thread],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !user {
            return Err(format!(
                "message {id} is not a user message in this conversation."
            ));
        }
        messages.push(id);
    }
    calls::propose_bot(
        db,
        thread,
        &org,
        Creation {
            key: text(&input.key, "key", 100)?,
            definition: Definition {
                name: input.name,
                duty: input.responsibility,
                skills: input.skills,
                projects: input.project_ids,
                runner: input.provider,
            },
            reason: text(&input.reason, "reason", 1000)?,
            messages,
        },
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LayerEdit {
    #[serde(rename = "id")]
    _id: String,
    layer: String,
    value: String,
    expected_revision: i64,
}

fn soul_diff(before: &str, after: &str) -> String {
    let common = before
        .chars()
        .zip(after.chars())
        .take_while(|(a, b)| a == b)
        .count();
    let excerpt = |s: &str| {
        s.chars()
            .skip(common.saturating_sub(16))
            .take(120)
            .collect::<String>()
    };
    format!("- {}\n+ {}", excerpt(before), excerpt(after))
}

fn remember(db: &Connection, thread: &str, args: &Value) -> Result<Value> {
    use super::bots::{notices, revision, Profile};
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    let (bot, org) = calls::remembering_bot(&tx, thread)?
        .ok_or("only a bot conversation or a task it handed off can use this tool.")?;
    if args["id"].as_str() != Some(bot.as_str()) {
        return Err(format!("id must be this conversation's bot ({bot})."));
    }
    if let Some(id) = args.get("acknowledge") {
        own_bot(&tx, thread, args)?;
        user_turn(&tx, thread)?;
        let n=tx.execute("UPDATE soul_change_notice SET acknowledged=1
            WHERE id=? AND bot_id=? AND org=? AND acknowledged=0 AND EXISTS(
                SELECT 1 FROM messages m WHERE m.thread_id=? AND m.request=? AND m.internal=0 AND m.role='user' AND m.id>soul_change_notice.message_id)",
            params![id.as_i64().ok_or("Choose a notice id.")?,bot,org,thread,current_request(&tx,thread)?]).map_err(error)?;
        if n != 1 {
            return Err("Choose a pending notice from a later user turn.".into());
        }
        tx.commit().map_err(error)?;
        return Ok(json!({"id":id,"acknowledged":true}));
    }
    let memory: String = tx
        .query_row(
            "SELECT memory FROM spaces WHERE id=? AND org=? AND kind='bot' AND connected=1",
            params![bot, org],
            |r| r.get(0),
        )
        .map_err(error)?;
    let before_rev = revision(&tx, &bot)?;
    let mut profile = Profile::parse(&memory);
    let old_soul = profile.soul.clone();
    let mut result = if args.get("layer").is_some() {
        own_bot(&tx, thread, args)?;
        let edit: LayerEdit = parse(args)?;
        if edit.expected_revision != before_rev {
            return Err("Bot memory changed. Read the current revision before editing.".into());
        }
        let updated = profile.edit(&edit.layer, &edit.value)?;
        let stored = crate::today::bots::memory::save_text(&tx, &org, &bot, &updated)?;
        json!({"memory":stored})
    } else {
        let mut patch = args.clone();
        patch
            .as_object_mut()
            .ok_or("the arguments must be an object.")?
            .remove("id");
        let result = calls::remember(&tx, &org, &bot, patch)
            .map_err(|e| format!("{e} Use add, remove or replace:[{{from,to}}]."))?;
        if result.get("error").is_some() {
            return Ok(result);
        }
        profile = Profile::parse(result["memory"].as_str().unwrap_or_default());
        result
    };
    let after_rev = revision(&tx, &bot)?;
    if old_soul != profile.soul {
        own_bot(&tx, thread, args)?;
        let diff = soul_diff(&old_soul, &profile.soul);
        crate::workspace::messages::append_system(
            &tx,
            thread,
            &crate::language::Language::for_database(&tx).fill(
                "The bot edited its SOUL (v{before_rev} → v{after_rev}).\n{diff}",
                "봇이 SOUL을 수정했어요 (v{before_rev} → v{after_rev}).\n{diff}",
                &[
                    ("before_rev", &before_rev),
                    ("after_rev", &after_rev),
                    ("diff", &diff),
                ],
            ),
        )
        .map_err(error)?;
        tx.execute(
            "INSERT INTO soul_change_notice(bot_id,org,before_rev,after_rev,diff_summary,message_id)
            VALUES(?,?,?,?,?,?)",
            params![
                bot,
                org,
                before_rev,
                after_rev,
                diff,
                tx.last_insert_rowid()
            ],
        )
        .map_err(error)?;
        result["soul_change_notice"] = notices(&tx, &org, &bot)?
            .pop()
            .ok_or("Could not save the SOUL change notice.")?;
    }
    result["profile"] = json!(profile);
    result["revision"] = json!(after_rev);
    tx.commit().map_err(error)?;
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Suggest {
    #[serde(rename = "id")]
    _id: String,
    field: String,
    value: Value,
    reason: String,
}
fn suggest(db: &Connection, thread: &str, args: &Value) -> Result<Value> {
    let (bot, org) = own_bot(db, thread, args)?;
    let input: Suggest = parse(args)?;
    let change = match input.field.as_str() {
        "responsibility" => {
            Change::Responsibility(text(input.value.as_str().unwrap_or(""), "value", 1600)?)
        }
        "skills" => Change::Skills(parse(&input.value)?),
        "scope" => Change::Scope(parse(&input.value)?),
        "provider" => Change::Provider(parse(&input.value)?),
        _ => return Err("field must be responsibility, skills, scope or provider.".into()),
    };
    calls::suggest(
        db,
        &org,
        &bot,
        change,
        &text(&input.reason, "reason", 1000)?,
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Allow {
    #[serde(rename = "id")]
    _id: String,
    allow: Vec<String>,
}
fn allow(db: &Connection, thread: &str, args: &Value) -> Result<Value> {
    let (bot, org) = own_bot(db, thread, args)?;
    let input: Allow = parse(args)?;
    if let Some(kind) = input.allow.iter().find(|k| !ASK.contains(&k.as_str())) {
        return Err(format!("{kind} is not one of {}.", ASK.join(", ")));
    }
    user_turn(db, thread)?;
    calls::allow(db, &org, &bot, &input.allow)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanStep {
    title: String,
    #[serde(default)]
    after: Vec<usize>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    #[serde(rename = "id")]
    _id: String,
    title: String,
    steps: Vec<PlanStep>,
}
fn plan(db: &Connection, thread: &str, args: &Value) -> Result<Value> {
    let (bot, _) = own_bot(db, thread, args)?;
    let input: Plan = parse(args)?;
    let steps = input
        .steps
        .into_iter()
        .map(|s| plans::Step {
            title: s.title,
            after: s.after,
        })
        .collect::<Vec<_>>();
    plans::save(db, &bot, &input.title, &steps)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Next {
    #[serde(default)]
    feature: Option<Value>,
    phase: String,
    text: String,
    recommendation: String,
    risk: String,
    project: Option<String>,
    #[serde(default)]
    changes: Option<Vec<String>>,
}
fn next(db: &Connection, thread: &str, args: &Value) -> Result<Value> {
    let input: Next = parse(args)?;
    if !matches!(input.phase.as_str(), "design" | "review" | "build") {
        return Err("phase must be design, review or build.".into());
    }
    if input.risk != "read" && !ASK.contains(&input.risk.as_str()) {
        return Err(format!("risk must be read or one of {}.", ASK.join(", ")));
    }
    let request = current_request(db, thread)?
        .ok_or("bot_next is only for a bot that is choosing its next task on its own.")?;
    let mut choice = json!({"phase":input.phase,"text":input.text,"recommendation":input.recommendation,"risk":input.risk});
    if let Some(feature) = input.feature {
        choice["feature"] = feature;
    }
    if let Some(project) = input.project {
        choice["project"] = json!(project);
    }
    if let Some(changes) = input.changes {
        choice["changes"] = json!(changes);
    }
    if input.phase == "build" && choice["changes"].as_array().is_some_and(|v| !v.is_empty()) {
        let project = choice["project"]
            .as_str()
            .map(str::to_owned)
            .or(db
                .query_row(
                    "SELECT project_id FROM bot_auto WHERE id=?1 AND parent_thread_id=?2",
                    rusqlite::params![request, thread],
                    |r| r.get(0),
                )
                .optional()
                .map_err(error)?)
            .ok_or("Choose a project.")?;
        let picked = crate::organizations::project_git::selection(
            db,
            &project,
            thread,
            &choice["feature"],
            true,
        )?;
        if picked["chooseFeature"] == true {
            return Ok(picked);
        }
    }
    calls::next(db, thread, &request, &choice)
}

pub(super) fn run_step(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot start bot tasks.".into());
    }
    if let Some((bot, _)) = calls::this_bot(ctx.db, ctx.thread)? {
        writable(ctx.db, ctx.thread)?;
        if !crate::today::bots::automatic(ctx.db, &bot)? {
            super::bot_handoff::user_message(ctx.db, ctx.thread)?;
        }
    }
    let step = match (args["planId"].as_str(), args["stepId"].as_str()) {
        (None, None) => None,
        (Some(plan), Some(step)) => {
            let (bot, _) = calls::this_bot(ctx.db, ctx.thread)?
                .ok_or("planId and stepId are only for a bot conversation.")?;
            plans::link(ctx.db, &bot, plan, step, None)?;
            Some((bot, plan, step))
        }
        _ => return Err("planId and stepId go together.".into()),
    };
    let result = super::bots::run(ctx, args)?;
    if let (Some((bot, plan, step)), Some(child)) = (step, result["sessionId"].as_str()) {
        plans::link(ctx.db, &bot, plan, step, Some(child))?;
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ResetArgs {
    id: String,
    #[serde(default = "default_reset_mode")]
    mode: String,
    #[serde(default)]
    dry_run: bool,
    #[serde(default)]
    keep_soul: Option<bool>,
    #[serde(default)]
    reground: bool,
    #[serde(default)]
    prune_project_runs_keep: Option<usize>,
}
fn default_reset_mode() -> String {
    "smart_clean".into()
}
fn reset_memory(db: &Connection, thread: &str, args: &Value) -> Result<Value> {
    let input: ResetArgs = parse(args)?;
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    let (bot, org) =
        calls::this_bot(&tx, thread)?.ok_or("only a bot conversation can use this tool.")?;
    if input.id != bot {
        return Err(format!("id must be this conversation's bot ({bot})."));
    }
    if !input.dry_run {
        user_turn(&tx, thread)?;
    }
    let result = crate::today::bots::memory::reset(
        &tx,
        &org,
        &bot,
        crate::today::bots::memory::ResetOptions {
            mode: input.mode,
            dry_run: input.dry_run,
            keep_soul: input.keep_soul,
            reground: input.reground,
            prune_project_runs_keep: input.prune_project_runs_keep,
        },
    )?;
    if !input.dry_run {
        tx.commit().map_err(error)?;
    }
    Ok(result)
}

pub(super) fn call(ctx: &Context, action: &str, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err(format!(
            "{action}: this is a read-only conversation, so it cannot propose or change anything."
        ));
    }
    let (db, thread) = (ctx.db, ctx.thread);
    let outcome = writable(db, thread).and_then(|()| match action {
        "bot_propose" => propose(ctx, args),
        "bot_remember" => remember(db, thread, args),
        "bot_memory_reset" => reset_memory(db, thread, args),
        "bot_suggest_change" => suggest(db, thread, args),
        "bot_allow" => allow(db, thread, args),
        "bot_plan" => plan(db, thread, args),
        "bot_next" => next(db, thread, args),
        _ => Err("this tool is not available.".into()),
    });
    outcome.map_err(|e| format!("{action}: {e}"))
}

pub(super) fn log(ctx: &Context, args: &Value) -> Result<Value> {
    use crate::today::bots::log as work_log;
    let outcome = (|| {
        let (bot, org) = calls::remembering_bot(ctx.db, ctx.thread)?
            .ok_or("only a bot conversation or a task it handed off can use this tool.")?;
        let input: work_log::Call = parse(args)?;
        if matches!(input, work_log::Call::Add { .. }) {
            if ctx.read_only {
                return Err(
                    "this is a read-only conversation, so it cannot add to the work log.".into(),
                );
            }
            writable(ctx.db, ctx.thread)?;
        }
        let now = crate::clock::local_now(ctx.db);
        work_log::call(ctx.db, &org, &bot, input, now.timestamp(), now.date_naive())
    })();
    outcome.map_err(|e: String| format!("bot_log: {e}"))
}
