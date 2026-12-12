use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

pub(crate) type Result<T> = std::result::Result<T, String>;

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

fn err(e: impl ToString) -> String {
    e.to_string()
}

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

pub(crate) fn ensure_schema(db: &Connection) -> Result<()> {
    db.execute_batch(SWARM_BOARD_SCHEMA).map_err(err)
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
}
