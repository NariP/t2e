use super::{error, Context, Effect, Result, Scope};
use crate::jobs::swarm_board::{self, ActorContext, SwarmBoardStatus, DEFAULT_LEASE_SECS};
use crate::onboarding::RunnerId;
use crate::organizations::project_git;
use crate::today::bots::{self, log as bot_log};
use crate::workspace::model::{delegation, relay};
use chrono::{DateTime, Utc};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TaskSeed {
    id: Option<String>,
    title: String,
    #[serde(default)]
    detail: String,
    #[serde(default)]
    depends_on: Vec<String>,
}

struct BoardCaller {
    actor: ActorContext,
    project_id: String,
    org_id: String,
    repo_root: String,
    caller_handle: String,
    caller_depth: i64,
    caller_bot_id: Option<String>,
    space_kind: String,
}

fn now_secs() -> i64 {
    crate::clock::moment().timestamp()
}

fn canonical_dir(raw: &str) -> Result<String> {
    PathBuf::from(raw)
        .canonicalize()
        .map_err(error)?
        .into_os_string()
        .into_string()
        .map_err(|_| "Invalid repository path.".to_owned())
}

fn resolve_caller(
    ctx: &Context,
    board_id: Option<&str>,
    project_arg: Option<&str>,
) -> Result<BoardCaller> {
    let (space_id, space_kind, org_id, space_path): (String, String, String, String) = ctx
        .db
        .query_row(
            "SELECT s.id, s.kind, s.org, s.path FROM threads t JOIN spaces s ON s.id=t.space_id
             WHERE t.id=?1 AND t.archived=0 AND s.connected=1",
            [ctx.thread],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|_| "Choose an active project or bot conversation.".to_owned())?;
    if space_kind != "project" && space_kind != "bot" {
        return Err("swarm_board is available in project or bot conversations.".into());
    }
    let member_row: Option<(String, i64, Option<String>)> = if let Some(bid) = board_id {
        ctx.db
            .query_row(
                "SELECT handle, depth, bot_id FROM swarm_members WHERE board_id=?1 AND thread_id=?2 LIMIT 1",
                params![bid, ctx.thread],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(error)?
    } else {
        None
    };

    let (project_id, raw_path) = if space_kind == "project" {
        (space_id.clone(), space_path)
    } else {
        let explicit = project_arg
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if let Some(pid) = explicit {
            if !bots::covers(ctx.db, &space_id, &org_id, &pid)? {
                return Err("This project is outside the bot's approved scope.".into());
            }
            let p: String = ctx
                .db
                .query_row(
                    "SELECT path FROM spaces WHERE id=?1 AND org=?2 AND kind='project' AND connected=1",
                    params![pid, org_id],
                    |r| r.get(0),
                )
                .map_err(|_| "Choose a connected project in this organization.".to_owned())?;
            (pid, p)
        } else if let Some(bid) = board_id {
            let (pid, repo): (String, String) = ctx
                .db
                .query_row(
                    "SELECT project_id, repo_root FROM swarm_boards WHERE id=?1 AND org=?2",
                    params![bid, org_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| format!("Swarm board {bid} was not found."))?;
            if !pid.is_empty() && !bots::covers(ctx.db, &space_id, &org_id, &pid)? {
                return Err("Swarm board project is outside the bot's approved scope.".into());
            }
            (pid, repo)
        } else {
            return Err(
                "Specify projectId when creating a swarm board from a bot conversation.".into(),
            );
        }
    };
    let repo_root = canonical_dir(&raw_path)?;
    let (caller_handle, caller_depth, caller_bot_id) = match member_row {
        Some((h, d, b)) => (h, d, b),
        None if space_kind == "bot" => ("lead".to_owned(), 0, Some(space_id.clone())),
        None => {
            let is_lead: bool = board_id
                .map(|bid| {
                    ctx.db
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM swarm_boards WHERE id=?1 AND lead_thread_id=?2)",
                            params![bid, ctx.thread],
                            |r| r.get(0),
                        )
                        .unwrap_or(false)
                })
                .unwrap_or(false);
            if is_lead {
                ("lead".to_owned(), 0, None)
            } else {
                (ctx.thread.to_owned(), 0, None)
            }
        }
    };

    Ok(BoardCaller {
        actor: ActorContext {
            agent_id: caller_handle.clone(),
            org_id: org_id.clone(),
            repo_root: repo_root.clone(),
        },
        project_id,
        org_id,
        repo_root,
        caller_handle,
        caller_depth,
        caller_bot_id,
        space_kind,
    })
}

fn require_board_id(args: &Value) -> Result<String> {
    args["boardId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "boardId is required.".to_owned())
}

fn string_list(val: &Value) -> Vec<String> {
    val.as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| {
            v.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        })
        .collect()
}

fn gen_id(prefix: &str) -> String {
    format!(
        "{prefix}-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..12]
    )
}

fn handle_from_name(raw: &str) -> String {
    let slug: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = slug.trim_matches('-').to_owned();
    if trimmed.is_empty() {
        "bot-specialist".to_owned()
    } else {
        trimmed.chars().take(48).collect()
    }
}

fn check_capacity(
    db: &rusqlite::Connection,
    status: &SwarmBoardStatus,
    caller_depth: i64,
    handle: &str,
) -> Result<()> {
    if caller_depth + 1 > status.max_depth {
        return Err(format!(
            "Swarm depth limit ({}) reached; depth {} cannot spawn sub-workers.",
            status.max_depth, caller_depth
        ));
    }
    let normalized = handle.trim().trim_start_matches('@').to_ascii_lowercase();
    if status
        .members
        .iter()
        .any(|m| m.handle == normalized && m.state == "running")
    {
        return Err(format!(
            "Member @{normalized} is already running on this board."
        ));
    }
    let running = status
        .members
        .iter()
        .filter(|m| m.role != "lead" && m.state == "running")
        .count() as i64;
    if running >= status.max_concurrent {
        return Err(format!(
            "Swarm concurrency limit ({}) reached; wait for a running member to finish.",
            status.max_concurrent
        ));
    }
    let _ = db;
    Ok(())
}

fn runner_options(
    ctx: &Context,
    runner_arg: Option<&str>,
    fallback: Option<RunnerId>,
    tier: &str,
) -> Result<crate::workspace::Options> {
    if let Some(raw) = runner_arg.map(str::trim).filter(|s| !s.is_empty()) {
        let parsed: RunnerId = raw
            .parse()
            .map_err(|_| "runner must be claude, codex or gemini.".to_owned())?;
        return Ok(crate::workspace::Options::builtin(parsed)
            .in_bot_preset(ctx.db, ctx.root, ctx.thread)
            .apply_tier_for_current_runner(ctx.root, tier));
    }
    if let Some(r) = fallback {
        return Ok(crate::workspace::Options::builtin(r)
            .in_bot_preset(ctx.db, ctx.root, ctx.thread)
            .apply_tier_for_current_runner(ctx.root, tier));
    }
    Ok(ctx
        .options
        .fresh()
        .in_bot_preset(ctx.db, ctx.root, ctx.thread)
        .with_tier(ctx.root, tier))
}

fn create_action(ctx: &Context, args: &Value) -> Result<Value> {
    let caller = resolve_caller(ctx, None, args["projectId"].as_str())?;
    let board_id = args["boardId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| gen_id("b"));
    let title = args["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("title is required when creating a swarm board.")?;
    let max_concurrent = args["maxConcurrent"].as_i64().unwrap_or(3).clamp(1, 6);
    let max_depth = args["maxDepth"].as_i64().unwrap_or(2).clamp(1, 2);
    let now = now_secs();
    let lead_actor = ActorContext {
        agent_id: "lead".to_owned(),
        org_id: caller.org_id.clone(),
        repo_root: caller.repo_root.clone(),
    };
    let board = swarm_board::create_board_conn(ctx.db, &board_id, &lead_actor, title, now)?;
    let staging = format!("team/{}", board.id);
    swarm_board::configure_team_board(
        ctx.db,
        &lead_actor,
        &board.id,
        &caller.project_id,
        ctx.thread,
        caller.caller_bot_id.as_deref(),
        Some(&staging),
        None,
        max_concurrent,
        max_depth,
        now,
    )?;
    swarm_board::upsert_member(
        ctx.db,
        &board.id,
        "lead",
        Some(ctx.thread),
        "lead",
        caller.caller_bot_id.as_deref(),
        0,
        "active",
        None,
        None,
        now,
    )?;

    let seeds: Vec<TaskSeed> = if let Some(list) = args.get("tasks").filter(|v| !v.is_null()) {
        serde_json::from_value(list.clone()).map_err(|e| format!("tasks: {e}"))?
    } else {
        Vec::new()
    };
    let mut created_tasks = Vec::new();
    for (idx, seed) in seeds.into_iter().enumerate() {
        let tid = seed
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("task-{}", idx + 1));
        let task = swarm_board::create_task_with_deps(
            ctx.db,
            &lead_actor,
            &board.id,
            &tid,
            &seed.title,
            &seed.detail,
            seed.depends_on,
            now + idx as i64,
        )?;
        created_tasks.push(task);
    }

    Ok(json!({
        "created": true,
        "board": board,
        "state": "active",
        "projectId": caller.project_id,
        "stagingBranch": staging,
        "maxConcurrent": max_concurrent,
        "maxDepth": max_depth,
        "tasks": created_tasks,
    }))
}

#[allow(clippy::too_many_arguments)]
fn spawn_member_worker(
    ctx: &Context,
    caller: &BoardCaller,
    status: &SwarmBoardStatus,
    handle: &str,
    role: &str,
    bot_id: Option<&str>,
    task_id: Option<&str>,
    prompt: &str,
    tier: &str,
    options: crate::workspace::Options,
    request_id: &str,
) -> Result<Value> {
    let lead_or_caller = if !status.lead_thread.is_empty() && caller.space_kind == "bot" {
        status.lead_thread.as_str()
    } else {
        ctx.thread
    };
    let created = delegation::create(
        ctx.db,
        lead_or_caller,
        &status.project_id,
        prompt,
        request_id,
    )?;
    let child = created["id"]
        .as_str()
        .ok_or("Failed to allocate worker thread.")?
        .to_owned();
    let isolation = if tier == "build" {
        match project_git::isolate_for_task(ctx.root, ctx.db, &child) {
            Ok(info) => info,
            Err(reason) => {
                let _ = delegation::abandon(ctx.db, &child, request_id, &reason);
                return Err(reason);
            }
        }
    } else {
        None
    };

    let normalized_handle = handle.trim().trim_start_matches('@').to_ascii_lowercase();
    let now = now_secs();
    if let Some(tid) = task_id {
        let worker_actor = ActorContext {
            agent_id: normalized_handle.clone(),
            org_id: caller.org_id.clone(),
            repo_root: caller.repo_root.clone(),
        };
        if let Err(reason) = swarm_board::claim_task_conn(
            ctx.db,
            &worker_actor,
            &status.board.id,
            tid,
            DEFAULT_LEASE_SECS,
            now,
        ) {
            let _ = delegation::abandon(ctx.db, &child, request_id, &reason);
            return Err(reason);
        }
        if let Some(info) = &isolation {
            swarm_board::set_task_branch(ctx.db, &status.board.id, tid, Some(&info.branch))?;
        }
    }

    let branch = isolation.as_ref().map(|i| i.branch.as_str());
    let wpath = isolation.as_ref().map(|i| i.path.as_str());
    swarm_board::upsert_member(
        ctx.db,
        &status.board.id,
        &normalized_handle,
        Some(&child),
        role,
        bot_id,
        caller.caller_depth + 1,
        "running",
        branch,
        wpath,
        now,
    )?;

    let board_brief = format!(
        "{prompt}\n\nSwarm board coordination: boardId=\"{}\", yourHandle=\"@{}\"{}.\nUse swarm_board {{ action: \"post\" | \"heartbeat\" | \"complete\", boardId: \"{}\" }} to report progress or hand off. Use ask_lead for factual, choice, or permission questions.",
        status.board.id,
        normalized_handle,
        task_id
            .map(|t| format!(", taskId=\"{t}\""))
            .unwrap_or_default(),
        status.board.id,
    );
    let final_text = match &isolation {
        Some(info) => format!(
            "{board_brief}\n\n{}",
            project_git::worktree_instruction_with_merge(info, false)
        ),
        None => board_brief,
    };
    ctx.db
        .execute(
            "UPDATE threads SET title=?1 WHERE id=?2",
            params![
                format!("@{normalized_handle} · {}", status.board.title),
                child
            ],
        )
        .map_err(error)?;

    (ctx.notify)(Effect::Start {
        thread: &child,
        request: request_id,
        text: &final_text,
        options: Box::new(options),
    });

    Ok(json!({
        "spawned": true,
        "boardId": status.board.id,
        "handle": normalized_handle,
        "role": role,
        "botId": bot_id,
        "sessionId": child,
        "taskId": task_id,
        "worktreeBranch": branch,
    }))
}

fn spawn_worker_action(ctx: &Context, args: &Value) -> Result<Value> {
    let board_id = require_board_id(args)?;
    let caller = resolve_caller(ctx, Some(&board_id), None)?;
    let status = swarm_board::board_status(ctx.db, &caller.actor, &board_id, now_secs())?;
    let handle = args["handle"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("handle is required.")?;
    check_capacity(ctx.db, &status, caller.caller_depth, handle)?;
    let prompt = args["prompt"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("prompt is required.")?;
    let tier = args["tier"].as_str().unwrap_or("build");
    if !matches!(tier, "design" | "review" | "build") {
        return Err("tier must be design, review or build.".into());
    }
    let options = runner_options(ctx, args["runner"].as_str(), None, tier)?;
    let request_id = args["requestId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    spawn_member_worker(
        ctx,
        &caller,
        &status,
        handle,
        "worker",
        None,
        args["taskId"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        prompt,
        tier,
        options,
        &request_id,
    )
}

fn invite_bot_action(ctx: &Context, args: &Value) -> Result<Value> {
    let board_id = require_board_id(args)?;
    let caller = resolve_caller(ctx, Some(&board_id), None)?;
    let status = swarm_board::board_status(ctx.db, &caller.actor, &board_id, now_secs())?;
    let hidden = crate::today::dialogue::privacy(ctx.root, &caller.org_id)?;
    let wanted_id = args["botId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let wanted_name = args["botName"]
        .as_str()
        .map(str::trim)
        .map(|s| s.trim_start_matches('@'))
        .filter(|s| !s.is_empty());
    if wanted_id.is_none() && wanted_name.is_none() {
        return Err("botId or botName is required for invite_bot.".into());
    }
    let mut stmt = ctx
        .db
        .prepare(
            "SELECT s.id, s.name, s.memory, coalesce(json_extract(c.definition,'$.duty'),'')
             FROM spaces s LEFT JOIN bot_config c ON c.bot_id=s.id
             WHERE s.kind='bot' AND s.connected=1 AND s.org=?1
               AND NOT EXISTS(SELECT 1 FROM bot_renderer_settings WHERE bot_id=s.id AND paused=1)
             ORDER BY s.name, s.id",
        )
        .map_err(error)?;
    let candidates = stmt
        .query_map([&caller.org_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    drop(stmt);

    let Some((bot_id, bot_name, bot_memory, bot_duty)) =
        candidates.into_iter().find(|(id, name, _, _)| {
            !hidden.iter().any(|h| h == id)
                && wanted_id.is_none_or(|w| w == id)
                && wanted_name.is_none_or(|w| name.eq_ignore_ascii_case(w))
        })
    else {
        return Err("No matching active resident bot in this organization.".into());
    };
    if !bots::covers(ctx.db, &bot_id, &caller.org_id, &status.project_id)? {
        return Err("Resident bot does not cover this board's project.".into());
    }

    let handle = args["handle"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| handle_from_name(&bot_name));
    check_capacity(ctx.db, &status, caller.caller_depth, &handle)?;

    let instruction = args["instruction"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("instruction is required for invite_bot.")?;
    let tier = args["tier"].as_str().unwrap_or("build");
    if !matches!(tier, "design" | "review" | "build") {
        return Err("tier must be design, review or build.".into());
    }
    let def = bots::definition(ctx.db, &caller.org_id, &bot_id)?;
    let (recent_logs, _) = bot_log::list(ctx.db, &caller.org_id, &bot_id, Some(5), None)?;
    let logs_summary: Vec<String> = recent_logs
        .into_iter()
        .map(|entry| format!("- [{}] {}", entry.date, entry.title))
        .collect();
    let prompt = format!(
        "Invited resident specialist bot: {} (id: {bot_id}, handle: @{handle}).\nResponsibility: {bot_duty}\nMemory preview:\n{}\nRecent bot_log:\n{}\n\nAssignment:\n{instruction}",
        bot_name,
        bot_memory.chars().take(1500).collect::<String>(),
        if logs_summary.is_empty() {
            "(none)".to_owned()
        } else {
            logs_summary.join("\n")
        },
    );
    let options = runner_options(ctx, args["runner"].as_str(), def.runner, tier)?;
    let request_id = args["requestId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    spawn_member_worker(
        ctx,
        &caller,
        &status,
        &handle,
        "resident_bot",
        Some(&bot_id),
        args["taskId"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        &prompt,
        tier,
        options,
        &request_id,
    )
}

fn complete_action(ctx: &Context, args: &Value) -> Result<Value> {
    let board_id = require_board_id(args)?;
    let caller = resolve_caller(ctx, Some(&board_id), None)?;
    let task_id = args["taskId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("taskId is required.")?;
    let summary = args["summary"].as_str().unwrap_or("");
    let artifacts = string_list(&args["artifacts"]);
    let now = now_secs();
    let task = swarm_board::complete_task_conn(
        ctx.db,
        &caller.actor,
        &board_id,
        task_id,
        summary,
        artifacts,
        now,
    )?;
    if let Ok(Some(branch)) = project_git::active_branch(ctx.db, ctx.thread) {
        swarm_board::set_task_branch(ctx.db, &board_id, task_id, Some(&branch))?;
    }
    let _ = swarm_board::update_member_state(ctx.db, &board_id, &caller.caller_handle, "idle", now);
    if let Some(bot_id) = caller.caller_bot_id.as_deref() {
        let title: String = format!("Board {board_id}: {task_id}")
            .chars()
            .take(bot_log::TITLE_MAX)
            .collect();
        let date = DateTime::<Utc>::from_timestamp(now, 0)
            .unwrap_or_else(Utc::now)
            .date_naive();
        let tags = vec!["swarm-board".to_owned(), board_id.clone()];
        let log_key: String = format!("board-{board_id}-{task_id}")
            .chars()
            .take(80)
            .collect();
        let _ = bot_log::add(
            ctx.db,
            &caller.org_id,
            bot_id,
            bot_log::NewEntry {
                key: Some(&log_key),
                title: &title,
                body: task.summary.as_deref().unwrap_or(summary),
                source: ctx.thread,
                tags: &tags,
                date,
            },
            now,
        );
    }
    Ok(json!({ "completed": true, "task": task }))
}

fn post_action(ctx: &Context, args: &Value) -> Result<Value> {
    let board_id = require_board_id(args)?;
    let caller = resolve_caller(ctx, Some(&board_id), None)?;
    let message_id = args["messageId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| gen_id("msg"));
    let body = args["body"].as_str().unwrap_or("");
    let mentions = string_list(&args["mentions"]);
    let artifacts = string_list(&args["artifactPaths"]);
    let now = now_secs();
    let msg = swarm_board::post_message_conn(
        ctx.db,
        &caller.actor,
        &board_id,
        &message_id,
        body,
        mentions,
        artifacts,
        now,
    )?;
    let _ = swarm_board::reconcile_members_with_tasks(ctx.db, &board_id, now);

    let mut woken = Vec::new();
    for handle in &msg.mentions {
        let target: Option<(Option<String>, String, i64)> = ctx
            .db
            .query_row(
                "SELECT m.thread_id, m.state, coalesce(t.archived, 0)
                 FROM swarm_members m LEFT JOIN threads t ON t.id = m.thread_id
                 WHERE m.board_id=?1 AND m.handle=?2",
                params![board_id, handle],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(error)?;
        if let Some((Some(target_thread), member_state, archived)) = target {
            if target_thread != ctx.thread
                && archived == 0
                && !matches!(member_state.as_str(), "stopped" | "interrupted" | "failed")
                && crate::routines::model::agent_settled(ctx.db, &target_thread).unwrap_or(false)
            {
                let wake_req = format!("swarm-wake-{}-{}", msg.id, handle);
                let wake_body = format!(
                    "Swarm board @mention on {board_id} from @{}: {}\nCheck unread mentions with swarm_board {{ action: \"unread\", boardId: \"{board_id}\" }} and ack them.",
                    caller.caller_handle, msg.body
                );
                if relay::send_action(
                    ctx.db,
                    ctx.thread,
                    &target_thread,
                    "ask",
                    &wake_body,
                    &wake_req,
                    ctx.options.fresh(),
                )
                .is_ok()
                {
                    (ctx.notify)(Effect::Drain(&target_thread));
                    woken.push(handle.clone());
                }
            }
        }
    }
    Ok(json!({ "posted": true, "message": msg, "woken": woken }))
}

fn run_git(dir: &Path, args: &[&str]) -> std::result::Result<String, String> {
    let mut cmd = Command::new("git");
    #[cfg(test)]
    cmd.env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1");
    let output = cmd
        .args(args)
        .current_dir(dir)
        .output()
        .map_err(|e| format!("git {}: {e}", args.join(" ")))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        return Err(format!("{}{}", stderr.trim(), stdout.trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

fn integrate_action(ctx: &Context, args: &Value) -> Result<Value> {
    let board_id = require_board_id(args)?;
    let caller = resolve_caller(ctx, Some(&board_id), None)?;
    let now = now_secs();
    let status = swarm_board::board_status(ctx.db, &caller.actor, &board_id, now)?;
    let staging_branch = status
        .staging_branch
        .clone()
        .unwrap_or_else(|| format!("team/{}", status.board.id));
    let finalize = args["finalize"].as_bool().unwrap_or(true);
    let custom_summary = args["summary"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut branches = BTreeSet::new();
    for task in &status.tasks {
        if let Some(b) = task
            .branch
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            branches.insert(b.to_owned());
        }
    }
    for member in &status.members {
        if let Some(b) = member
            .worktree_branch
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            branches.insert(b.to_owned());
        }
    }

    let repo_dir = Path::new(&caller.repo_root);
    let has_git = run_git(repo_dir, &["rev-parse", "--verify", "HEAD"]).is_ok();
    let mut staging_path_used = status.staging_path.clone();
    let mut merged = Vec::new();

    if has_git && !branches.is_empty() {
        let worktree_root = ctx.root.join("worktrees");
        std::fs::create_dir_all(&worktree_root).map_err(error)?;
        let target_dir = worktree_root.join(format!("team-{}", status.board.id));
        if !target_dir.exists() {
            let target_str = target_dir.to_string_lossy().into_owned();
            if run_git(
                repo_dir,
                &[
                    "rev-parse",
                    "--verify",
                    &format!("refs/heads/{staging_branch}"),
                ],
            )
            .is_ok()
            {
                run_git(
                    repo_dir,
                    &["worktree", "add", "--", &target_str, &staging_branch],
                )?;
            } else {
                run_git(
                    repo_dir,
                    &[
                        "worktree",
                        "add",
                        "-b",
                        &staging_branch,
                        "--",
                        &target_str,
                        "HEAD",
                    ],
                )?;
            }
        }
        staging_path_used = Some(target_dir.to_string_lossy().into_owned());
        for branch in &branches {
            if branch == &staging_branch {
                continue;
            }
            if let Err(conflict) = run_git(&target_dir, &["merge", "--no-edit", branch]) {
                let _ = run_git(&target_dir, &["merge", "--abort"]);
                let err_summary = format!("Merge conflict integrating {branch}: {conflict}");
                swarm_board::set_board_state(
                    ctx.db,
                    &caller.actor,
                    &status.board.id,
                    "active",
                    Some(&err_summary),
                    Some(&staging_branch),
                    staging_path_used.as_deref(),
                    now,
                )?;
                return Ok(json!({
                    "integrated": false,
                    "conflictedBranch": branch,
                    "error": err_summary,
                    "stagingBranch": staging_branch,
                    "stagingPath": staging_path_used,
                    "mergedBranches": merged,
                }));
            }
            merged.push(branch.clone());
        }
    }

    let summary_text = custom_summary.map(str::to_owned).unwrap_or_else(|| {
        format!(
            "Integrated {} branch(es) across {} task(s) on {staging_branch}.",
            merged.len(),
            status.tasks.len()
        )
    });
    let next_state = if finalize { "done" } else { "active" };
    swarm_board::set_board_state(
        ctx.db,
        &caller.actor,
        &status.board.id,
        next_state,
        Some(&summary_text),
        Some(&staging_branch),
        staging_path_used.as_deref(),
        now,
    )?;

    Ok(json!({
        "integrated": true,
        "finalized": finalize,
        "state": next_state,
        "stagingBranch": staging_branch,
        "stagingPath": staging_path_used,
        "mergedBranches": merged,
        "summary": summary_text,
    }))
}

pub(super) fn call(ctx: &Context, _scope: &Scope, args: &Value) -> Result<Value> {
    let action = args["action"].as_str().map(str::trim).unwrap_or("status");
    match action {
        "status" => {
            let board_id = require_board_id(args)?;
            let caller = resolve_caller(ctx, Some(&board_id), args["projectId"].as_str())?;
            let status = swarm_board::board_status(ctx.db, &caller.actor, &board_id, now_secs())?;
            serde_json::to_value(status).map_err(error)
        }
        "unread" => {
            let board_id = require_board_id(args)?;
            let caller = resolve_caller(ctx, Some(&board_id), args["projectId"].as_str())?;
            let handle = args["handle"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&caller.caller_handle);
            let unread =
                swarm_board::unread_mentions_for(ctx.db, &caller.actor, &board_id, handle)?;
            Ok(json!({ "unread": unread }))
        }
        _ if ctx.read_only => {
            Err("This conversation is read-only; it cannot modify swarm boards.".into())
        }
        "create" => create_action(ctx, args),
        "add_task" => {
            let board_id = require_board_id(args)?;
            let caller = resolve_caller(ctx, Some(&board_id), None)?;
            let task_id = args["taskId"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| gen_id("task"));
            let title = args["title"].as_str().unwrap_or("");
            let detail = args["detail"].as_str().unwrap_or("");
            let deps = string_list(&args["dependsOn"]);
            let task = swarm_board::create_task_with_deps(
                ctx.db,
                &caller.actor,
                &board_id,
                &task_id,
                title,
                detail,
                deps,
                now_secs(),
            )?;
            Ok(json!({ "task": task }))
        }
        "claim" => {
            let board_id = require_board_id(args)?;
            let caller = resolve_caller(ctx, Some(&board_id), None)?;
            let task_id = args["taskId"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("taskId is required.")?;
            let lease = args["leaseSeconds"].as_i64().unwrap_or(DEFAULT_LEASE_SECS);
            let now = now_secs();
            let task = swarm_board::claim_task_conn(
                ctx.db,
                &caller.actor,
                &board_id,
                task_id,
                lease,
                now,
            )?;
            let _ = swarm_board::update_member_state(
                ctx.db,
                &board_id,
                &caller.caller_handle,
                "running",
                now,
            );
            Ok(json!({ "task": task }))
        }
        "heartbeat" => {
            let board_id = require_board_id(args)?;
            let caller = resolve_caller(ctx, Some(&board_id), None)?;
            let task_id = args["taskId"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("taskId is required.")?;
            let lease = args["leaseSeconds"].as_i64().unwrap_or(DEFAULT_LEASE_SECS);
            let task = swarm_board::heartbeat_task(
                ctx.db,
                &caller.actor,
                &board_id,
                task_id,
                lease,
                now_secs(),
            )?;
            Ok(json!({ "task": task }))
        }
        "complete" => complete_action(ctx, args),
        "spawn_worker" => spawn_worker_action(ctx, args),
        "invite_bot" => invite_bot_action(ctx, args),
        "post" => post_action(ctx, args),
        "ack" => {
            let board_id = require_board_id(args)?;
            let caller = resolve_caller(ctx, Some(&board_id), None)?;
            let handle = args["handle"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&caller.caller_handle);
            let ids = string_list(&args["messageIds"]);
            let acked = swarm_board::acknowledge_mentions_conn(
                ctx.db,
                &caller.actor,
                &board_id,
                handle,
                &ids,
                now_secs(),
            )?;
            Ok(json!({ "acked": acked }))
        }
        "integrate" => integrate_action(ctx, args),
        _ => Err(format!("Unsupported swarm_board action: {action}")),
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{call_as, call_noting};
    use crate::workspace::model::database;
    use serde_json::json;

    #[test]
    fn f03_04_bot_creates_board_enforces_depth_and_concurrency_invites_bot_and_integrates() {
        let home = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let db = database(home.path()).unwrap();
        let repo_str = repo.path().to_string_lossy().into_owned();
        db.execute_batch(&format!(
            "INSERT INTO spaces(id,kind,name,org,path,memory) VALUES
             ('p1','project','Main Repo','one','{}',''),
             ('lead-b','bot','Lead Bot','one','bot:lead-b',''),
             ('sec-b','bot','Sec Bot','one','bot:sec-b','Check auth boundaries');
             INSERT INTO bot_config(bot_id,definition,revision) VALUES
             ('lead-b','{{\"name\":\"Lead Bot\",\"duty\":\"Orchestrate\",\"skills\":[],\"projects\":[\"p1\"],\"runner\":null}}',1),
             ('sec-b','{{\"name\":\"Sec Bot\",\"duty\":\"Security audit\",\"skills\":[],\"projects\":[\"p1\"],\"runner\":null}}',1);
             INSERT INTO threads(id,space_id,title) VALUES('lead-chat','lead-b','Lead Home');",
            repo_str.replace('\'', "''"),
        ))
        .unwrap();

        let started = std::cell::RefCell::new(Vec::new());
        let notify = |effect: super::Effect| {
            if let super::Effect::Start { thread, .. } = effect {
                started.borrow_mut().push(thread.to_owned());
            }
        };

        let created = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({
                "action":"create",
                "boardId":"team-b1",
                "projectId":"p1",
                "title":"Feature Team",
                "maxConcurrent":2,
                "maxDepth":2,
                "tasks":[{"id":"t-api","title":"Build API"}]
            }),
            &notify,
        );
        assert_eq!(created["created"], true, "{created}");
        assert_eq!(created["stagingBranch"], "team/team-b1");

        let w1 = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({
                "action":"spawn_worker",
                "boardId":"team-b1",
                "handle":"api-dev",
                "taskId":"t-api",
                "prompt":"Build the API",
                "tier":"design",
                "requestId":"req-w1"
            }),
            &notify,
        );
        assert_eq!(w1["spawned"], true, "{w1}");
        let w1_thread = w1["sessionId"].as_str().unwrap().to_owned();

        let b_invite = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({
                "action":"invite_bot",
                "boardId":"team-b1",
                "botId":"sec-b",
                "handle":"sec",
                "instruction":"Review endpoints",
                "tier":"design",
                "requestId":"req-sec"
            }),
            &notify,
        );
        assert_eq!(b_invite["spawned"], true, "{b_invite}");
        assert_eq!(b_invite["role"], "resident_bot");
        let sec_thread = b_invite["sessionId"].as_str().unwrap().to_owned();

        let over_cap = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({
                "action":"spawn_worker",
                "boardId":"team-b1",
                "handle":"third",
                "prompt":"Exceed concurrency",
                "tier":"design",
                "requestId":"req-w3"
            }),
            &notify,
        );
        assert!(over_cap["error"]
            .as_str()
            .unwrap()
            .contains("concurrency limit"));

        let sub = call_noting(
            &db,
            &w1_thread,
            "swarm_board",
            &json!({
                "action":"spawn_worker",
                "boardId":"team-b1",
                "handle":"sub-1",
                "prompt":"Sub worker",
                "tier":"design",
                "requestId":"req-sub1"
            }),
            &notify,
        );
        assert!(sub["error"].as_str().unwrap().contains("concurrency limit"));

        let done_sec = call_noting(
            &db,
            &sec_thread,
            "swarm_board",
            &json!({"action":"add_task","boardId":"team-b1","taskId":"t-sec","title":"Audit"}),
            &notify,
        );
        assert_eq!(done_sec["task"]["id"], "t-sec");

        call_noting(
            &db,
            &sec_thread,
            "swarm_board",
            &json!({"action":"complete","boardId":"team-b1","taskId":"t-sec","summary":"Auth looks clean"}),
            &notify,
        );
        let log_count: i64 = db
            .query_row(
                "SELECT count(*) FROM bot_log WHERE bot_id='sec-b'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(log_count, 1);

        let depth2_ok = call_noting(
            &db,
            &w1_thread,
            "swarm_board",
            &json!({
                "action":"spawn_worker",
                "boardId":"team-b1",
                "handle":"sub-1",
                "prompt":"Depth 2 task",
                "tier":"design",
                "requestId":"req-d2"
            }),
            &notify,
        );
        assert_eq!(depth2_ok["spawned"], true, "{depth2_ok}");
        let sub_thread = depth2_ok["sessionId"].as_str().unwrap().to_owned();

        call_noting(
            &db,
            &w1_thread,
            "swarm_board",
            &json!({"action":"complete","boardId":"team-b1","taskId":"t-api","summary":"API built"}),
            &notify,
        );
        let depth3_err = call_noting(
            &db,
            &sub_thread,
            "swarm_board",
            &json!({
                "action":"spawn_worker",
                "boardId":"team-b1",
                "handle":"depth3",
                "prompt":"Should fail",
                "tier":"design",
                "requestId":"req-d3"
            }),
            &notify,
        );
        assert!(depth3_err["error"]
            .as_str()
            .unwrap()
            .contains("depth limit"));

        let ro_err = call_as(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({"action":"integrate","boardId":"team-b1"}),
            &notify,
            true,
        );
        assert!(ro_err["error"].is_string());

        let integrated = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({"action":"integrate","boardId":"team-b1"}),
            &notify,
        );
        assert_eq!(integrated["integrated"], true, "{integrated}");
        assert_eq!(integrated["state"], "done");
        assert_eq!(started.borrow().len(), 3);
    }

    #[test]
    fn f03_04_integrate_merges_worker_branches_into_team_staging_worktree() {
        let home = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let r = repo.path();
        super::run_git(r, &["init"]).unwrap();
        super::run_git(r, &["config", "user.email", "test@example.invalid"]).unwrap();
        super::run_git(r, &["config", "user.name", "Test User"]).unwrap();
        std::fs::write(r.join("README.md"), "base\n").unwrap();
        super::run_git(r, &["add", "README.md"]).unwrap();
        super::run_git(r, &["commit", "-m", "init"]).unwrap();
        let base_branch = super::run_git(r, &["branch", "--show-current"]).unwrap();

        super::run_git(r, &["checkout", "-b", "feat-a"]).unwrap();
        std::fs::write(r.join("a.txt"), "from-a\n").unwrap();
        super::run_git(r, &["add", "a.txt"]).unwrap();
        super::run_git(r, &["commit", "-m", "feat a"]).unwrap();

        super::run_git(r, &["checkout", &base_branch]).unwrap();
        super::run_git(r, &["checkout", "-b", "feat-b"]).unwrap();
        std::fs::write(r.join("b.txt"), "from-b\n").unwrap();
        super::run_git(r, &["add", "b.txt"]).unwrap();
        super::run_git(r, &["commit", "-m", "feat b"]).unwrap();
        super::run_git(r, &["checkout", &base_branch]).unwrap();

        let db = database(home.path()).unwrap();
        let repo_str = r.to_string_lossy().into_owned();
        db.execute_batch(&format!(
            "INSERT INTO spaces(id,kind,name,org,path,memory) VALUES
             ('p1','project','Repo','one','{}',''),
             ('lead-b','bot','Lead','one','bot:lead-merge','');
             INSERT INTO bot_config(bot_id,definition,revision) VALUES
             ('lead-b','{{\"name\":\"Lead\",\"duty\":\"Team\",\"skills\":[],\"projects\":[\"p1\"],\"runner\":null}}',1);
             INSERT INTO threads(id,space_id,title) VALUES('lead-chat','lead-b','Lead Home');",
            repo_str.replace('\'', "''"),
        ))
        .unwrap();

        let created = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({
                "action":"create",
                "boardId":"merge-b1",
                "projectId":"p1",
                "title":"Git Merge Board",
                "tasks":[
                    {"id":"t-a","title":"Part A"},
                    {"id":"t-b","title":"Part B"}
                ]
            }),
            &|_| {},
        );
        assert_eq!(created["created"], true, "{created}");
        crate::jobs::swarm_board::set_task_branch(&db, "merge-b1", "t-a", Some("feat-a")).unwrap();
        crate::jobs::swarm_board::set_task_branch(&db, "merge-b1", "t-b", Some("feat-b")).unwrap();

        let integrated = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({"action":"integrate","boardId":"merge-b1"}),
            &|_| {},
        );
        assert_eq!(integrated["integrated"], true, "{integrated}");
        assert_eq!(integrated["stagingBranch"], "team/merge-b1");
        assert_eq!(integrated["state"], "done");
        let staging_dir = std::path::PathBuf::from(integrated["stagingPath"].as_str().unwrap());
        assert!(staging_dir.join("a.txt").is_file());
        assert!(staging_dir.join("b.txt").is_file());
        assert_eq!(
            super::run_git(r, &["branch", "--show-current"]).unwrap(),
            base_branch
        );
    }

    #[test]
    fn f03_04_interrupted_or_rehanded_board_worker_frees_slot_and_syncs_state() {
        let home = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let db = database(home.path()).unwrap();
        let repo_str = repo.path().to_string_lossy().into_owned();
        db.execute_batch(&format!(
            "INSERT INTO spaces(id,kind,name,org,path,memory) VALUES
             ('p1','project','Main Repo','one','{}',''),
             ('lead-b','bot','Lead Bot','one','bot:lead-sync','');
             INSERT INTO bot_config(bot_id,definition,revision) VALUES
             ('lead-b','{{\"name\":\"Lead Bot\",\"duty\":\"Orchestrate\",\"skills\":[],\"projects\":[\"p1\"],\"runner\":null}}',1);
             INSERT INTO threads(id,space_id,title) VALUES('lead-chat','lead-b','Lead Home');",
            repo_str.replace('\'', "''"),
        ))
        .unwrap();

        let created = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({
                "action":"create",
                "boardId":"team-sync",
                "projectId":"p1",
                "title":"Sync Team",
                "maxConcurrent":1,
                "tasks":[{"id":"t-api","title":"Build API"}]
            }),
            &|_| {},
        );
        assert_eq!(created["created"], true, "{created}");

        let w1 = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({
                "action":"spawn_worker",
                "boardId":"team-sync",
                "handle":"api-dev",
                "taskId":"t-api",
                "prompt":"Build API",
                "tier":"design",
                "requestId":"req-w1"
            }),
            &|_| {},
        );
        assert_eq!(w1["spawned"], true, "{w1}");
        let w1_thread = w1["sessionId"].as_str().unwrap().to_owned();

        crate::workspace::model::delegation::interrupt(&db, &w1_thread, "req-w1", "broken")
            .unwrap();

        let after_interrupt = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({"action":"status","boardId":"team-sync"}),
            &|_| {},
        );
        let api_dev = after_interrupt["members"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["handle"] == "api-dev")
            .unwrap();
        assert_eq!(api_dev["state"], "interrupted", "{after_interrupt}");
        let task = after_interrupt["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "t-api")
            .unwrap();
        assert_eq!(task["status"], "open", "{after_interrupt}");
        assert!(task["claimedBy"].is_null(), "{after_interrupt}");

        let mention_interrupted = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({
                "action":"post",
                "boardId":"team-sync",
                "body":"@api-dev ping",
                "mentions":["api-dev"]
            }),
            &|_| {},
        );
        assert_eq!(mention_interrupted["posted"], true, "{mention_interrupted}");
        assert!(
            mention_interrupted["woken"].as_array().unwrap().is_empty(),
            "{mention_interrupted}"
        );

        let w2 = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({
                "action":"spawn_worker",
                "boardId":"team-sync",
                "handle":"api-dev-2",
                "taskId":"t-api",
                "prompt":"Retry API",
                "tier":"design",
                "requestId":"req-w2"
            }),
            &|_| {},
        );
        assert_eq!(w2["spawned"], true, "{w2}");

        crate::workspace::transitions::immediate(&db, |tx| {
            use crate::workspace::model::delegation::{set_state, TaskChange};
            set_state(tx, TaskChange::Reopen { child: &w1_thread }).map(|_| ())
        })
        .unwrap();
        let interrupted_flag: i64 = db
            .query_row(
                "SELECT interrupted FROM tasks WHERE child_thread_id=?1",
                [&w1_thread],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(interrupted_flag, 0);

        let after_rehand = call_noting(
            &db,
            "lead-chat",
            "swarm_board",
            &json!({"action":"status","boardId":"team-sync"}),
            &|_| {},
        );
        let api_dev_rehanded = after_rehand["members"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["handle"] == "api-dev")
            .unwrap();
        assert_eq!(api_dev_rehanded["state"], "running", "{after_rehand}");
    }
}
