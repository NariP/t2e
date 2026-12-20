use super::Result;
use rusqlite::Transaction;

/// Read the constraints in this version's fixed DDL so retries report how many existing rows
/// would fail. A new application state must always ship with a new migration.
pub(super) fn check_rows(tx: &Transaction, table: &str, definition: &str) -> Result<()> {
    let states = SQL_STATE_DOMAINS
        .iter()
        .filter(|(owner, _, _)| *owner == table)
        .map(|(_, column, values)| (*column, Some(*values)))
        .chain(other_states(table).iter().map(|&column| (column, None)));
    for (column, domain) in states {
        if let Some(values) = check_values(definition, column) {
            if let Some(domain) = domain {
                let mut actual = names_from_check(values).collect::<Vec<_>>();
                let mut expected = domain.to_vec();
                actual.sort_unstable();
                expected.sort_unstable();
                if actual != expected {
                    return Err(format!(
                        "The frozen state values for {table}.{column} do not match its CHECK."
                    ));
                }
            }
            super::require_no_rows(
                tx,
                &format!("{table}.{column}"),
                &format!("SELECT count(*) FROM {table} WHERE {column} NOT IN ({values})"),
            )?;
        }
    }
    Ok(())
}

fn check_values<'a>(definition: &'a str, column: &str) -> Option<&'a str> {
    definition
        .split_once(&format!("CHECK({column} IN ("))?
        .1
        .split_once(')')
        .map(|(values, _)| values)
}

fn names_from_check(values: &str) -> impl Iterator<Item = &str> {
    values
        .split(',')
        .map(|value| value.trim().trim_matches('\''))
}

fn other_states(table: &str) -> &'static [&'static str] {
    match table {
        "run_jobs" | "run_origins" | "workflow_runs" => &["state"],
        "run_lessons" | "swarm_tasks" => &["status"],
        _ => &[],
    }
}

// These domains belong to the frozen STRICT migrations. The state changes are written
// by SQLite transitions. Changing a domain in the application requires a later migration.
macro_rules! states {
    ($($name:ident ($table:ident.$column:ident) { $($variant:ident = $value:literal),+ })+) => {
        $(
            #[derive(Clone, Copy)]
            enum $name { $($variant),+ }
            impl $name {
                const fn name(self) -> &'static str {
                    match self { $(Self::$variant => $value),+ }
                }
            }
        )+

        const SQL_STATE_DOMAINS: &[(&str, &str, &[&str])] = &[
            $((stringify!($table), stringify!($column), &[$($name::$variant.name()),+])),+
        ];
    };
}

states! {
    AddonDraftsState (addon_drafts.state) {
        Draft = "draft", Discarded = "discarded", Saved = "saved"
    }
    BackgroundCommandsState (background_commands.state) {
        Queued = "queued", Starting = "starting", Running = "running",
        Cancelled = "cancelled", Complete = "complete", Failed = "failed",
        Interrupted = "interrupted"
    }
    BotAutoPhase (bot_auto.phase) {
        Design = "design", Review = "review", Build = "build"
    }
    BotAutoState (bot_auto.state) {
        Ready = "ready", Gated = "gated", Stopped = "stopped",
        Blocked = "blocked", Running = "running", Waiting = "waiting",
        Done = "done", Uncertain = "uncertain"
    }
    BotDesignReviewsState (bot_design_reviews.state) {
        Checking = "checking", Fixing = "fixing", Passed = "passed",
        Decide = "decide", Unclear = "unclear"
    }
    BotProposalsState (bot_proposals.state) {
        Pending = "pending", Dismissed = "dismissed", Approved = "approved"
    }
    BotReceiptsStatus (bot_receipts.status) {
        Waiting = "waiting", Done = "done", Failed = "failed",
        Cancelled = "cancelled"
    }
    BotReportSummariesState (bot_report_summaries.state) {
        Pending = "pending", Done = "done", Listed = "listed"
    }
    ClientRequestsState (client_requests.state) {
        Pending = "pending", Accepted = "accepted", Answered = "answered"
    }
    ConnectorDraftsState (connector_drafts.state) {
        Draft = "draft", Discarded = "discarded", Registered = "registered"
    }
    ConversationMailState (conversation_mail.state) {
        Queued = "queued", Done = "done", Cancelled = "cancelled",
        Failed = "failed"
    }
    CreativeJobsState (creative_jobs.state) {
        Draft = "draft", Queued = "queued", Submitting = "submitting",
        Saving = "saving", Polling = "polling", Done = "done",
        Failed = "failed", Blocked = "blocked", Uncertain = "uncertain",
        Cancelled = "cancelled"
    }
    CreativeSeenState (creative_seen.state) {
        Failed = "failed", Uncertain = "uncertain", Blocked = "blocked"
    }
    DeliveriesState (deliveries.state) {
        Submitted = "submitted", Uncertain = "uncertain", Done = "done",
        Failed = "failed"
    }
    FollowupsState (followups.state) {
        Ready = "ready", Sending = "sending", Running = "running",
        Held = "held", Failed = "failed", AwaitingStart = "awaiting_start"
    }
    InboxRepliesPhase (inbox_replies.phase) {
        Draft = "draft", Attempted = "attempted", Sent = "sent",
        Unconfirmed = "unconfirmed"
    }
    OpenThreadsStatus (open_threads.status) {
        Open = "open", Resolved = "resolved"
    }
    ProjectWorktreesState (project_worktrees.state) {
        Active = "active", Source = "source", Removing = "removing"
    }
    RoutineRunsStatus (routine_runs.status) {
        Ready = "ready", Cancelled = "cancelled", Rejected = "rejected",
        Skipped = "skipped", Submitted = "submitted", Waiting = "waiting",
        Succeeded = "succeeded", Failed = "failed", Uncertain = "uncertain",
        SkippedPrecheck = "skipped_precheck"
    }
    SwarmBoardsState (swarm_boards.state) {
        Active = "active", Done = "done"
    }
    SwarmMembersState (swarm_members.state) {
        Idle = "idle", Active = "active", Running = "running",
        Stopped = "stopped", Interrupted = "interrupted", Failed = "failed"
    }
    TasksState (tasks.state) {
        Ready = "ready", Uncertain = "uncertain", Failed = "failed",
        Cancelled = "cancelled", Done = "done", Archived = "archived"
    }
    ThreadDecisionsState (thread_decisions.state) {
        Pending = "pending", Answered = "answered", Denied = "denied",
        Cancelled = "cancelled", Expired = "expired", Filled = "filled",
        Changed = "changed"
    }
    TicketsState (tickets.state) {
        Pending = "pending", Expired = "expired", Failed = "failed",
        Running = "running", Done = "done", Cancelled = "cancelled"
    }
    TodayDialoguesStatus (today_dialogues.status) {
        Started = "started", Done = "done", Failed = "failed"
    }
    TodayProposalsState (today_proposals.state) {
        Pending = "pending", Saved = "saved", Dismissed = "dismissed"
    }
    WaitGroupItemsState (wait_group_items.state) {
        Pending = "pending", Done = "done", Failed = "failed"
    }
}

#[cfg(test)]
#[test]
fn s3c_state_enums_match_the_schema_checks() {
    use crate::jobs::swarm_board::TaskStatus;
    use crate::workspace::bridge::run_report::LessonStatus;
    use crate::workspace::tools::workflows::state::Status;
    use agent_kit_task_queue::State;

    let schema = include_str!("../../../../schema.sql");
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch(schema).unwrap();

    let mut bindings = SQL_STATE_DOMAINS
        .iter()
        .map(|&(table, column, values)| {
            (
                table,
                column,
                values
                    .iter()
                    .copied()
                    .map(str::to_owned)
                    .collect::<Vec<_>>(),
            )
        })
        .collect::<Vec<_>>();
    let job_states = [
        State::Queued,
        State::Running,
        State::Waiting,
        State::Succeeded,
        State::Failed,
        State::Uncertain,
        State::Cancelled,
    ]
    .map(|state| {
        serde_json::to_value(state)
            .unwrap()
            .as_str()
            .unwrap()
            .to_owned()
    });
    bindings.extend([
        ("run_jobs", "state", job_states.to_vec()),
        ("run_origins", "state", job_states.to_vec()),
        (
            "run_lessons",
            "status",
            LessonStatus::ALL
                .map(|state| state.as_str().to_owned())
                .to_vec(),
        ),
        (
            "swarm_tasks",
            "status",
            [TaskStatus::Open, TaskStatus::Claimed, TaskStatus::Done]
                .map(|state| {
                    serde_json::to_value(state)
                        .unwrap()
                        .as_str()
                        .unwrap()
                        .to_owned()
                })
                .to_vec(),
        ),
        (
            "workflow_runs",
            "state",
            [
                Status::Running,
                Status::Check,
                Status::Ask,
                Status::Approval,
                Status::Failed,
                Status::Uncertain,
                Status::Stopped,
                Status::Done,
            ]
            .map(|state| state.name().to_owned())
            .to_vec(),
        ),
    ]);

    for (table, column, values) in bindings {
        let column = if column == "status" { "state" } else { column };
        let definition: String = db
            .query_row(
                "SELECT sql FROM sqlite_schema WHERE name=?",
                [table],
                |row| row.get(0),
            )
            .unwrap();
        let mut expected = values;
        expected.sort_unstable();
        let check = check_values(&definition, column)
            .unwrap_or_else(|| panic!("Missing CHECK for {table}.{column}"));
        let mut actual = names_from_check(check).collect::<Vec<_>>();
        actual.sort_unstable();
        assert_eq!(actual, expected, "{table}.{column}");
    }
    for (table, column) in [("bot_receipts", "phase"), ("routine_runs", "cause")] {
        let definition: String = db
            .query_row(
                "SELECT sql FROM sqlite_schema WHERE name=?",
                [table],
                |row| row.get(0),
            )
            .unwrap();
        assert!(
            check_values(&definition, column).is_none(),
            "{table}.{column}"
        );
    }
}
