use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

pub(crate) type Result<T> = std::result::Result<T, String>;

pub(crate) const MAX_ATTEMPT_OUTBOUND: usize = 32;
pub(crate) const MAX_SENDER_TARGET_IN_FLIGHT: usize = 4;
pub(crate) const DEFAULT_LEASE_SECS: i64 = 900;

pub(crate) const SWARM_BOARD_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS swarm_boards(
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    repo_root TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS swarm_tasks(
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    claimed_by TEXT,
    lease_until INTEGER,
    summary TEXT,
    artifacts_json TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS swarm_messages(
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    mentions_json TEXT NOT NULL DEFAULT '[]',
    artifacts_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS swarm_message_acks(
    board_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    mention_handle TEXT NOT NULL,
    acked_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, message_id, mention_handle)
);
CREATE TABLE IF NOT EXISTS swarm_members(
    board_id TEXT NOT NULL REFERENCES swarm_boards(id) ON DELETE CASCADE,
    handle TEXT NOT NULL,
    thread_id TEXT,
    role TEXT NOT NULL DEFAULT 'worker',
    bot_id TEXT,
    depth INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL DEFAULT 'idle',
    worktree_branch TEXT,
    worktree_path TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, handle)
);
";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SwarmBoard {
    pub id: String,
    pub org_id: String,
    pub repo_root: String,
    pub title: String,
    pub created_at: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TaskStatus {
    Open,
    Claimed,
    Done,
}

impl TaskStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Claimed => "claimed",
            Self::Done => "done",
        }
    }

    fn from_db(raw: &str) -> Result<Self> {
        match raw {
            "open" => Ok(Self::Open),
            "claimed" => Ok(Self::Claimed),
            "done" => Ok(Self::Done),
            _ => Err(format!("Unknown swarm task status: {raw}")),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SwarmTask {
    pub id: String,
    pub board_id: String,
    pub title: String,
    pub status: TaskStatus,
    pub claimed_by: Option<String>,
    pub lease_until: Option<i64>,
    pub summary: Option<String>,
    pub artifacts: Vec<String>,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SwarmMessage {
    pub id: String,
    pub board_id: String,
    pub author: String,
    pub body: String,
    pub mentions: Vec<String>,
    pub artifact_paths: Vec<String>,
    pub created_at: i64,
}

#[derive(Clone, Debug)]
pub(crate) struct ActorContext {
    pub agent_id: String,
    pub org_id: String,
    pub repo_root: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SwarmMember {
    pub board_id: String,
    pub handle: String,
    pub thread_id: Option<String>,
    pub role: String,
    pub bot_id: Option<String>,
    pub depth: i64,
    pub state: String,
    pub worktree_branch: Option<String>,
    pub worktree_path: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SwarmTaskView {
    pub id: String,
    pub board_id: String,
    pub title: String,
    pub detail: String,
    pub depends_on: Vec<String>,
    pub branch: Option<String>,
    pub status: TaskStatus,
    pub claimed_by: Option<String>,
    pub lease_until: Option<i64>,
    pub summary: Option<String>,
    pub artifacts: Vec<String>,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SwarmQuotaSummary {
    pub max_outbound: usize,
    pub max_in_flight_per_target: usize,
    pub my_outbound: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SwarmBoardStatus {
    pub board: SwarmBoard,
    pub state: String,
    pub project_id: String,
    pub lead_thread: String,
    pub lead_bot: Option<String>,
    pub staging_branch: Option<String>,
    pub staging_path: Option<String>,
    pub max_concurrent: i64,
    pub max_depth: i64,
    pub summary: Option<String>,
    pub tasks: Vec<SwarmTaskView>,
    pub members: Vec<SwarmMember>,
    pub recent_messages: Vec<SwarmMessage>,
    pub quotas: SwarmQuotaSummary,
}

use crate::err;

fn valid_id(raw: &str, field: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err(format!("Invalid {field}."));
    }
    Ok(trimmed.to_owned())
}

fn clean_text(raw: &str, field: &str, limit: usize) -> Result<String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .take(limit)
        .collect();
    if cleaned.is_empty() {
        return Err(format!("{field} is required."));
    }
    Ok(cleaned)
}

fn normalize_repo_root(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Repository root is required.".into());
    }
    if trimmed.split(['/', '\\']).any(|seg| seg == "..") {
        return Err("Repository root must not contain '..'.".into());
    }
    let normalized = if trimmed == "/" {
        "/".to_owned()
    } else {
        trimmed.trim_end_matches('/').to_owned()
    };
    if normalized.is_empty() {
        return Err("Repository root is required.".into());
    }
    Ok(normalized)
}

fn normalize_handle(raw: &str) -> Result<String> {
    let trimmed = raw.trim().trim_start_matches('@').to_ascii_lowercase();
    valid_id(&trimmed, "handle")
}

fn assert_board_scope(db: &Connection, board_id: &str, actor: &ActorContext) -> Result<SwarmBoard> {
    let board_id = valid_id(board_id, "board id")?;
    let org_id = valid_id(&actor.org_id, "organization id")?;
    let repo_root = normalize_repo_root(&actor.repo_root)?;
    let _ = valid_id(&actor.agent_id, "agent id")?;

    let board = db
        .query_row(
            "SELECT id, org_id, repo_root, title, created_at FROM swarm_boards WHERE id = ?1",
            [&board_id],
            |r| {
                Ok(SwarmBoard {
                    id: r.get(0)?,
                    org_id: r.get(1)?,
                    repo_root: r.get(2)?,
                    title: r.get(3)?,
                    created_at: r.get(4)?,
                })
            },
        )
        .optional()
        .map_err(err)?
        .ok_or_else(|| format!("Swarm board {board_id} was not found."))?;

    if board.org_id != org_id || board.repo_root != repo_root {
        return Err("Swarm board access denied outside its organization or repository.".into());
    }
    Ok(board)
}

fn row_to_task(row: &rusqlite::Row<'_>) -> rusqlite::Result<SwarmTask> {
    let status_raw: String = row.get(3)?;
    let status = TaskStatus::from_db(&status_raw).map_err(|msg| {
        rusqlite::Error::FromSqlConversionFailure(3, rusqlite::types::Type::Text, msg.into())
    })?;
    let artifacts_raw: String = row.get(7)?;
    let artifacts: Vec<String> = serde_json::from_str(&artifacts_raw).unwrap_or_default();
    Ok(SwarmTask {
        id: row.get(0)?,
        board_id: row.get(1)?,
        title: row.get(2)?,
        status,
        claimed_by: row.get(4)?,
        lease_until: row.get(5)?,
        summary: row.get(6)?,
        artifacts,
        updated_at: row.get(8)?,
    })
}

fn row_to_message(row: &rusqlite::Row<'_>) -> rusqlite::Result<SwarmMessage> {
    let mentions_raw: String = row.get(4)?;
    let artifacts_raw: String = row.get(5)?;
    Ok(SwarmMessage {
        id: row.get(0)?,
        board_id: row.get(1)?,
        author: row.get(2)?,
        body: row.get(3)?,
        mentions: serde_json::from_str(&mentions_raw).unwrap_or_default(),
        artifact_paths: serde_json::from_str(&artifacts_raw).unwrap_or_default(),
        created_at: row.get(6)?,
    })
}

fn ensure_column(db: &Connection, table: &str, column: &str, definition: &str) -> Result<()> {
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
            params![table, column],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !exists {
        db.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
            [],
        )
        .map_err(err)?;
    }
    Ok(())
}

pub(crate) fn ensure_schema(db: &Connection) -> Result<()> {
    db.execute_batch(SWARM_BOARD_SCHEMA).map_err(err)?;
    for (col, def) in [
        ("project_id", "TEXT NOT NULL DEFAULT ''"),
        ("lead_thread", "TEXT NOT NULL DEFAULT ''"),
        ("lead_bot", "TEXT"),
        ("staging_branch", "TEXT"),
        ("staging_path", "TEXT"),
        ("state", "TEXT NOT NULL DEFAULT 'active'"),
        ("max_concurrent", "INTEGER NOT NULL DEFAULT 3"),
        ("max_depth", "INTEGER NOT NULL DEFAULT 2"),
        ("summary", "TEXT"),
        ("updated_at", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        ensure_column(db, "swarm_boards", col, def)?;
    }
    for (col, def) in [
        ("detail", "TEXT NOT NULL DEFAULT ''"),
        ("depends_on_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("branch", "TEXT"),
    ] {
        ensure_column(db, "swarm_tasks", col, def)?;
    }
    Ok(())
}

pub(crate) fn create_board(
    db: &mut Connection,
    id: &str,
    actor: &ActorContext,
    title: &str,
    now: i64,
) -> Result<SwarmBoard> {
    let id = valid_id(id, "board id")?;
    let org_id = valid_id(&actor.org_id, "organization id")?;
    let _ = valid_id(&actor.agent_id, "agent id")?;
    let repo_root = normalize_repo_root(&actor.repo_root)?;
    let title = clean_text(title, "Board title", 120)?;

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute(
        "INSERT INTO swarm_boards(id, org_id, repo_root, title, created_at) VALUES(?1, ?2, ?3, ?4, ?5)",
        params![id, org_id, repo_root, title, now],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(SwarmBoard {
        id,
        org_id,
        repo_root,
        title,
        created_at: now,
    })
}

pub(crate) fn create_task(
    db: &mut Connection,
    actor: &ActorContext,
    board_id: &str,
    task_id: &str,
    title: &str,
    now: i64,
) -> Result<SwarmTask> {
    let board = assert_board_scope(db, board_id, actor)?;
    let task_id = valid_id(task_id, "task id")?;
    let title = clean_text(title, "Task title", 160)?;

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute(
        "INSERT INTO swarm_tasks(id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at)
         VALUES(?1, ?2, ?3, 'open', NULL, NULL, NULL, '[]', ?4)",
        params![task_id, board.id, title, now],
    )
    .map_err(err)?;
    let task = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(task)
}

pub(crate) fn claim_task(
    db: &mut Connection,
    actor: &ActorContext,
    board_id: &str,
    task_id: &str,
    lease_seconds: i64,
    now: i64,
) -> Result<SwarmTask> {
    let board = assert_board_scope(db, board_id, actor)?;
    let task_id = valid_id(task_id, "task id")?;
    let agent_id = valid_id(&actor.agent_id, "agent id")?;
    if lease_seconds <= 0 {
        return Err("Lease duration must be positive.".into());
    }
    let lease_until = now.saturating_add(lease_seconds);

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let existing = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .optional()
        .map_err(err)?
        .ok_or_else(|| format!("Swarm task {task_id} was not found."))?;

    if existing.status == TaskStatus::Done {
        return Err("Completed swarm task cannot be claimed.".into());
    }
    let deps_raw: String = tx
        .query_row(
            "SELECT depends_on_json FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    let deps: Vec<String> = serde_json::from_str(&deps_raw).unwrap_or_default();
    for dep_id in deps {
        let dep_status: Option<String> = tx
            .query_row(
                "SELECT status FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
                params![board.id, dep_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if dep_status.as_deref() != Some("done") {
            return Err(format!(
                "Swarm task {task_id} is blocked until prerequisite task {dep_id} is done."
            ));
        }
    }
    if existing.status == TaskStatus::Claimed {
        let active_holder = existing.claimed_by.as_deref() != Some(agent_id.as_str());
        let lease_live = existing.lease_until.unwrap_or(0) > now;
        if active_holder && lease_live {
            return Err(format!(
                "Swarm task {task_id} is currently claimed until {}.",
                existing.lease_until.unwrap_or(0)
            ));
        }
    }

    tx.execute(
        "UPDATE swarm_tasks SET status = ?1, claimed_by = ?2, lease_until = ?3, updated_at = ?4
         WHERE board_id = ?5 AND id = ?6",
        params![
            TaskStatus::Claimed.as_str(),
            agent_id,
            lease_until,
            now,
            board.id,
            task_id,
        ],
    )
    .map_err(err)?;
    let updated = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(updated)
}

pub(crate) fn complete_task(
    db: &mut Connection,
    actor: &ActorContext,
    board_id: &str,
    task_id: &str,
    summary: &str,
    artifacts: Vec<String>,
    now: i64,
) -> Result<SwarmTask> {
    let board = assert_board_scope(db, board_id, actor)?;
    let task_id = valid_id(task_id, "task id")?;
    let agent_id = valid_id(&actor.agent_id, "agent id")?;
    let summary = clean_text(summary, "Completion summary", 2000)?;
    let cleaned_artifacts: Vec<String> = artifacts
        .into_iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .collect();
    let artifacts_json = serde_json::to_string(&cleaned_artifacts).map_err(err)?;

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let existing = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .optional()
        .map_err(err)?
        .ok_or_else(|| format!("Swarm task {task_id} was not found."))?;

    if existing.status == TaskStatus::Claimed
        && existing.claimed_by.as_deref() != Some(agent_id.as_str())
        && existing.lease_until.unwrap_or(0) > now
    {
        return Err("Swarm task is claimed by another agent.".into());
    }

    tx.execute(
        "UPDATE swarm_tasks SET status = ?1, claimed_by = NULL, lease_until = NULL, summary = ?2, artifacts_json = ?3, updated_at = ?4
         WHERE board_id = ?5 AND id = ?6",
        params![
            TaskStatus::Done.as_str(),
            summary,
            artifacts_json,
            now,
            board.id,
            task_id,
        ],
    )
    .map_err(err)?;
    let updated = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(updated)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn post_message(
    db: &mut Connection,
    actor: &ActorContext,
    board_id: &str,
    message_id: &str,
    body: &str,
    mentions: Vec<String>,
    artifact_paths: Vec<String>,
    now: i64,
) -> Result<SwarmMessage> {
    let board = assert_board_scope(db, board_id, actor)?;
    let message_id = valid_id(message_id, "message id")?;
    let author = valid_id(&actor.agent_id, "author id")?;
    let body = clean_text(body, "Message body", 4000)?;
    let mut normalized_mentions = Vec::new();
    for mention in mentions {
        let handle = normalize_handle(&mention)?;
        if !normalized_mentions.contains(&handle) {
            normalized_mentions.push(handle);
        }
    }
    let cleaned_artifacts: Vec<String> = artifact_paths
        .into_iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .collect();
    let mentions_json = serde_json::to_string(&normalized_mentions).map_err(err)?;
    let artifacts_json = serde_json::to_string(&cleaned_artifacts).map_err(err)?;

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let outbound: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM swarm_messages WHERE board_id = ?1 AND author = ?2",
            params![board.id, author],
            |r| r.get(0),
        )
        .map_err(err)?;
    if outbound as usize >= MAX_ATTEMPT_OUTBOUND {
        return Err(format!(
            "QuotaExceeded: outbound message limit ({MAX_ATTEMPT_OUTBOUND}) reached on this board."
        ));
    }
    for mention in &normalized_mentions {
        if mention == &author.to_ascii_lowercase() {
            continue;
        }
        let in_flight: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM swarm_messages m
                 WHERE m.board_id = ?1 AND m.author = ?2
                   AND EXISTS(SELECT 1 FROM json_each(m.mentions_json) WHERE value = ?3)
                   AND NOT EXISTS(
                       SELECT 1 FROM swarm_message_acks a
                       WHERE a.board_id = m.board_id AND a.message_id = m.id AND a.mention_handle = ?3
                   )",
                params![board.id, author, mention],
                |r| r.get(0),
            )
            .map_err(err)?;
        if in_flight as usize >= MAX_SENDER_TARGET_IN_FLIGHT {
            return Err(format!(
                "QuotaExceeded: in-flight unacknowledged mentions from {author} to {mention} reached {MAX_SENDER_TARGET_IN_FLIGHT}."
            ));
        }
    }
    tx.execute(
        "INSERT INTO swarm_messages(id, board_id, author, body, mentions_json, artifacts_json, created_at)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            message_id,
            board.id,
            author,
            body,
            mentions_json,
            artifacts_json,
            now,
        ],
    )
    .map_err(err)?;
    let msg = tx
        .query_row(
            "SELECT id, board_id, author, body, mentions_json, artifacts_json, created_at
             FROM swarm_messages WHERE board_id = ?1 AND id = ?2",
            params![board.id, message_id],
            row_to_message,
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(msg)
}

pub(crate) fn unread_mentions_for(
    db: &Connection,
    actor: &ActorContext,
    board_id: &str,
    mention_handle: &str,
) -> Result<Vec<SwarmMessage>> {
    let board = assert_board_scope(db, board_id, actor)?;
    let handle = normalize_handle(mention_handle)?;
    let mut stmt = db
        .prepare(
            "SELECT m.id, m.board_id, m.author, m.body, m.mentions_json, m.artifacts_json, m.created_at
             FROM swarm_messages m
             WHERE m.board_id = ?1
               AND NOT EXISTS (
                   SELECT 1 FROM swarm_message_acks a
                   WHERE a.board_id = m.board_id
                     AND a.message_id = m.id
                     AND a.mention_handle = ?2
               )
             ORDER BY m.created_at ASC, m.id ASC",
        )
        .map_err(err)?;
    let rows = stmt
        .query_map(params![board.id, handle], row_to_message)
        .map_err(err)?;
    let mut out = Vec::new();
    for row in rows {
        let msg = row.map_err(err)?;
        if msg.mentions.iter().any(|m| m == &handle) {
            out.push(msg);
        }
    }
    Ok(out)
}

pub(crate) fn acknowledge_mentions(
    db: &mut Connection,
    actor: &ActorContext,
    board_id: &str,
    mention_handle: &str,
    message_ids: &[String],
    now: i64,
) -> Result<usize> {
    let board = assert_board_scope(db, board_id, actor)?;
    let handle = normalize_handle(mention_handle)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut acked = 0usize;
    for raw_id in message_ids {
        let msg_id = valid_id(raw_id, "message id")?;
        acked += tx
            .execute(
                "INSERT OR IGNORE INTO swarm_message_acks(board_id, message_id, mention_handle, acked_at)
                 VALUES(?1, ?2, ?3, ?4)",
                params![board.id, msg_id, handle, now],
            )
            .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(acked)
}

pub(crate) fn create_board_conn(
    db: &Connection,
    id: &str,
    actor: &ActorContext,
    title: &str,
    now: i64,
) -> Result<SwarmBoard> {
    let id = valid_id(id, "board id")?;
    let org_id = valid_id(&actor.org_id, "organization id")?;
    let _ = valid_id(&actor.agent_id, "agent id")?;
    let repo_root = normalize_repo_root(&actor.repo_root)?;
    let title = clean_text(title, "Board title", 120)?;
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    tx.execute(
        "INSERT INTO swarm_boards(id, org_id, repo_root, title, created_at, updated_at) VALUES(?1, ?2, ?3, ?4, ?5, ?5)",
        params![id, org_id, repo_root, title, now],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(SwarmBoard {
        id,
        org_id,
        repo_root,
        title,
        created_at: now,
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn configure_team_board(
    db: &Connection,
    actor: &ActorContext,
    board_id: &str,
    project_id: &str,
    lead_thread: &str,
    lead_bot: Option<&str>,
    staging_branch: Option<&str>,
    staging_path: Option<&str>,
    max_concurrent: i64,
    max_depth: i64,
    now: i64,
) -> Result<()> {
    let board = assert_board_scope(db, board_id, actor)?;
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    tx.execute(
        "UPDATE swarm_boards
         SET project_id=?1, lead_thread=?2, lead_bot=?3, staging_branch=?4, staging_path=?5,
             max_concurrent=?6, max_depth=?7, state='active', updated_at=?8
         WHERE id=?9",
        params![
            project_id,
            lead_thread,
            lead_bot,
            staging_branch,
            staging_path,
            max_concurrent.clamp(1, 6),
            max_depth.clamp(1, 2),
            now,
            board.id,
        ],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn create_task_with_deps(
    db: &Connection,
    actor: &ActorContext,
    board_id: &str,
    task_id: &str,
    title: &str,
    detail: &str,
    depends_on: Vec<String>,
    now: i64,
) -> Result<SwarmTask> {
    let board = assert_board_scope(db, board_id, actor)?;
    let task_id = valid_id(task_id, "task id")?;
    let title = clean_text(title, "Task title", 160)?;
    let detail_clean: String = detail
        .trim()
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .take(2000)
        .collect();
    let mut deps = Vec::new();
    for dep in depends_on {
        let dep_id = valid_id(&dep, "dependency task id")?;
        if dep_id == task_id {
            return Err("Swarm task cannot depend on itself.".into());
        }
        if !deps.contains(&dep_id) {
            deps.push(dep_id);
        }
    }
    let deps_json = serde_json::to_string(&deps).map_err(err)?;
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    tx.execute(
        "INSERT INTO swarm_tasks(id, board_id, title, detail, depends_on_json, status, claimed_by, lease_until, summary, artifacts_json, updated_at)
         VALUES(?1, ?2, ?3, ?4, ?5, 'open', NULL, NULL, NULL, '[]', ?6)",
        params![task_id, board.id, title, detail_clean, deps_json, now],
    )
    .map_err(err)?;
    let task = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(task)
}

pub(crate) fn claim_task_conn(
    db: &Connection,
    actor: &ActorContext,
    board_id: &str,
    task_id: &str,
    lease_seconds: i64,
    now: i64,
) -> Result<SwarmTask> {
    let board = assert_board_scope(db, board_id, actor)?;
    let task_id = valid_id(task_id, "task id")?;
    let agent_id = valid_id(&actor.agent_id, "agent id")?;
    if lease_seconds <= 0 {
        return Err("Lease duration must be positive.".into());
    }
    let lease_until = now.saturating_add(lease_seconds);
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    let existing = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .optional()
        .map_err(err)?
        .ok_or_else(|| format!("Swarm task {task_id} was not found."))?;
    if existing.status == TaskStatus::Done {
        return Err("Completed swarm task cannot be claimed.".into());
    }
    let deps_raw: String = tx
        .query_row(
            "SELECT depends_on_json FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    let deps: Vec<String> = serde_json::from_str(&deps_raw).unwrap_or_default();
    for dep_id in deps {
        let dep_status: Option<String> = tx
            .query_row(
                "SELECT status FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
                params![board.id, dep_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if dep_status.as_deref() != Some("done") {
            return Err(format!(
                "Swarm task {task_id} is blocked until prerequisite task {dep_id} is done."
            ));
        }
    }
    if existing.status == TaskStatus::Claimed
        && existing.claimed_by.as_deref() != Some(agent_id.as_str())
        && existing.lease_until.unwrap_or(0) > now
    {
        return Err(format!(
            "Swarm task {task_id} is currently claimed until {}.",
            existing.lease_until.unwrap_or(0)
        ));
    }
    tx.execute(
        "UPDATE swarm_tasks SET status = ?1, claimed_by = ?2, lease_until = ?3, updated_at = ?4
         WHERE board_id = ?5 AND id = ?6",
        params![
            TaskStatus::Claimed.as_str(),
            agent_id,
            lease_until,
            now,
            board.id,
            task_id,
        ],
    )
    .map_err(err)?;
    let updated = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(updated)
}

pub(crate) fn heartbeat_task(
    db: &Connection,
    actor: &ActorContext,
    board_id: &str,
    task_id: &str,
    lease_seconds: i64,
    now: i64,
) -> Result<SwarmTask> {
    let board = assert_board_scope(db, board_id, actor)?;
    let task_id = valid_id(task_id, "task id")?;
    let agent_id = valid_id(&actor.agent_id, "agent id")?;
    if lease_seconds <= 0 {
        return Err("Lease duration must be positive.".into());
    }
    let lease_until = now.saturating_add(lease_seconds);
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    let existing = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .optional()
        .map_err(err)?
        .ok_or_else(|| format!("Swarm task {task_id} was not found."))?;
    if existing.status != TaskStatus::Claimed
        || existing.claimed_by.as_deref() != Some(agent_id.as_str())
    {
        return Err(format!(
            "Heartbeat rejected: swarm task {task_id} is not actively claimed by {agent_id}."
        ));
    }
    tx.execute(
        "UPDATE swarm_tasks SET lease_until = ?1, updated_at = ?2 WHERE board_id = ?3 AND id = ?4",
        params![lease_until, now, board.id, task_id],
    )
    .map_err(err)?;
    let updated = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(updated)
}

pub(crate) fn complete_task_conn(
    db: &Connection,
    actor: &ActorContext,
    board_id: &str,
    task_id: &str,
    summary: &str,
    artifacts: Vec<String>,
    now: i64,
) -> Result<SwarmTask> {
    let board = assert_board_scope(db, board_id, actor)?;
    let task_id = valid_id(task_id, "task id")?;
    let agent_id = valid_id(&actor.agent_id, "agent id")?;
    let summary = clean_text(summary, "Completion summary", 2000)?;
    let cleaned_artifacts: Vec<String> = artifacts
        .into_iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .collect();
    let artifacts_json = serde_json::to_string(&cleaned_artifacts).map_err(err)?;
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    let existing = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .optional()
        .map_err(err)?
        .ok_or_else(|| format!("Swarm task {task_id} was not found."))?;
    if existing.status == TaskStatus::Claimed
        && existing.claimed_by.as_deref() != Some(agent_id.as_str())
        && existing.lease_until.unwrap_or(0) > now
    {
        return Err("Swarm task is claimed by another agent.".into());
    }
    tx.execute(
        "UPDATE swarm_tasks SET status = ?1, claimed_by = NULL, lease_until = NULL, summary = ?2, artifacts_json = ?3, updated_at = ?4
         WHERE board_id = ?5 AND id = ?6",
        params![
            TaskStatus::Done.as_str(),
            summary,
            artifacts_json,
            now,
            board.id,
            task_id,
        ],
    )
    .map_err(err)?;
    let updated = tx
        .query_row(
            "SELECT id, board_id, title, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 AND id = ?2",
            params![board.id, task_id],
            row_to_task,
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(updated)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn post_message_conn(
    db: &Connection,
    actor: &ActorContext,
    board_id: &str,
    message_id: &str,
    body: &str,
    mentions: Vec<String>,
    artifact_paths: Vec<String>,
    now: i64,
) -> Result<SwarmMessage> {
    let board = assert_board_scope(db, board_id, actor)?;
    let message_id = valid_id(message_id, "message id")?;
    let author = valid_id(&actor.agent_id, "author id")?;
    let body = clean_text(body, "Message body", 4000)?;
    let mut normalized_mentions = Vec::new();
    for mention in mentions {
        let handle = normalize_handle(&mention)?;
        if !normalized_mentions.contains(&handle) {
            normalized_mentions.push(handle);
        }
    }
    let cleaned_artifacts: Vec<String> = artifact_paths
        .into_iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .collect();
    let mentions_json = serde_json::to_string(&normalized_mentions).map_err(err)?;
    let artifacts_json = serde_json::to_string(&cleaned_artifacts).map_err(err)?;
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    let outbound: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM swarm_messages WHERE board_id = ?1 AND author = ?2",
            params![board.id, author],
            |r| r.get(0),
        )
        .map_err(err)?;
    if outbound as usize >= MAX_ATTEMPT_OUTBOUND {
        return Err(format!(
            "QuotaExceeded: outbound message limit ({MAX_ATTEMPT_OUTBOUND}) reached on this board."
        ));
    }
    for mention in &normalized_mentions {
        if mention == &author.to_ascii_lowercase() {
            continue;
        }
        let in_flight: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM swarm_messages m
                 WHERE m.board_id = ?1 AND m.author = ?2
                   AND EXISTS(SELECT 1 FROM json_each(m.mentions_json) WHERE value = ?3)
                   AND NOT EXISTS(
                       SELECT 1 FROM swarm_message_acks a
                       WHERE a.board_id = m.board_id AND a.message_id = m.id AND a.mention_handle = ?3
                   )",
                params![board.id, author, mention],
                |r| r.get(0),
            )
            .map_err(err)?;
        if in_flight as usize >= MAX_SENDER_TARGET_IN_FLIGHT {
            return Err(format!(
                "QuotaExceeded: in-flight unacknowledged mentions from {author} to {mention} reached {MAX_SENDER_TARGET_IN_FLIGHT}."
            ));
        }
    }
    tx.execute(
        "INSERT INTO swarm_messages(id, board_id, author, body, mentions_json, artifacts_json, created_at)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            message_id,
            board.id,
            author,
            body,
            mentions_json,
            artifacts_json,
            now,
        ],
    )
    .map_err(err)?;
    let msg = tx
        .query_row(
            "SELECT id, board_id, author, body, mentions_json, artifacts_json, created_at
             FROM swarm_messages WHERE board_id = ?1 AND id = ?2",
            params![board.id, message_id],
            row_to_message,
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(msg)
}

pub(crate) fn acknowledge_mentions_conn(
    db: &Connection,
    actor: &ActorContext,
    board_id: &str,
    mention_handle: &str,
    message_ids: &[String],
    now: i64,
) -> Result<usize> {
    let board = assert_board_scope(db, board_id, actor)?;
    let handle = normalize_handle(mention_handle)?;
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    let mut acked = 0usize;
    for raw_id in message_ids {
        let msg_id = valid_id(raw_id, "message id")?;
        acked += tx
            .execute(
                "INSERT OR IGNORE INTO swarm_message_acks(board_id, message_id, mention_handle, acked_at)
                 VALUES(?1, ?2, ?3, ?4)",
                params![board.id, msg_id, handle, now],
            )
            .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(acked)
}

pub(crate) fn set_task_branch(
    db: &Connection,
    board_id: &str,
    task_id: &str,
    branch: Option<&str>,
) -> Result<()> {
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    tx.execute(
        "UPDATE swarm_tasks SET branch=?1 WHERE board_id=?2 AND id=?3",
        params![branch, board_id, task_id],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn upsert_member(
    db: &Connection,
    board_id: &str,
    handle: &str,
    thread_id: Option<&str>,
    role: &str,
    bot_id: Option<&str>,
    depth: i64,
    state: &str,
    worktree_branch: Option<&str>,
    worktree_path: Option<&str>,
    now: i64,
) -> Result<()> {
    let handle = normalize_handle(handle)?;
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    tx.execute(
        "INSERT INTO swarm_members(board_id, handle, thread_id, role, bot_id, depth, state, worktree_branch, worktree_path, created_at, updated_at)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
         ON CONFLICT(board_id, handle) DO UPDATE SET
           thread_id=coalesce(excluded.thread_id, swarm_members.thread_id),
           role=excluded.role,
           bot_id=coalesce(excluded.bot_id, swarm_members.bot_id),
           depth=excluded.depth,
           state=excluded.state,
           worktree_branch=coalesce(excluded.worktree_branch, swarm_members.worktree_branch),
           worktree_path=coalesce(excluded.worktree_path, swarm_members.worktree_path),
           updated_at=excluded.updated_at",
        params![
            board_id,
            handle,
            thread_id,
            role,
            bot_id,
            depth,
            state,
            worktree_branch,
            worktree_path,
            now,
        ],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}

pub(crate) fn update_member_state(
    db: &Connection,
    board_id: &str,
    handle: &str,
    state: &str,
    now: i64,
) -> Result<()> {
    let handle = normalize_handle(handle)?;
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    tx.execute(
        "UPDATE swarm_members SET state=?1, updated_at=?2 WHERE board_id=?3 AND handle=?4",
        params![state, now, board_id, handle],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn set_board_state(
    db: &Connection,
    actor: &ActorContext,
    board_id: &str,
    state: &str,
    summary: Option<&str>,
    staging_branch: Option<&str>,
    staging_path: Option<&str>,
    now: i64,
) -> Result<()> {
    let board = assert_board_scope(db, board_id, actor)?;
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    tx.execute(
        "UPDATE swarm_boards
         SET state=?1,
             summary=coalesce(?2, summary),
             staging_branch=coalesce(?3, staging_branch),
             staging_path=coalesce(?4, staging_path),
             updated_at=?5
         WHERE id=?6",
        params![state, summary, staging_branch, staging_path, now, board.id],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}

pub(crate) fn reconcile_members_with_tasks(
    db: &Connection,
    board_id: &str,
    now: i64,
) -> Result<()> {
    let has_tables: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='threads')
                AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='tasks')
                AND EXISTS(SELECT 1 FROM pragma_table_info('tasks') WHERE name='interrupted')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !has_tables {
        return Ok(());
    }

    let mut stmt = db
        .prepare(
            "SELECT m.handle, m.state, t.archived, k.state, coalesce(k.interrupted, 0)
             FROM swarm_members m
             JOIN threads t ON t.id = m.thread_id
             LEFT JOIN tasks k ON k.child = m.thread_id
             WHERE m.board_id = ?1 AND m.role <> 'lead' AND m.thread_id IS NOT NULL",
        )
        .map_err(err)?;
    let rows = stmt
        .query_map([board_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(stmt);

    let mut updates: Vec<(String, String, bool)> = Vec::new();
    for (handle, current_state, archived, task_state, interrupted) in rows {
        let next_state = if archived != 0 || task_state.as_deref() == Some("cancelled") {
            Some("stopped")
        } else if task_state.as_deref() == Some("failed") && interrupted != 0 {
            Some("interrupted")
        } else if task_state.as_deref() == Some("failed") {
            Some("failed")
        } else if task_state.as_deref() == Some("done") && current_state == "running" {
            Some("idle")
        } else if task_state.as_deref() == Some("ready")
            && matches!(current_state.as_str(), "interrupted" | "failed" | "stopped")
        {
            Some("running")
        } else {
            None
        };
        if let Some(next) = next_state {
            if next != current_state {
                let release_lease = matches!(next, "stopped" | "interrupted" | "failed");
                updates.push((handle, next.to_owned(), release_lease));
            }
        }
    }
    if updates.is_empty() {
        return Ok(());
    }

    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    for (handle, next, release_lease) in updates {
        tx.execute(
            "UPDATE swarm_members SET state=?1, updated_at=?2 WHERE board_id=?3 AND handle=?4",
            params![next, now, board_id, handle],
        )
        .map_err(err)?;
        if release_lease {
            tx.execute(
                "UPDATE swarm_tasks
                 SET status='open', claimed_by=NULL, lease_until=NULL, updated_at=?1
                 WHERE board_id=?2 AND status='claimed' AND claimed_by=?3",
                params![now, board_id, handle],
            )
            .map_err(err)?;
        }
    }
    tx.commit().map_err(err)
}

pub(crate) fn board_status(
    db: &Connection,
    actor: &ActorContext,
    board_id: &str,
    now: i64,
) -> Result<SwarmBoardStatus> {
    let board = assert_board_scope(db, board_id, actor)?;
    reconcile_members_with_tasks(db, &board.id, now)?;
    let (state, project_id, lead_thread, lead_bot, staging_branch, staging_path, max_concurrent, max_depth, summary): (
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        i64,
        i64,
        Option<String>,
    ) = db
        .query_row(
            "SELECT state, project_id, lead_thread, lead_bot, staging_branch, staging_path, max_concurrent, max_depth, summary
             FROM swarm_boards WHERE id = ?1",
            [&board.id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            },
        )
        .map_err(err)?;

    let mut task_stmt = db
        .prepare(
            "SELECT id, board_id, title, detail, depends_on_json, branch, status, claimed_by, lease_until, summary, artifacts_json, updated_at
             FROM swarm_tasks WHERE board_id = ?1 ORDER BY updated_at ASC, id ASC",
        )
        .map_err(err)?;
    let tasks = task_stmt
        .query_map([&board.id], |r| {
            let deps_raw: String = r.get(4)?;
            let status_raw: String = r.get(6)?;
            let status = TaskStatus::from_db(&status_raw).map_err(|msg| {
                rusqlite::Error::FromSqlConversionFailure(
                    6,
                    rusqlite::types::Type::Text,
                    msg.into(),
                )
            })?;
            let artifacts_raw: String = r.get(10)?;
            Ok(SwarmTaskView {
                id: r.get(0)?,
                board_id: r.get(1)?,
                title: r.get(2)?,
                detail: r.get(3)?,
                depends_on: serde_json::from_str(&deps_raw).unwrap_or_default(),
                branch: r.get(5)?,
                status,
                claimed_by: r.get(7)?,
                lease_until: r.get(8)?,
                summary: r.get(9)?,
                artifacts: serde_json::from_str(&artifacts_raw).unwrap_or_default(),
                updated_at: r.get(11)?,
            })
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;

    let mut member_stmt = db
        .prepare(
            "SELECT board_id, handle, thread_id, role, bot_id, depth, state, worktree_branch, worktree_path, created_at, updated_at
             FROM swarm_members WHERE board_id = ?1 ORDER BY depth ASC, created_at ASC, handle ASC",
        )
        .map_err(err)?;
    let members = member_stmt
        .query_map([&board.id], |r| {
            Ok(SwarmMember {
                board_id: r.get(0)?,
                handle: r.get(1)?,
                thread_id: r.get(2)?,
                role: r.get(3)?,
                bot_id: r.get(4)?,
                depth: r.get(5)?,
                state: r.get(6)?,
                worktree_branch: r.get(7)?,
                worktree_path: r.get(8)?,
                created_at: r.get(9)?,
                updated_at: r.get(10)?,
            })
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;

    let mut msg_stmt = db
        .prepare(
            "SELECT id, board_id, author, body, mentions_json, artifacts_json, created_at
             FROM swarm_messages WHERE board_id = ?1 ORDER BY created_at DESC, id DESC LIMIT 30",
        )
        .map_err(err)?;
    let mut recent_messages = msg_stmt
        .query_map([&board.id], row_to_message)
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    recent_messages.reverse();

    let my_outbound: usize = db
        .query_row(
            "SELECT COUNT(*) FROM swarm_messages WHERE board_id = ?1 AND author = ?2",
            params![board.id, actor.agent_id],
            |r| r.get::<_, i64>(0),
        )
        .map_err(err)?
        .max(0) as usize;

    Ok(SwarmBoardStatus {
        board,
        state,
        project_id,
        lead_thread,
        lead_bot,
        staging_branch,
        staging_path,
        max_concurrent,
        max_depth,
        summary,
        tasks,
        members,
        recent_messages,
        quotas: SwarmQuotaSummary {
            max_outbound: MAX_ATTEMPT_OUTBOUND,
            max_in_flight_per_target: MAX_SENDER_TARGET_IN_FLIGHT,
            my_outbound,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::TransactionBehavior;

    fn test_db() -> Connection {
        let mut db = Connection::open_in_memory().unwrap();
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        tx.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        tx.commit().unwrap();
        ensure_schema(&db).unwrap();
        db
    }

    fn actor(agent_id: &str, org_id: &str, repo_root: &str) -> ActorContext {
        ActorContext {
            agent_id: agent_id.into(),
            org_id: org_id.into(),
            repo_root: repo_root.into(),
        }
    }

    #[test]
    fn swarm_board_creates_claims_and_prevents_double_claim_until_lease_expires() {
        let mut db = test_db();
        let a = actor("coder-a", "org_main", "/repos/t2e");
        let b = actor("coder-b", "org_main", "/repos/t2e");

        let board = create_board(&mut db, "board_1", &a, "Refactor Board", 100).unwrap();
        assert_eq!(board.title, "Refactor Board");
        let created_task =
            create_task(&mut db, &a, "board_1", "task_1", "Split bridge", 101).unwrap();
        assert_eq!(created_task.board_id, "board_1");

        let claimed_a = claim_task(&mut db, &a, "board_1", "task_1", 60, 102).unwrap();
        assert_eq!(claimed_a.status, TaskStatus::Claimed);
        assert_eq!(claimed_a.claimed_by.as_deref(), Some("coder-a"));
        assert_eq!(claimed_a.lease_until, Some(162));

        assert!(claim_task(&mut db, &b, "board_1", "task_1", 60, 120).is_err());

        let reclaimed_b = claim_task(&mut db, &b, "board_1", "task_1", 60, 162).unwrap();
        assert_eq!(reclaimed_b.claimed_by.as_deref(), Some("coder-b"));
        assert_eq!(reclaimed_b.lease_until, Some(222));
    }

    #[test]
    fn swarm_board_posts_mentions_and_filters_unread_for_target_agent() {
        let mut db = test_db();
        let coder = actor("coder", "org_main", "/repos/t2e");
        let reviewer = actor("reviewer", "org_main", "/repos/t2e");

        create_board(&mut db, "board_2", &coder, "Review Board", 100).unwrap();
        post_message(
            &mut db,
            &coder,
            "board_2",
            "msg_1",
            "Ready for check @reviewer",
            vec!["reviewer".into()],
            vec!["src/main.rs".into()],
            101,
        )
        .unwrap();
        post_message(
            &mut db,
            &coder,
            "board_2",
            "msg_2",
            "Note for @tester",
            vec!["tester".into()],
            vec![],
            102,
        )
        .unwrap();

        let unread = unread_mentions_for(&db, &reviewer, "board_2", "reviewer").unwrap();
        assert_eq!(unread.len(), 1);
        assert_eq!(unread[0].id, "msg_1");
        assert_eq!(unread[0].author, "coder");
        assert_eq!(unread[0].artifact_paths, vec!["src/main.rs"]);

        let acked = acknowledge_mentions(
            &mut db,
            &reviewer,
            "board_2",
            "reviewer",
            &["msg_1".into()],
            103,
        )
        .unwrap();
        assert_eq!(acked, 1);
        assert!(unread_mentions_for(&db, &reviewer, "board_2", "reviewer")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn swarm_board_rejects_cross_org_or_cross_repo_access() {
        let mut db = test_db();
        let owner = actor("coder", "org_a", "/repos/app_a");
        let other_org = actor("intruder", "org_b", "/repos/app_a");
        let other_repo = actor("neighbor", "org_a", "/repos/app_b");

        create_board(&mut db, "board_org", &owner, "Scoped Board", 100).unwrap();
        create_task(&mut db, &owner, "board_org", "task_1", "Scoped task", 101).unwrap();

        assert!(claim_task(&mut db, &other_org, "board_org", "task_1", 30, 102).is_err());
        assert!(claim_task(&mut db, &other_repo, "board_org", "task_1", 30, 102).is_err());
        assert!(post_message(
            &mut db,
            &other_org,
            "board_org",
            "msg_x",
            "Leak",
            vec![],
            vec![],
            103,
        )
        .is_err());
        assert!(unread_mentions_for(&db, &other_repo, "board_org", "coder").is_err());
    }

    #[test]
    fn swarm_board_completes_task_with_handoff_summary_and_releases_claim() {
        let mut db = test_db();
        let coder = actor("coder", "org_main", "/repos/t2e");

        create_board(&mut db, "board_3", &coder, "Handoff Board", 100).unwrap();
        create_task(&mut db, &coder, "board_3", "task_done", "Ship API", 101).unwrap();
        claim_task(&mut db, &coder, "board_3", "task_done", 60, 102).unwrap();

        let done = complete_task(
            &mut db,
            &coder,
            "board_3",
            "task_done",
            "Implemented and tested endpoint",
            vec!["src/api.rs".into(), "tests/api.rs".into()],
            105,
        )
        .unwrap();
        assert_eq!(done.status, TaskStatus::Done);
        assert!(done.claimed_by.is_none());
        assert!(done.lease_until.is_none());
        assert_eq!(
            done.summary.as_deref(),
            Some("Implemented and tested endpoint")
        );
        assert_eq!(done.artifacts, vec!["src/api.rs", "tests/api.rs"]);
    }

    #[test]
    fn swarm_board_enforces_outbound_and_in_flight_mention_quotas() {
        let mut db = test_db();
        let lead = actor("lead", "org_main", "/repos/t2e");
        create_board(&mut db, "board_q", &lead, "Quota Board", 100).unwrap();

        for i in 0..MAX_SENDER_TARGET_IN_FLIGHT {
            post_message(
                &mut db,
                &lead,
                "board_q",
                &format!("m_{i}"),
                "ping @worker-a",
                vec!["worker-a".into()],
                vec![],
                100 + i as i64,
            )
            .unwrap();
        }
        let blocked = post_message(
            &mut db,
            &lead,
            "board_q",
            "m_over_flight",
            "ping again",
            vec!["worker-a".into()],
            vec![],
            110,
        )
        .unwrap_err();
        assert!(blocked.contains("QuotaExceeded"), "{blocked}");

        let worker_a = actor("worker-a", "org_main", "/repos/t2e");
        acknowledge_mentions(
            &mut db,
            &worker_a,
            "board_q",
            "worker-a",
            &["m_0".into()],
            111,
        )
        .unwrap();
        post_message(
            &mut db,
            &lead,
            "board_q",
            "m_after_ack",
            "ping after ack",
            vec!["worker-a".into()],
            vec![],
            112,
        )
        .unwrap();

        for i in 5..MAX_ATTEMPT_OUTBOUND {
            post_message(
                &mut db,
                &lead,
                "board_q",
                &format!("m_fill_{i}"),
                "status update",
                vec![],
                vec![],
                200 + i as i64,
            )
            .unwrap();
        }
        let outbound_err = post_message(
            &mut db,
            &lead,
            "board_q",
            "m_over_32",
            "too many outbound",
            vec![],
            vec![],
            300,
        )
        .unwrap_err();
        assert!(outbound_err.contains("QuotaExceeded"), "{outbound_err}");
    }

    #[test]
    fn swarm_board_blocks_claiming_task_until_dependencies_are_done() {
        let db = test_db();
        let lead = actor("lead", "org_main", "/repos/t2e");
        let w = actor("worker-1", "org_main", "/repos/t2e");
        create_board_conn(&db, "board_dep", &lead, "Dep Board", 100).unwrap();
        create_task_with_deps(&db, &lead, "board_dep", "t1", "Schema", "", vec![], 101).unwrap();
        create_task_with_deps(
            &db,
            &lead,
            "board_dep",
            "t2",
            "Handlers",
            "Wire routes",
            vec!["t1".into()],
            102,
        )
        .unwrap();

        let err = claim_task_conn(&db, &w, "board_dep", "t2", DEFAULT_LEASE_SECS, 103).unwrap_err();
        assert!(err.contains("t1"), "{err}");

        claim_task_conn(&db, &w, "board_dep", "t1", DEFAULT_LEASE_SECS, 104).unwrap();
        complete_task_conn(&db, &w, "board_dep", "t1", "Done schema", vec![], 105).unwrap();
        let claimed_t2 =
            claim_task_conn(&db, &w, "board_dep", "t2", DEFAULT_LEASE_SECS, 106).unwrap();
        assert_eq!(claimed_t2.status, TaskStatus::Claimed);
    }

    #[test]
    fn swarm_board_renews_heartbeat_and_reports_team_status() {
        let db = test_db();
        let lead = actor("lead", "org_main", "/repos/t2e");
        let w = actor("worker-1", "org_main", "/repos/t2e");
        create_board_conn(&db, "board_st", &lead, "Team Status", 100).unwrap();
        configure_team_board(
            &db,
            &lead,
            "board_st",
            "proj_1",
            "lead",
            Some("bot_1"),
            Some("team/board_st"),
            Some("/tmp/team-board_st"),
            3,
            2,
            101,
        )
        .unwrap();
        upsert_member(
            &db,
            "board_st",
            "worker-1",
            Some("thread_w1"),
            "worker",
            None,
            1,
            "running",
            Some("bot/thread_w1"),
            Some("/tmp/wt-w1"),
            102,
        )
        .unwrap();
        create_task_with_deps(
            &db,
            &lead,
            "board_st",
            "t1",
            "Task 1",
            "Details",
            vec![],
            103,
        )
        .unwrap();
        claim_task_conn(&db, &w, "board_st", "t1", 60, 104).unwrap();
        let renewed = heartbeat_task(&db, &w, "board_st", "t1", DEFAULT_LEASE_SECS, 120).unwrap();
        assert_eq!(renewed.lease_until, Some(120 + DEFAULT_LEASE_SECS));

        let status = board_status(&db, &lead, "board_st", 130).unwrap();
        assert_eq!(status.state, "active");
        assert_eq!(status.staging_branch.as_deref(), Some("team/board_st"));
        assert_eq!(status.members.len(), 1);
        assert_eq!(status.tasks.len(), 1);
        assert_eq!(status.quotas.max_outbound, MAX_ATTEMPT_OUTBOUND);
        assert_eq!(
            status.quotas.max_in_flight_per_target,
            MAX_SENDER_TARGET_IN_FLIGHT
        );
    }
}
