use crate::{
    jobs::{self, codemode_batch as batch, swarm_board as swarm},
    profile::ProfileRoot,
    runners::custom,
    workspace::{model::database, tools},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::State;

type Result<T> = std::result::Result<T, String>;

use crate::err;

fn providers(root: &ProfileRoot) -> Result<Connection> {
    database(&root.0)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderRegistration {
    id: String,
    label: String,
    kind: custom::ProviderKind,
    base_url: String,
    default_model: String,
    capabilities: custom::ProviderCapabilities,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileRegistration {
    id: String,
    provider_id: String,
    label: String,
    vault_key_alias: String,
    org_id: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct CapabilityRequest {
    tools: bool,
    vision: bool,
    code_mode: bool,
}

#[derive(Serialize)]
#[serde(transparent)]
pub struct Provider(custom::CustomProvider);

#[derive(Serialize)]
#[serde(transparent)]
pub struct ProviderProfile(custom::CustomProviderProfile);

#[derive(Serialize)]
#[serde(transparent)]
pub struct ProfileSwitch(custom::SwitchOutcome);

#[tauri::command(async)]
pub fn custom_providers_list(root: State<'_, ProfileRoot>) -> Result<Vec<Provider>> {
    Ok(custom::list_providers(&providers(&root)?)?
        .into_iter()
        .map(Provider)
        .collect())
}

#[tauri::command(async)]
pub fn custom_provider_register(
    root: State<'_, ProfileRoot>,
    provider: ProviderRegistration,
) -> Result<Provider> {
    custom::register_provider(
        &mut providers(&root)?,
        custom::NewCustomProvider {
            id: provider.id,
            label: provider.label,
            kind: provider.kind,
            base_url: provider.base_url,
            default_model: provider.default_model,
            capabilities: provider.capabilities,
        },
        jobs::clock(),
    )
    .map(Provider)
}

#[tauri::command(async)]
pub fn custom_provider_delete(root: State<'_, ProfileRoot>, provider_id: String) -> Result<()> {
    custom::delete_provider(&mut providers(&root)?, &provider_id)
}

#[tauri::command(async)]
pub fn custom_provider_profiles_list(
    root: State<'_, ProfileRoot>,
    provider_id: String,
    org_id: Option<String>,
) -> Result<Vec<ProviderProfile>> {
    Ok(custom::list_profiles(&providers(&root)?, &provider_id)?
        .into_iter()
        .filter(|p| p.org_id.is_none() || p.org_id == org_id)
        .map(ProviderProfile)
        .collect())
}

#[tauri::command(async)]
pub fn custom_provider_profile_add(
    root: State<'_, ProfileRoot>,
    profile: ProfileRegistration,
) -> Result<ProviderProfile> {
    custom::add_profile(
        &mut providers(&root)?,
        custom::NewCustomProviderProfile {
            id: profile.id,
            provider_id: profile.provider_id,
            label: profile.label,
            vault_key_alias: profile.vault_key_alias,
            org_id: profile.org_id,
        },
        jobs::clock(),
    )
    .map(ProviderProfile)
}

#[tauri::command(async)]
pub fn custom_provider_profile_switch(
    root: State<'_, ProfileRoot>,
    provider_id: String,
    profile_id: String,
    org_id: Option<String>,
) -> Result<ProfileSwitch> {
    let mut db = providers(&root)?;
    let profile =
        custom::resolve_profile_for_run(&db, &provider_id, Some(&profile_id), org_id.as_deref())?;
    let running: i64 = db
        .query_row(
            "SELECT count(DISTINCT thread_id) FROM run_jobs
         WHERE state='running' AND json_extract(record,'$.payload.providerId')=?
           AND json_extract(record,'$.payload.profileId') IS NOT NULL",
            [&profile.provider_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    custom::switch_active_profile(
        &mut db,
        &profile.provider_id,
        &profile.id,
        usize::try_from(running).map_err(err)?,
        jobs::clock(),
    )
    .map(ProfileSwitch)
}

#[tauri::command(async)]
pub fn custom_provider_profile_delete(
    root: State<'_, ProfileRoot>,
    provider_id: String,
    profile_id: String,
    org_id: Option<String>,
) -> Result<()> {
    let mut db = providers(&root)?;
    let profile =
        custom::resolve_profile_for_run(&db, &provider_id, Some(&profile_id), org_id.as_deref())?;
    custom::delete_profile(&mut db, &profile.provider_id, &profile.id, jobs::clock())
}

#[tauri::command(async)]
pub fn custom_provider_check_capabilities(
    root: State<'_, ProfileRoot>,
    provider_id: String,
    request: CapabilityRequest,
) -> Result<Vec<String>> {
    let provider = custom::list_providers(&providers(&root)?)?
        .into_iter()
        .find(|p| p.id == provider_id)
        .ok_or("Choose a registered provider.")?;
    Ok(custom::check_capabilities(
        provider.capabilities,
        custom::CapabilityRequest {
            tools: request.tools,
            vision: request.vision,
            code_mode: request.code_mode,
        },
    ))
}

fn workspace_tool(
    root: &ProfileRoot,
    thread: &str,
    tool: &str,
    args: Value,
    read_only: bool,
) -> Result<Value> {
    let db = database(&root.0)?;
    let options = serde_json::from_value(json!({"runner":"codex","model":""})).map_err(err)?;
    let result = tools::call(
        &tools::Context {
            db: &db,
            thread,
            root: &root.0,
            options: &options,
            notify: &|_| {},
            read_only,
        },
        tool,
        &args,
    );
    match result["error"].as_str() {
        Some(message) => Err(message.to_owned()),
        None => Ok(result),
    }
}

#[derive(Deserialize, Serialize)]
pub struct BuildLockStatus {
    owner_thread: String,
    command: String,
    acquired_at: Option<i64>,
    queued_waiters: usize,
}

#[tauri::command(async)]
pub fn workspace_build_lock_status(
    root: State<'_, ProfileRoot>,
    thread: String,
) -> Result<Option<BuildLockStatus>> {
    let mut status = workspace_tool(&root, &thread, "terminal", json!({"action":"lock"}), true)?;
    serde_json::from_value(status["lock"].take()).map_err(err)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Suggestion {
    Skill,
    Notice,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Candidate {
    id: String,
    #[serde(alias = "orgScope")]
    org_scope: String,
    target: Suggestion,
    samples: u64,
    successes: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum PatchTarget {
    Skill,
    Soul,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Observation {
    message_id: i64,
    #[serde(default)]
    correction: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<PatchTarget>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Verification {
    id: i64,
    before_samples: u64,
    after_samples: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    before_successes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    after_successes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    before_corrections: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    after_corrections: Option<u64>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ScoredCandidate {
    id: String,
    org_scope: String,
    target: Suggestion,
    samples: u64,
    successes: u64,
    score: f64,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RankedCandidates {
    candidates: Vec<ScoredCandidate>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ImprovementProposal {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    space_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    applied_runner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    applied_skill: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    applied_at: Option<i64>,

    id: i64,
    target: String,
    patch: String,
    reason: String,
    org_scope: String,
    space: String,
    message_ids: Vec<i64>,
    verification: Option<VerificationMetrics>,
    state: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ImprovementProposals {
    proposals: Vec<ImprovementProposal>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ImprovementObservation {
    samples: i64,
    proposal: Option<ImprovementProposal>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct VerificationMetrics {
    before_samples: u64,
    after_samples: u64,
    before_successes: u64,
    after_successes: u64,
    before_rate: f64,
    after_rate: f64,
    before_correction_rate: f64,
    after_correction_rate: f64,
    rollback_recommended: bool,
}

#[tauri::command(async)]
pub fn skill_improvement_score_candidates(
    root: State<'_, ProfileRoot>,
    thread: String,
    candidates: Vec<Candidate>,
) -> Result<RankedCandidates> {
    let reply = workspace_tool(
        &root,
        &thread,
        "skills",
        json!({"action":"rank","candidates":candidates}),
        true,
    )?;
    serde_json::from_value(reply).map_err(err)
}

#[tauri::command(async)]
pub fn skill_improvement_observe(
    root: State<'_, ProfileRoot>,
    thread: String,
    observation: Observation,
) -> Result<ImprovementObservation> {
    let mut args = serde_json::to_value(observation).map_err(err)?;
    args["action"] = json!("observe");
    serde_json::from_value(workspace_tool(&root, &thread, "skills", args, false)?).map_err(err)
}

#[tauri::command(async)]
pub fn skill_improvement_proposals(
    root: State<'_, ProfileRoot>,
    thread: String,
) -> Result<ImprovementProposals> {
    let reply = workspace_tool(
        &root,
        &thread,
        "skills",
        json!({"action":"proposals"}),
        true,
    )?;
    serde_json::from_value(reply).map_err(err)
}

fn visible_applications(
    root: &ProfileRoot,
    db: &Connection,
    organization: &str,
) -> Result<Vec<Value>> {
    let prefs = root
        .read("preferences")
        .map_err(err)?
        .unwrap_or(Value::Null);
    let hidden = crate::today::dialogue::privacy_preferences(&prefs, organization)?;
    let mut hidden_orgs = vec![];
    if prefs["privacy"]["enabled"] == true {
        hidden_orgs = prefs["privacy"]["organizations"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|org| org.as_str().map(str::to_owned))
            .collect();
    }
    crate::skill_improvement::list_for_org(db, organization, &hidden_orgs, &hidden)
}

#[tauri::command(async)]
pub fn skill_improvement_list_org(
    root: State<'_, ProfileRoot>,
    organization: String,
) -> Result<ImprovementProposals> {
    let db = database(&root.0)?;
    let proposals = visible_applications(&root, &db, &organization)?;
    serde_json::from_value(json!({"proposals":proposals})).map_err(err)
}

fn disable_applied_skill(root: &ProfileRoot, runner: &str, name: &str) -> Result<()> {
    use crate::external_logs::skills;
    let rows = skills::list_for(root, None, runner.to_owned())?;
    let Some(row) = rows
        .iter()
        .find(|s| s["scope"] == "User" && s["name"] == name && s["enabled"] == true)
    else {
        return Ok(());
    };
    let change = |op: &str, revision: &Value| -> Result<Value> {
        let action = serde_json::from_value(
            json!({"op":op,"scope":"User","folder":row["folder"],"revision":revision}),
        )
        .map_err(err)?;
        skills::handle(root, None, runner.to_owned(), action)
    };
    let current = change("read", &json!(""))?;
    change("disable", &current["revision"])?;
    Ok(())
}

#[tauri::command(async)]
pub fn skill_improvement_decide(
    root: State<'_, ProfileRoot>,
    organization: String,
    id: i64,
    decision: String,
) -> Result<ImprovementProposal> {
    use crate::skill_improvement::{decide_state, decided_proposal, ProposalState};
    let language = crate::language::Language::read(&root.0);
    let state = match decision.as_str() {
        "rollback" => ProposalState::RolledBack,
        "dismiss" => ProposalState::Dismissed,
        _ => {
            return Err(language
                .text(
                    "Choose rollback or dismiss.",
                    "되돌리기 또는 닫기를 선택해 주세요.",
                )
                .into())
        }
    };
    crate::today::dialogue::privacy(&root.0, &organization)?;
    let mut db = database(&root.0)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let missing = language.text(
        "Choose a visible applied skill.",
        "표시된 적용 스킬을 선택해 주세요.",
    );
    let (org, runner, skill, space) =
        decide_state(&tx, &organization, id, state)?.ok_or(missing)?;
    let hidden = crate::today::dialogue::privacy(&root.0, &org)?;
    if hidden.contains(&space) {
        return Err(missing.into());
    }
    let result = decided_proposal(&tx, &org, &space, id)?.ok_or(missing)?;
    let reply = serde_json::from_value(result).map_err(err)?;
    if let (ProposalState::RolledBack, Some(skill)) = (state, skill) {
        if let Some(runner) = runner {
            disable_applied_skill(&root, &runner, &skill)?;
        } else {
            for runner in ["claude", "codex", "gemini"] {
                disable_applied_skill(&root, runner, &skill)?;
            }
        }
    }
    tx.commit().map_err(err)?;
    Ok(reply)
}

#[tauri::command(async)]
pub fn skill_improvement_verify(
    root: State<'_, ProfileRoot>,
    thread: String,
    record: Verification,
) -> Result<VerificationMetrics> {
    let mut args = serde_json::to_value(record).map_err(err)?;
    args["action"] = json!("verify");
    serde_json::from_value(workspace_tool(&root, &thread, "skills", args, false)?).map_err(err)
}
fn board_context_for(
    root: &ProfileRoot,
    thread: &str,
    board_id: Option<&str>,
    project_id: Option<&str>,
) -> Result<(Connection, swarm::ActorContext)> {
    let db = database(&root.0)?;
    let (space_id, kind, org_id, space_path): (String, String, String, String) = db
        .query_row(
            "SELECT s.id, s.kind, s.org, s.path FROM threads t JOIN spaces s ON s.id=t.space_id
             WHERE t.id=? AND t.archived=0 AND s.connected=1
               AND (
                 (s.kind='project' AND NOT EXISTS(SELECT 1 FROM peer_reviews WHERE thread_id=t.id))
                 OR s.kind='bot'
               )",
            [thread],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|_| "Choose an active project or bot conversation.")?;
    crate::today::dialogue::privacy(&root.0, &org_id)?;
    let path = if kind == "project" {
        space_path
    } else {
        let chosen_project = project_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if let Some(pid) = chosen_project {
            if !crate::today::bots::covers(&db, &space_id, &org_id, &pid)? {
                return Err("This project is outside the bot's approved scope.".into());
            }
            db.query_row(
                "SELECT path FROM spaces WHERE id=?1 AND org=?2 AND kind='project' AND connected=1",
                rusqlite::params![pid, org_id],
                |r| r.get::<_, String>(0),
            )
            .map_err(|_| "Project is not available in this organization.".to_owned())?
        } else if let Some(bid) = board_id.map(str::trim).filter(|s| !s.is_empty()) {
            let (board_project, board_repo): (String, String) = db
                .query_row(
                    "SELECT project_id, repo_root FROM swarm_boards WHERE id=?1 AND org=?2",
                    rusqlite::params![bid, org_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| "Swarm board not found for this bot organization.".to_owned())?;
            if !board_project.is_empty()
                && !crate::today::bots::covers(&db, &space_id, &org_id, &board_project)?
            {
                return Err("Swarm board project is outside the bot's approved scope.".into());
            }
            board_repo
        } else {
            return Err(
                "Specify projectId when opening a swarm board from a bot conversation.".into(),
            );
        }
    };
    let repo_root = PathBuf::from(path)
        .canonicalize()
        .map_err(err)?
        .into_os_string()
        .into_string()
        .map_err(|_| "Invalid project path.")?;
    Ok((
        db,
        swarm::ActorContext {
            agent_id: thread.into(),
            org_id,
            repo_root,
        },
    ))
}

fn board_context(root: &ProfileRoot, thread: &str) -> Result<(Connection, swarm::ActorContext)> {
    board_context_for(root, thread, None, None)
}

#[derive(Serialize)]
#[serde(transparent)]
pub struct Board(swarm::SwarmBoard);

#[derive(Serialize)]
#[serde(transparent)]
pub struct Task(swarm::SwarmTask);

#[derive(Serialize)]
#[serde(transparent)]
pub struct Message(swarm::SwarmMessage);

#[tauri::command(async)]
pub fn swarm_board_create(
    root: State<'_, ProfileRoot>,
    thread: String,
    board_id: String,
    title: String,
    project_id: Option<String>,
) -> Result<Board> {
    let (mut db, actor) =
        board_context_for(&root, &thread, Some(&board_id), project_id.as_deref())?;
    let board = swarm::create_board(&mut db, &board_id, &actor, &title, jobs::clock())?;
    if let Some(pid) = project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let _ = swarm::configure_team_board(
            &db,
            &actor,
            &board.id,
            pid,
            &thread,
            None,
            Some(&format!("team/{}", board.id)),
            None,
            3,
            2,
            jobs::clock(),
        );
    }
    Ok(Board(board))
}

#[tauri::command(async)]
pub fn swarm_board_create_task(
    root: State<'_, ProfileRoot>,
    thread: String,
    board_id: String,
    task_id: String,
    title: String,
) -> Result<Task> {
    let (mut db, actor) = board_context(&root, &thread)?;
    swarm::create_task(&mut db, &actor, &board_id, &task_id, &title, jobs::clock()).map(Task)
}

#[tauri::command(async)]
pub fn swarm_board_claim_task(
    root: State<'_, ProfileRoot>,
    thread: String,
    board_id: String,
    task_id: String,
    lease_seconds: i64,
) -> Result<Task> {
    let (mut db, actor) = board_context(&root, &thread)?;
    swarm::claim_task(
        &mut db,
        &actor,
        &board_id,
        &task_id,
        lease_seconds,
        jobs::clock(),
    )
    .map(Task)
}

#[tauri::command(async)]
pub fn swarm_board_complete_task(
    root: State<'_, ProfileRoot>,
    thread: String,
    board_id: String,
    task_id: String,
    summary: String,
    artifacts: Option<Vec<String>>,
) -> Result<Task> {
    let (mut db, actor) = board_context(&root, &thread)?;
    swarm::complete_task(
        &mut db,
        &actor,
        &board_id,
        &task_id,
        &summary,
        artifacts.unwrap_or_default(),
        jobs::clock(),
    )
    .map(Task)
}

#[tauri::command(async)]
pub fn swarm_board_post_message(
    root: State<'_, ProfileRoot>,
    thread: String,
    board_id: String,
    message_id: String,
    body: String,
    mentions: Option<Vec<String>>,
    artifact_paths: Option<Vec<String>>,
) -> Result<Message> {
    let (mut db, actor) = board_context(&root, &thread)?;
    swarm::post_message(
        &mut db,
        &actor,
        &board_id,
        &message_id,
        &body,
        mentions.unwrap_or_default(),
        artifact_paths.unwrap_or_default(),
        jobs::clock(),
    )
    .map(Message)
}

#[tauri::command(async)]
pub fn swarm_board_unread_mentions(
    root: State<'_, ProfileRoot>,
    thread: String,
    board_id: String,
) -> Result<Vec<Message>> {
    let (db, actor) = board_context_for(&root, &thread, Some(&board_id), None)?;
    Ok(
        swarm::unread_mentions_for(&db, &actor, &board_id, &actor.agent_id)?
            .into_iter()
            .map(Message)
            .collect(),
    )
}

#[tauri::command(async)]
pub fn swarm_board_ack_mentions(
    root: State<'_, ProfileRoot>,
    thread: String,
    board_id: String,
    mention_handle: String,
    message_ids: Vec<String>,
) -> Result<usize> {
    let (mut db, actor) = board_context_for(&root, &thread, Some(&board_id), None)?;
    swarm::acknowledge_mentions(
        &mut db,
        &actor,
        &board_id,
        &mention_handle,
        &message_ids,
        jobs::clock(),
    )
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(transparent)]
pub struct BoardStatus(swarm::SwarmBoardStatus);

#[tauri::command(async)]
pub fn swarm_board_status(
    root: State<'_, ProfileRoot>,
    thread: String,
    board_id: String,
    project_id: Option<String>,
) -> Result<BoardStatus> {
    let (db, actor) = board_context_for(&root, &thread, Some(&board_id), project_id.as_deref())?;
    swarm::board_status(&db, &actor, &board_id, jobs::clock()).map(BoardStatus)
}

#[derive(Deserialize)]
#[serde(transparent)]
pub struct BatchStep(batch::BatchStep);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClassifiedStep {
    id: String,
    tool: String,
    safety_class: batch::ToolSafetyClass,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preflight {
    allowed: bool,
    blocked_step_id: Option<String>,
    steps: Vec<ClassifiedStep>,
}

#[tauri::command(async)]
pub fn codemode_batch_preflight(
    _root: State<'_, ProfileRoot>,
    steps: Vec<BatchStep>,
) -> Result<Preflight> {
    let metadata: Vec<_> = steps
        .into_iter()
        .map(|BatchStep(step)| batch::BatchStep {
            args: Value::Null,
            ..step
        })
        .collect();
    let decision = batch::run_read_only_batch(
        &metadata,
        batch::BatchLimits::default(),
        batch::classify_tool_safety,
        |_, _| Ok(Value::Null),
    )?;
    let blocked_step_id = match decision {
        batch::BatchDecision::NeedsApproval {
            blocked_step_id, ..
        } => Some(blocked_step_id),
        batch::BatchDecision::Executed(_) => None,
    };
    let classified = metadata
        .into_iter()
        .map(|step| ClassifiedStep {
            safety_class: batch::classify_tool_safety(&step.tool),
            id: step.id,
            tool: step.tool,
        })
        .collect();
    Ok(Preflight {
        allowed: blocked_step_id.is_none(),
        blocked_step_id,
        steps: classified,
    })
}

#[cfg(test)]
mod tests {
    use crate::{
        jobs,
        profile::ProfileRoot,
        runners::custom,
        workspace::{model::database, tools},
    };
    use rusqlite::{params, Connection};
    use serde_json::{json, Value};
    use tauri::{
        ipc::{CallbackFn, InvokeBody, InvokeResponseBody},
        test::{
            get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY,
        },
        webview::InvokeRequest,
        WebviewWindow, WebviewWindowBuilder,
    };

    struct Fixture {
        root: tempfile::TempDir,
        _app: tauri::App<MockRuntime>,
        window: WebviewWindow<MockRuntime>,
    }

    impl Fixture {
        fn new() -> Self {
            let root = tempfile::tempdir().unwrap();
            let db = database(root.path()).unwrap();
            for (project, org) in [("repo", "alpha"), ("other", "alpha"), ("foreign", "beta")] {
                let dir = root.path().join(project);
                std::fs::create_dir(&dir).unwrap();
                db.execute(
                    "INSERT INTO spaces(id,name,kind,org,path) VALUES(?1,?1,'project',?2,?3)",
                    params![project, org, dir.to_str().unwrap()],
                )
                .unwrap();
            }
            db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES ('owner','repo','Owner'),('peer','repo','Peer'),('sibling','other','Other'),('outside','foreign','Outside')").unwrap();
            let app = mock_builder()
                .manage(ProfileRoot(root.path().to_owned()))
                .invoke_handler(tauri::generate_handler![
                    crate::p2_commands::custom_providers_list,
                    crate::p2_commands::custom_provider_register,
                    crate::p2_commands::custom_provider_delete,
                    crate::p2_commands::custom_provider_profiles_list,
                    crate::p2_commands::custom_provider_profile_add,
                    crate::p2_commands::custom_provider_profile_switch,
                    crate::p2_commands::custom_provider_profile_delete,
                    crate::p2_commands::custom_provider_check_capabilities,
                    crate::p2_commands::workspace_build_lock_status,
                    crate::p2_commands::skill_improvement_score_candidates,
                    crate::p2_commands::skill_improvement_observe,
                    crate::p2_commands::skill_improvement_proposals,
                    crate::p2_commands::skill_improvement_list_org,
                    crate::p2_commands::skill_improvement_decide,
                    crate::p2_commands::skill_improvement_verify,
                    crate::p2_commands::swarm_board_create,
                    crate::p2_commands::swarm_board_claim_task,
                    crate::p2_commands::swarm_board_complete_task,
                    crate::p2_commands::swarm_board_post_message,
                    crate::p2_commands::swarm_board_unread_mentions,
                    crate::p2_commands::codemode_batch_preflight,
                ])
                .build(mock_context(noop_assets()))
                .unwrap();
            let window = WebviewWindowBuilder::new(&app, "main", Default::default())
                .build()
                .unwrap();
            Self {
                root,
                _app: app,
                window,
            }
        }
        fn db(&self) -> Connection {
            database(self.root.path()).unwrap()
        }
        fn invoke(&self, cmd: &str, body: Value) -> Result<Value, Value> {
            let registration = format!("t2e::p2_commands::{cmd},");
            assert!(
                include_str!("main.rs").contains(&registration),
                "{cmd} missing from the desktop handler"
            );
            let reply = get_ipc_response(
                &self.window,
                InvokeRequest {
                    cmd: cmd.into(),
                    callback: CallbackFn(0),
                    error: CallbackFn(1),
                    url: "tauri://localhost".parse().unwrap(),
                    body: InvokeBody::Json(body),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.into(),
                },
            )?;
            let InvokeResponseBody::Json(value) = reply else {
                panic!("Expected JSON from {cmd}")
            };
            Ok(serde_json::from_str(&value).unwrap())
        }
        fn ok(&self, cmd: &str, args: Value) -> Value {
            self.invoke(cmd, args)
                .unwrap_or_else(|e| panic!("{cmd}: {e}"))
        }
        fn tool(&self, thread: &str, action: &str, args: Value) -> Value {
            tools::call(
                &tools::Context {
                    db: &self.db(),
                    root: self.root.path(),
                    thread,
                    options: &serde_json::from_value(json!({"runner":"codex","model":""})).unwrap(),
                    notify: &|_| panic!(),
                    read_only: false,
                },
                action,
                &args,
            )
        }
    }

    #[test]
    fn provider_registration_switching_and_pins_respect_organization_boundaries() {
        let f = Fixture::new();
        assert_eq!(f.ok("custom_providers_list", json!({})), json!([]));
        let register = |url: &str| {
            f.invoke(
                "custom_provider_register",
                json!({
                    "provider":{
                        "id":"adapter", "label":"Adapter", "kind":"open_ai_compatible",
                        "baseUrl":url, "defaultModel":"demo",
                        "capabilities":{
                            "supportsTools":true, "supportsVision":false,
                            "supportsCodeMode":false, "isLocal":false
                        }
                    }
                }),
            )
        };
        assert!(register("https://169.254.169.254").is_err());
        assert!(register("http://provider.invalid").is_err());
        assert_eq!(
            register("https://provider.invalid/v1").unwrap()["id"],
            "adapter"
        );
        assert_eq!(
            f.ok("custom_providers_list", json!({}))
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let warnings = f.ok(
            "custom_provider_check_capabilities",
            json!({"providerId":"adapter","request":{"tools":true,"vision":true,"codeMode":true}}),
        );
        assert_eq!(warnings.as_array().unwrap().len(), 2);
        let add = |id: &str, alias: &str, org: &str| {
            f.invoke(
                "custom_provider_profile_add",
                json!({"profile":{
                    "id":id, "label":id, "orgId":org, "providerId":"adapter", "vaultKeyAlias":alias
                }}),
            )
        };
        assert!(add("main", "sk-synthetic", "alpha").is_err());
        assert!(add("main", "", "alpha").is_err());
        assert_eq!(add("main", "team.main", "alpha").unwrap()["isActive"], true);
        add("alternate", "team.secondary", "alpha").unwrap();
        add("other", "another.alias", "beta").unwrap();
        let scope = json!({"providerId":"adapter","orgId":"alpha"});
        let profiles = f.ok("custom_provider_profiles_list", scope.clone());
        assert_eq!(profiles.as_array().unwrap().len(), 2);
        assert!(!profiles.to_string().contains("another.alias"));
        let target = |id: &str| json!({"providerId":"adapter","profileId":id,"orgId":"alpha"});
        for cmd in [
            "custom_provider_profile_switch",
            "custom_provider_profile_delete",
        ] {
            assert!(f.invoke(cmd, target("other")).is_err());
        }
        let db = f.db();
        let pinned = custom::resolve_profile_for_run(&db, "adapter", None, Some("alpha")).unwrap();
        assert_eq!(pinned.id, "main");
        seed_job(&db, "inflight", agent_kit_task_queue::State::Running);
        let switched = f.ok("custom_provider_profile_switch", target("alternate"));
        assert_eq!(switched["activeProfileId"], "alternate");
        assert_eq!(switched["runningSessionsUnaffected"], 1);
        assert_eq!(db.query_row("SELECT json_extract(record,'$.payload.profileId') FROM run_jobs WHERE id='inflight'",[],|r|r.get::<_,String>(0)).unwrap(),"main");
        assert_eq!(
            custom::resolve_profile_for_run(&db, "adapter", None, Some("alpha"))
                .unwrap()
                .id,
            "alternate"
        );
        assert_eq!(
            custom::resolve_profile_for_run(&db, "adapter", Some(&pinned.id), Some("alpha"))
                .unwrap()
                .vault_key_alias,
            "team.main"
        );
        assert!(
            custom::resolve_profile_for_run(&db, "adapter", Some(&pinned.id), Some("beta"))
                .is_err()
        );
        f.ok("custom_provider_profile_delete", target("alternate"));
        assert_eq!(
            f.ok("custom_provider_profiles_list", scope)[0]["isActive"],
            true
        );
        f.ok("custom_provider_delete", json!({"providerId":"adapter"}));
        assert_eq!(f.ok("custom_providers_list", json!({})), json!([]));
    }

    fn seed_job(db: &Connection, id: &str, state: agent_kit_task_queue::State) {
        jobs::prepare_overview(db).unwrap();
        let job = agent_kit_task_queue::Job {
            id: id.into(),
            scope: "owner".into(),
            kind: "delegated".into(),
            payload: json!({"text":"Check release","providerId":"adapter","profileId":"main"}),
            fingerprint: id.into(),
            state,
            dependencies: vec![],
            revision: 1,
            next_at: 1,
            lease_until: 2,
            result: None,
            notification_id: format!("notice-{id}"),
            notified: false,
        };
        db.execute(
            "INSERT INTO run_jobs(id,thread_id,record) VALUES(?,'owner',?)",
            params![id, serde_json::to_string(&job).unwrap()],
        )
        .unwrap();
    }

    #[test]
    fn array_wait_policies_distinguish_failures_from_successes_and_bound_until() {
        use agent_kit_task_queue::State;
        let f = Fixture::new();
        let db = f.db();
        seed_job(&db, "failed", State::Failed);
        seed_job(&db, "success", State::Succeeded);
        let until = jobs::clock() + 90 * 86400;
        let wait = |policy: &str, first: &str, deadline: i64| {
            f.tool("owner","wait_for",json!({
                "targets":[{"kind":"background","target":first},{"kind":"session","target":"peer"}],
                "policy":policy,"until":deadline,"reason":"Await both checks"
            }))
        };
        for (policy, first, ready) in [
            ("allSettled", "success", false),
            ("failFast", "success", false),
            ("failFast", "failed", true),
            ("any", "failed", true),
            ("any", "success", true),
        ] {
            let receipt = wait(policy, first, until);
            assert_eq!(receipt["waiting"], true, "{receipt}");
            let (stored,deadline,result,count):(String,i64,Option<String>,i64)=db.query_row(
                "SELECT json_extract(subject,'$.policy'),deadline,result,(SELECT count(*) FROM wait_group_items WHERE job_id=j.id)
                 FROM run_jobs j WHERE thread_id='owner' AND subject IS NOT NULL ORDER BY rowid DESC LIMIT 1",[],
                |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
            assert_eq!(stored, policy);
            assert_eq!(deadline, until);
            assert_eq!(count, 2);
            assert_eq!(result.is_some(), ready, "{policy} {first}");
        }
        let settled=f.tool("owner","wait_for",json!({
            "targets":[{"kind":"background","target":"failed"},{"kind":"background","target":"success"}],
            "policy":"allSettled","until":until,"reason":"Inspect all results"
        }));
        assert_eq!(settled["waiting"], true, "{settled}");
        let summary:String=db.query_row("SELECT result FROM run_jobs WHERE thread_id='owner' AND subject IS NOT NULL ORDER BY rowid DESC LIMIT 1",[],|r|r.get(0)).unwrap();
        assert!(
            summary.contains("#0(failed)") && summary.contains("#1(done)"),
            "{summary}"
        );
        assert!(wait("any", "success", until + 86400)["error"]
            .as_str()
            .unwrap()
            .contains("90 days"));
        let outside = f.tool(
            "owner",
            "wait_for",
            json!({"targets":[{"kind":"session","target":"outside"}],"reason":"Check scope"}),
        );
        assert!(outside["error"].is_string());
    }

    #[test]
    fn applied_skills_are_private_and_decisions_are_final() {
        let f = Fixture::new();
        let db = f.db();
        db.execute_batch("INSERT INTO improvement_proposals(id,org,space_id,pattern,target,patch,reason,state) VALUES(1,'alpha','repo','fix','skill','a','x','applied'),(2,'beta','foreign','fix','skill','b','x','applied'),(3,'alpha','other','fix','skill','c','x','applied');
      INSERT INTO improvement_verifications(proposal_id,metrics) VALUES(1,'null');").unwrap();
        let profile = ProfileRoot(f.root.path().into());
        let create=serde_json::from_value(json!({"op":"create","scope":"User","folder":"repeat-1","content":"---\nname: repeat-1\n---\nBody"})).unwrap();
        crate::external_logs::skills::handle(&profile, None, "claude".into(), create).unwrap();
        db.execute("UPDATE improvement_proposals SET applied_runner='claude',applied_skill='repeat-1' WHERE id=1",[]).unwrap();
        let list = |org: &str| {
            f.ok("skill_improvement_list_org", json!({"organization":org}))["proposals"]
                .as_array()
                .unwrap()
                .len()
        };
        assert_eq!(list("alpha"), 2);
        assert_eq!(list("all"), 3);
        ProfileRoot(f.root.path().into())
            .write(
                "preferences",
                &json!({"privacy":{"enabled":true,"organizations":["beta"],"bots":["other"]}}),
            )
            .unwrap();
        assert_eq!(list("all"), 1);
        let decide = |id, decision: &str| {
            f.invoke(
                "skill_improvement_decide",
                json!({"organization":"all","id":id,"decision":decision}),
            )
        };
        assert!(decide(2, "rollback").is_err());
        assert!(decide(3, "dismiss").is_err());
        assert!(decide(1, "accept").is_err());
        assert_eq!(decide(1, "rollback").unwrap()["state"], "rolled_back");
        assert_eq!(
            db.query_row("SELECT count(*) FROM improvement_verifications", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        assert!(decide(1, "dismiss").is_err());
        assert!(f
            .root
            .path()
            .join("runner-home/.claude/skills/repeat-1/SKILL.disabled.md")
            .exists());
        ProfileRoot(f.root.path().into())
            .write("preferences", &json!({}))
            .unwrap();
        assert_eq!(decide(3, "dismiss").unwrap()["state"], "dismissed");
    }

    #[test]
    fn routine_rejection_preserves_pending_approval_and_proposal_metrics_are_isolated() {
        use crate::routines::model::{agent_settled, claim_due, install, save};
        let f = Fixture::new();
        let mut db = f.db();
        install(&db).unwrap();
        db.execute_batch("INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options)
          VALUES('approval','owner','start','start','question','Continue?','[]','{}');
          INSERT INTO messages(id,thread_id,role,body) VALUES(42,'owner','user','Use a short summary')").unwrap();
        assert!(!agent_settled(&db, "owner").unwrap());
        let def=serde_json::from_value(json!({"name":"Check","thread":"owner","project":"repo","prompt":"Review",
            "options":{"runner":"codex","model":""},"trigger":{"kind":"clock","at":1,"repeat":"once"},"whenBusy":"reject"})).unwrap();
        let id = save(&mut db, "alpha", None, def, true).unwrap();
        let (dispatch, notices) = claim_due(&mut db, 1).unwrap();
        assert!(dispatch.is_none());
        assert_eq!(notices[0].routine, id);
        assert_eq!(
            (notices[0].status, notices[0].reason),
            ("rejected", "target_busy")
        );
        db.execute("UPDATE thread_decisions SET state='answered'", [])
            .unwrap();
        assert!(agent_settled(&db, "owner").unwrap());
        assert!(claim_due(&mut db, 2).unwrap().0.is_none());
        let observe = json!({"thread":"owner","observation":{"messageId":42,"correction":true,"target":"skill"}});
        let p = f.ok("skill_improvement_observe", observe)["proposal"].clone();
        assert_eq!(p["org_scope"], "alpha");
        let verify = |thread: &str| json!({"thread":thread,"record":{"id":p["id"],"beforeSamples":10,"beforeSuccesses":9,"afterSamples":10,"afterSuccesses":4}});
        assert!(f
            .invoke("skill_improvement_verify", verify("outside"))
            .is_err());
        let metrics = f.ok("skill_improvement_verify", verify("owner"));
        assert_eq!(metrics["rollback_recommended"], true);
        assert_eq!(metrics["after_rate"], 0.4);
        f.ok("skill_improvement_verify", verify("owner"));
        assert_eq!(
            db.query_row("SELECT count(*) FROM improvement_verifications", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap(),
            1
        );
        let proposals =
            |thread: &str| f.ok("skill_improvement_proposals", json!({"thread":thread}));
        assert_eq!(proposals("peer")["proposals"][0]["verification"], metrics);
        assert_eq!(proposals("outside")["proposals"], json!([]));
        let candidates = json!({"thread":"owner","candidates":[
            {"id":"weak","org_scope":"alpha","target":"skill","samples":10,"successes":4},
            {"id":"strong","org_scope":"alpha","target":"notice","samples":10,"successes":9}]});
        let rank = "skill_improvement_score_candidates";
        let result = f.ok(rank, candidates.clone());
        assert_eq!(result["candidates"][0]["id"], "strong");
        assert_eq!(result, f.ok(rank, candidates.clone()));
        let mut mixed = candidates;
        mixed["candidates"][0]["org_scope"] = json!("beta");
        assert!(f.invoke(rank, mixed).is_err());
    }

    #[test]
    fn board_leases_and_mentions_stay_in_the_same_organization_and_repository() {
        use crate::jobs::swarm_board;
        let f = Fixture::new();
        let board = f.ok(
            "swarm_board_create",
            json!({"thread":"owner","boardId":"release","title":"Release"}),
        );
        assert_eq!(board["orgId"], "alpha");
        let mut db = f.db();
        let actor = swarm_board::ActorContext {
            org_id: "alpha".into(),
            agent_id: "owner".into(),
            repo_root: board["repoRoot"].as_str().unwrap().into(),
        };
        swarm_board::create_task(&mut db, &actor, "release", "build", "Build", jobs::clock())
            .unwrap();
        let claim = |thread: &str| {
            f.invoke(
                "swarm_board_claim_task",
                json!({"thread":thread,"boardId":"release","taskId":"build","leaseSeconds":300}),
            )
        };
        let read = |thread: &str| {
            f.invoke(
                "swarm_board_unread_mentions",
                json!({"thread":thread,"boardId":"release"}),
            )
        };
        db.execute("UPDATE spaces SET path=(SELECT path||'/.' FROM spaces WHERE id='repo') WHERE id='foreign'",[]).unwrap();
        for thread in ["sibling", "outside"] {
            assert!(claim(thread).is_err());
            assert!(read(thread).is_err());
        }
        assert_eq!(claim("owner").unwrap()["claimedBy"], "owner");
        assert!(claim("peer").is_err());
        db.execute(
            "UPDATE swarm_tasks SET lease_until=? WHERE id='build'",
            [jobs::clock() - 1],
        )
        .unwrap();
        assert_eq!(claim("peer").unwrap()["claimedBy"], "peer");
        let complete = |thread: &str| {
            f.invoke("swarm_board_complete_task",json!({"thread":thread,"boardId":"release","taskId":"build","summary":"Passed","artifacts":["report.txt"]}))
        };
        assert!(complete("owner").is_err());
        assert_eq!(complete("peer").unwrap()["status"], "done");
        assert!(claim("owner").is_err());
        let msg = f.ok(
            "swarm_board_post_message",
            json!({
                "thread":"peer", "boardId":"release", "messageId":"note", "body":"Ready",
                "mentions":["@owner","owner"], "artifactPaths":["report.txt"]
            }),
        );
        assert_eq!(msg["author"], "peer");
        assert_eq!(read("owner").unwrap(), json!([msg]));
        assert_eq!(read("peer").unwrap(), json!([]));
        swarm_board::acknowledge_mentions(
            &mut db,
            &actor,
            "release",
            "owner",
            &["note".into()],
            jobs::clock(),
        )
        .unwrap();
        assert_eq!(read("owner").unwrap(), json!([]));
    }

    #[test]
    fn preflight_classifies_without_dispatch_and_rejects_invalid_batches() {
        let f = Fixture::new();
        let run = |steps: Value| f.invoke("codemode_batch_preflight", json!({"steps":steps}));
        let read = json!({"id":"r","tool":"memory_list","args":{}});
        assert_eq!(run(json!([read])).unwrap()["allowed"], true);
        for (name, kind) in [
            ("memory_save", "write"),
            ("email_send", "external_send"),
            ("wait_for", "wait"),
            ("unknown", "approval_required"),
        ] {
            let check =
                run(json!([read,{"id":"blocked","tool":name,"args":{"body":"must not run"}}]))
                    .unwrap();
            assert_eq!(check["allowed"], false);
            assert_eq!(check["blockedStepId"], "blocked");
            assert_eq!(check["steps"][1]["safetyClass"], kind);
        }
        let dynamic = json!({"id":"read","tool":"file_read","args":{"path":"$prev.r.path"}});
        assert_eq!(run(json!([read, dynamic])).unwrap()["allowed"], true);
        assert_eq!(
            run(json!([read, read])).unwrap_err(),
            "Duplicate batch step id: r"
        );
        let steps: Vec<_> = (0..13)
            .map(|i| json!({"id":i.to_string(),"tool":"git_status","args":{}}))
            .collect();
        assert!(run(json!(steps)).is_err());
        assert_eq!(
            f.db()
                .query_row("SELECT count(*) FROM memories", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[cfg(unix)]
    #[test]
    fn live_terminal_lock_serializes_builds_but_allows_interactive_reads() {
        use crate::renderer::terminals::Terminals;
        use std::path::Path;
        let f = Fixture::new();
        let status = |thread: &str| f.ok("workspace_build_lock_status", json!({"thread":thread}));
        assert!(status("owner").is_null());
        let shells = Terminals::shared();
        let open = || shells.start_program(Path::new("/bin/sh"), "repo").unwrap();
        let a = open();
        let b = open();
        let input = |thread: &str, id: &str, text: &str| {
            f.tool(
                thread,
                "terminal",
                json!({"action":"write","id":id,"text":text}),
            )
        };
        shells
            .write(&a, "PATH=; cargo() { read answer; }\n")
            .unwrap();
        shells
            .write(&b, "PATH=; pnpm() { printf 'second%s\\n' done; }\n")
            .unwrap();
        let first = input("owner", &a, "cargo build\n");
        assert_eq!(first["written"], true, "{first}");
        let queued = input("peer", &b, "pnpm test\n");
        assert_eq!(queued["queued"], true, "{queued}");
        assert_eq!(
            input("peer", &b, "printf 'read%s\\n' done\n")["written"],
            true
        );
        let output = || {
            f.tool("peer", "terminal", json!({"action":"read","id":b}))["text"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let wait = |ready: &dyn Fn() -> bool| {
            crate::test_support::until_true("the terminal output", ready);
        };
        wait(&|| output().contains("readdone"));
        assert!(!output().contains("seconddone"));
        let lock = status("peer");
        assert_eq!(lock["owner_thread"], "owner");
        assert_eq!(lock["command"], "cargo build");
        assert_eq!(lock["queued_waiters"], 1);
        assert!(lock["acquired_at"].is_i64());
        assert!(status("sibling").is_null());
        assert!(status("outside").is_null());
        shells.write(&a, "continue\n").unwrap();
        wait(&|| output().contains("seconddone") && status("peer").is_null());
        shells.close(&a).unwrap();
        shells.close(&b).unwrap();
    }
}
