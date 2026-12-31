use rusqlite::OptionalExtension;
#[path = "task_brief.rs"]
mod task_brief;
use super::{error, Context, Effect, Result, Scope};
use crate::{
    onboarding::RunnerId,
    organizations::project_git,
    workspace::model::{
        delegation,
        fallback::{self, RunnerReadiness},
    },
};
use serde_json::{json, Value};
pub(super) fn list(ctx: &Context, scope: &Scope) -> Result<Value> {
    let hidden = crate::today::dialogue::privacy(ctx.root, &scope.org)?;
    if scope.space == "today" && scope.org.is_empty() {
        let mut stmt=ctx.db.prepare("SELECT s.id,s.name,s.org,json_extract(c.definition,'$.duty'),json_extract(c.definition,'$.projects') FROM spaces s LEFT JOIN bot_config c ON c.bot_id=s.id WHERE s.kind='bot' AND s.connected=1 AND NOT EXISTS(SELECT 1 FROM bot_renderer_settings WHERE bot_id=s.id AND paused=1) ORDER BY s.name,s.id").map_err(error)?;
        let mut rows = stmt.query([]).map_err(error)?;
        let mut bots = Vec::new();
        while let Some(row) = rows.next().map_err(error)? {
            let id: String = row.get(0).map_err(error)?;
            let org: String = row.get(2).map_err(error)?;
            if hidden.contains(&id) || crate::today::dialogue::privacy(ctx.root, &org).is_err() {
                continue;
            }
            let projects: Option<String> = row.get(4).map_err(error)?;
            bots.push(json!({"id":id,"name":row.get::<_,String>(1).map_err(error)?,"org":org,"responsibility":row.get::<_,Option<String>>(3).map_err(error)?,"projectIds":serde_json::from_str::<Vec<String>>(projects.as_deref().unwrap_or("[]")).map_err(error)?}));
        }
        return Ok(json!({"bots":bots}));
    }
    let tx = rusqlite::Transaction::new_unchecked(ctx.db, rusqlite::TransactionBehavior::Deferred)
        .map_err(error)?;
    let mut stmt = tx
        .prepare(
            "SELECT id FROM spaces WHERE kind='bot' AND org=? AND connected=1 ORDER BY name,id",
        )
        .map_err(error)?;
    let ids = stmt
        .query_map([&scope.org], |r| r.get::<_, String>(0))
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    drop(stmt);
    let rows = ids
        .iter()
        .filter(|id| !hidden.iter().any(|h| h == *id))
        .map(|id| {
            let mut row = crate::today::bots::calls::summary(&tx, &scope.org, id)?;
            row["profile"] = json!(Profile::parse(row["memory"].as_str().unwrap_or_default()));
            row["revision"] = json!(revision(&tx, id)?);
            row["soul_change_notices"] = json!(notices(&tx, &scope.org, id)?);
            Ok(row)
        })
        .collect::<Result<Vec<_>>>()?;
    tx.commit().map_err(error)?;
    Ok(json!({"bots":rows}))
}
fn chosen_runner(ctx: &Context, args: &Value) -> Result<Option<RunnerId>> {
    if args["runner"].is_null() {
        return Ok(None);
    }
    let wanted: RunnerId = args["runner"]
        .as_str()
        .and_then(|name| name.parse().ok())
        .ok_or("runner must be claude, codex or gemini.")?;
    if !args["sessionId"].is_null() {
        return Err(
            "A task keeps its AI. Start a new task without sessionId to use another one.".into(),
        );
    }
    #[cfg(not(test))]
    let readiness = fallback::LocalRunnerReadiness;
    #[cfg(test)]
    let readiness = fallback::TestDefaultReadiness;
    let ready = |id: RunnerId| readiness.is_ready(Some(ctx.root), id);
    if ready(wanted) {
        return Ok(Some(wanted));
    }
    let others: Vec<_> = RunnerId::ALL
        .into_iter()
        .filter(|id| *id != wanted && ready(*id))
        .map(|id| id.adapter().label())
        .collect();
    Err(format!(
        "{} is not installed or signed in here. Ready: {}. Tell the user and offer one of those.",
        wanted.adapter().label(),
        if others.is_empty() {
            "none".into()
        } else {
            others.join(", ")
        },
    ))
}
fn resolve_task_grants(
    db: &rusqlite::Connection,
    thread: &str,
    requested: Option<&[String]>,
) -> Result<(Vec<String>, bool)> {
    let bot_has_merge = crate::today::bots::allowed_actions(db, thread)?
        .iter()
        .any(|kind| kind == "merge");
    match requested {
        Some(items) => {
            let asks_merge = items.iter().any(|g| g == "merge" || g == "ff_merge");
            if asks_merge && !bot_has_merge {
                return Err(
                    "Cannot grant merge: merge is not enabled in this bot's standing permissions."
                        .into(),
                );
            }
            Ok((items.to_vec(), asks_merge))
        }
        None => Ok((
            if bot_has_merge {
                vec!["ff_merge".to_owned()]
            } else {
                vec![]
            },
            bot_has_merge,
        )),
    }
}

const NAME_THE_CHANGES: &str = "Every repository of this project folder got a worktree because changes was not given. Next time pass changes with only the repository folders the task edits, or [] when it edits none.";

pub(super) fn run(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot start bot tasks.".into());
    }
    let request = args["requestId"].as_str().unwrap_or("");
    let project = args["projectId"].as_str().unwrap_or("");
    if project.is_empty() {
        return Err("Choose a projectId.".into());
    }
    let brief = task_brief::read(args, crate::language::Language::for_database(ctx.db))?;
    let prompt = brief.text.as_str();
    super::write_paths::check(ctx.db, project, prompt)?;
    let tier = args["tier"].as_str().unwrap_or("build");
    if !["design", "review", "build"].contains(&tier) {
        return Err("tier must be design, review or build.".into());
    }
    let chosen = chosen_runner(ctx, args)?;
    let changes = project_git::named_changes(&args["changes"])?;
    if let Some(names) = &changes {
        project_git::check_changes(ctx.db, project, names)?;
    }
    let target_org: String = ctx
        .db
        .query_row(
            "SELECT org FROM spaces WHERE id=? AND kind='project' AND connected=1",
            [project],
            |r| r.get(0),
        )
        .map_err(error)?;
    if let Some((actor, org)) = crate::today::bots::calls::this_bot(ctx.db, ctx.thread)? {
        if target_org != org || !crate::today::bots::covers(ctx.db, &actor, &org, project)? {
            return Err("Choose a project within this bot's scope.".into());
        }
    }
    let handoff:Option<String>=ctx.db.query_row("SELECT source_thread_id FROM bot_handoffs WHERE thread_id=?1 ORDER BY rowid DESC LIMIT 1",[ctx.thread],|r|r.get(0)).optional().map_err(error)?;
    let source = args["sessionId"]
        .as_str()
        .or(args["parentId"].as_str())
        .or(handoff.as_deref())
        .unwrap_or(ctx.thread);
    if let Some(parent) = args["parentId"].as_str() {
        if !ctx.db.query_row("SELECT EXISTS(SELECT 1 FROM tasks a JOIN threads p ON p.id=a.parent_thread_id JOIN threads b ON b.id=?1 JOIN threads c ON c.id=a.child_thread_id WHERE a.child_thread_id=?2 AND p.space_id=b.space_id AND c.space_id=?3)",rusqlite::params![ctx.thread,parent,project],|r|r.get::<_,bool>(0)).map_err(error)?{return Err("Choose a parent task of this bot and project.".into())}
    }
    let mut wanted = args["feature"].clone();
    if args["sessionId"].is_string() {
        if let Some(prior) = project_git::feature_id(ctx.db, source)? {
            if project_git::list_features(ctx.db, project)?
                .iter()
                .any(|spec| spec["id"] == prior)
            {
                wanted = json!({"id":prior});
            }
        }
    }
    let known: bool = ctx
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE request=?)",
            [request],
            |r| r.get(0),
        )
        .map_err(error)?;
    let choose = !known
        && tier == "build"
        && match &changes {
            Some(repos) => !repos.is_empty(),
            None => project_git::has_repository(ctx.db, project)?,
        };
    let selection = project_git::selection(ctx.db, project, source, &wanted, choose)?;
    if selection["chooseFeature"] == true {
        return Ok(selection);
    }
    let writes = tier == "build" && changes.as_ref().is_none_or(|v| !v.is_empty());
    let (effective_grants, merge_allowed) =
        resolve_task_grants(ctx.db, ctx.thread, brief.grants.as_deref())?;
    if let Some(session) = args.get("sessionId") {
        let child = session.as_str().ok_or("Choose a task sessionId.")?;
        let tx =
            rusqlite::Transaction::new_unchecked(ctx.db, rusqlite::TransactionBehavior::Immediate)
                .map_err(error)?;
        let (bot, _) = crate::today::bots::calls::this_bot(&tx, ctx.thread)?
            .ok_or("Only the assigning bot can resume a task.")?;
        let mut result = delegation::resume_in_tx(&tx, &bot, project, child, prompt, request)?;
        if !selection.is_null() {
            project_git::bind_feature(ctx.root, &tx, child, &selection, writes)?;
        }
        let named = changes.as_deref().filter(|names| !names.is_empty());
        if let (Some(names), Some(followup)) = (named, result["followupId"].as_i64()) {
            if let Some(info) = project_git::isolate_changes(ctx.root, &tx, child, names)? {
                tx.execute(
                    "UPDATE followups SET text=text||?2 WHERE id=?1",
                    rusqlite::params![
                        followup,
                        format!(
                            "\n\n{}",
                            project_git::worktree_instruction_with_merge(&info, merge_allowed)
                        )
                    ],
                )
                .map_err(error)?;
                result["worktree"] = json!({"active":true,"branch":info.branch,"path":info.path,"repositories":info.repositories});
            }
        }
        if brief.grants.is_some() || !brief.refs.is_empty() {
            delegation::save_envelope(&tx, child, &effective_grants, &brief.refs)?;
        }
        tx.commit().map_err(error)?;
        if let Some(followup_id) = result["followupId"].as_i64() {
            let sent = crate::workspace::bridge::steer(ctx.root, ctx.db, child, followup_id)?;
            (ctx.notify)(Effect::Drain(child));
            result["delivery"] = json!(if sent { "steered" } else { "queued" });
        }
        return Ok(result);
    }
    let created = delegation::create(ctx.db, ctx.thread, project, prompt, request)?;
    let child = created["id"].as_str().ok_or("The task was not created.")?;
    let fid = if known {
        project_git::feature_id(ctx.db, child)?
    } else {
        match project_git::bind_feature(ctx.root, ctx.db, child, &selection, writes) {
            Ok(fid) => fid,
            Err(reason) => {
                delegation::abandon(ctx.db, child, request, &reason)?;
                return Err(reason);
            }
        }
    };

    if !writes && changes.as_ref().is_some_and(Vec::is_empty) && fid.is_none() {
        project_git::apply_changes(ctx.root, ctx.db, child, Some(&[]))?;
    }
    let isolation = if writes {
        let made = match &changes {
            Some(names) => project_git::isolate_changes(ctx.root, ctx.db, child, names),
            None => project_git::isolate_for_task(ctx.root, ctx.db, child),
        };
        match made {
            Ok(info) => info,
            Err(reason) => {
                if !known {
                    delegation::abandon(ctx.db, child, request, &reason)?;
                }
                return Err(reason);
            }
        }
    } else {
        None
    };
    if !known {
        if let Some(title) = &brief.title {
            ctx.db
                .execute(
                    "UPDATE threads SET title=? WHERE id=?",
                    rusqlite::params![title, child],
                )
                .map_err(error)?;
        }
        if !effective_grants.is_empty() || !brief.refs.is_empty() {
            delegation::save_envelope(ctx.db, child, &effective_grants, &brief.refs)?;
        }
        let text = match &isolation {
            Some(info) => format!(
                "{prompt}\n\n{}",
                project_git::worktree_instruction_with_merge(info, merge_allowed)
            ),
            None => brief.text.clone(),
        };
        (ctx.notify)(Effect::Start {
            thread: child,
            request,
            text: &text,
            options: Box::new(match chosen {
                Some(runner) => crate::workspace::Options::builtin(runner)
                    .in_bot_preset(ctx.db, ctx.root, ctx.thread)
                    .apply_tier_for_current_runner(ctx.root, tier),
                None => ctx
                    .options
                    .fresh()
                    .in_bot_preset(ctx.db, ctx.root, ctx.thread)
                    .with_tier(ctx.root, tier),
            }),
        });
    }
    let mut result = json!({
        "instruction":"To continue when it finishes, call wait_for with kind session and this sessionId, then end your turn.",
        "sessionId":child,
        "started":!known,
    });
    result["featureId"] = json!(fid.or(project_git::feature_id(ctx.db, child)?));
    if let Some(info) = isolation {
        result["worktree"] = json!({"active":true,"branch":info.branch,"path":info.path,"repositories":info.repositories});
        if changes.is_none() && info.repositories.len() > 1 {
            result["note"] = json!(NAME_THE_CHANGES);
        }
    }
    Ok(result)
}
pub(super) fn stop(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot stop bot tasks.".into());
    }
    let child = args["sessionId"].as_str().unwrap_or("");
    if delegation::put_away(ctx.db, ctx.thread, child)? {
        return Ok(json!({"putAway":true,"sessionId":child}));
    }
    let dropped = delegation::stop(ctx.db, ctx.thread, child)?;
    let _ = crate::workspace::cancel::stop_work(child.to_owned());
    super::login_code::close(ctx.db, child);
    Ok(json!({"droppedQueued":dropped,"sessionId":child,"stopped":true}))
}

pub(super) fn settle(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot stop leftover work.".into());
    }
    let child = args["sessionId"].as_str().unwrap_or("");
    let note = args["note"].as_str().unwrap_or("").trim();
    if note.is_empty() || note.chars().count() > 200 {
        return Err("Give note: the user's reason in 1 to 200 characters.".into());
    }
    let (bot, _) = crate::today::bots::calls::this_bot(ctx.db, ctx.thread)?
        .ok_or("Only the assigning bot can stop leftover work.")?;
    let owned: bool = ctx
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks k JOIN threads p ON p.id=k.parent_thread_id WHERE k.child_thread_id=?1 AND p.space_id=?2)",
            rusqlite::params![child, bot],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !owned {
        return Err("Choose a task sessionId of this bot.".into());
    }
    super::bot_handoff::user_message(ctx.db, ctx.thread).map_err(|_| {
        "Leftover work is stopped only when the user says so in a message they send in this conversation. Ask the user."
            .to_owned()
    })?;
    delegation::settle(ctx.db, child, true, note)?;
    Ok(json!({"sessionId":child,"settled":true}))
}

pub(super) fn revision(db: &rusqlite::Connection, bot: &str) -> Result<i64> {
    db.query_row(
        "SELECT coalesce((SELECT revision FROM bot_profile_revisions WHERE bot_id=?),0)",
        [bot],
        |r| r.get(0),
    )
    .map_err(error)
}

pub(super) fn notices(db: &rusqlite::Connection, org: &str, bot: &str) -> Result<Vec<Value>> {
    let mut stmt = db
        .prepare(
            "SELECT id,before_rev,after_rev,diff_summary FROM soul_change_notice
        WHERE org=? AND bot_id=? AND acknowledged=0 ORDER BY after_rev",
        )
        .map_err(error)?;
    let rows = stmt
        .query_map([org, bot], |r| {
            Ok(
                json!({"id":r.get::<_,i64>(0)?,"before_rev":r.get::<_,i64>(1)?,
        "after_rev":r.get::<_,i64>(2)?,"diff_summary":r.get::<_,String>(3)?,"acknowledged":false}),
            )
        })
        .map_err(error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)
}

#[derive(Default, PartialEq, serde::Serialize)]
pub(super) struct Profile {
    pub soul: String,
    identity: String,
    user_context: String,
    memory_notes: String,
    #[serde(skip)]
    rules: String,
    #[serde(skip)]
    open_threads: String,
}

impl Profile {
    pub fn parse(memory: &str) -> Self {
        let mut profile = Self::default();
        let mut section = "memory_notes";
        for line in memory.trim().lines() {
            let heading = line
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_ascii_lowercase();
            let facts = matches!(section, "identity" | "user_context" | "memory_notes");
            section = match heading.as_str() {
                "## soul" => "soul",
                "## curated facts" | "## facts" => "memory_notes",
                "## do-not rules" | "## do-not" | "## donot" => "rules",
                "## open threads" => "open_threads",
                "### identity" if facts => "identity",
                "### user context" if facts => "user_context",
                "### memory notes" if facts => "memory_notes",
                _ => {
                    let target = match section {
                        "soul" => &mut profile.soul,
                        "identity" => &mut profile.identity,
                        "user_context" => &mut profile.user_context,
                        "rules" => &mut profile.rules,
                        "open_threads" => &mut profile.open_threads,
                        _ => &mut profile.memory_notes,
                    };
                    target.push_str(line);
                    target.push('\n');
                    continue;
                }
            }
        }
        for value in [
            &mut profile.soul,
            &mut profile.identity,
            &mut profile.user_context,
            &mut profile.memory_notes,
            &mut profile.rules,
            &mut profile.open_threads,
        ] {
            *value = value.trim().to_owned();
        }
        profile
    }

    pub fn edit(&mut self, layer: &str, value: &str) -> Result<String> {
        let target = match layer {
            "soul" => &mut self.soul,
            "identity" => &mut self.identity,
            "user_context" => &mut self.user_context,
            "memory_notes" => &mut self.memory_notes,
            _ => return Err("Choose soul, identity, user_context or memory_notes.".into()),
        };
        *target = value.trim().to_owned();
        let updated=format!("## SOUL\n{}\n\n## Curated Facts\n### Identity\n{}\n### User Context\n{}\n### Memory Notes\n{}\n\n## Do-Not Rules\n{}\n\n## Open Threads\n{}",self.soul,self.identity,self.user_context,self.memory_notes,self.rules,self.open_threads);
        if updated.chars().count() > 8000 {
            return Err("Bot memory must fit within 8000 characters.".into());
        }
        let parsed = Self::parse(&updated);
        if parsed != *self {
            return Err("Do not include profile section headings in a layer.".into());
        }
        Ok(updated)
    }
}
