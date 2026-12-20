mod states;

use super::{rebuild, Result};
use crate::err;
use rusqlite::Transaction;

pub(super) fn deployment(tx: &Transaction) -> Result<()> {
    tables(tx, include_str!("strict/deployment.sql"))
}

pub(super) fn conversation(tx: &Transaction) -> Result<()> {
    for (table, old, new) in [
        ("conversation_mail", "closed", "closed_at"),
        ("saved_requests", "created", "created_at"),
        ("thread_activity", "updated", "updated_at"),
    ] {
        rename(tx, table, old, new)?;
    }
    require_no_rows(
        tx,
        "thread_activity.updated_at",
        "SELECT count(*) FROM thread_activity
         WHERE updated_at <> '' AND unixepoch(updated_at) IS NULL",
    )?;
    require_no_rows(
        tx,
        "live_decisions.thread",
        "SELECT count(*) FROM live_decisions l LEFT JOIN thread_decisions d ON d.id=l.decision
         WHERE l.thread IS NOT d.thread",
    )?;
    tx.execute_batch("DROP TRIGGER renderer_thread_created;")
        .map_err(err)?;
    tables(tx, include_str!("strict/conversation.sql"))?;
    // The table rebuild reinstalls the three original FTS synchronization triggers.
    tx.execute_batch(
        "INSERT INTO memories_fts(memories_fts) VALUES('rebuild');
         CREATE TRIGGER renderer_thread_created AFTER INSERT ON threads BEGIN
           INSERT INTO thread_activity(thread,updated_at) VALUES(new.id,unixepoch());
         END;",
    )
    .map_err(err)
}

pub(super) fn inbox(tx: &Transaction) -> Result<()> {
    tables(tx, include_str!("strict/inbox.sql"))
}

pub(super) fn jobs(tx: &Transaction) -> Result<()> {
    for (table, old, new) in [
        ("creative_jobs", "created", "created_at"),
        ("run_lessons", "updated", "updated_at"),
        ("task_envelopes", "updated", "updated_at"),
        ("tickets", "created", "created_at"),
        ("workflow_runs", "updated", "updated_at"),
    ] {
        rename(tx, table, old, new)?;
    }
    // The runner has foreign keys off during rebuilds, including this existing cascade.
    tx.execute_batch(
        "DELETE FROM project_folder_cards
         WHERE token IN (
             SELECT approval.token FROM tool_approvals approval
             WHERE NOT EXISTS(SELECT 1 FROM threads WHERE id=approval.thread)
         );",
    )
    .map_err(err)?;
    for table in ["tickets", "tool_approvals", "workflow_runs"] {
        tx.execute_batch(&format!(
            "DELETE FROM {table} WHERE NOT EXISTS(SELECT 1 FROM threads WHERE id={table}.thread)"
        ))
        .map_err(err)?;
    }
    clear_missing_thread(tx, "routine_runs", "thread")?;
    tables(tx, include_str!("strict/jobs.sql"))?;
    tx.execute_batch(
        "CREATE INDEX routine_runs_thread ON routine_runs(thread);
         CREATE INDEX workflow_runs_thread ON workflow_runs(thread);",
    )
    .map_err(err)
}

pub(super) fn usage(tx: &Transaction) -> Result<()> {
    tables(tx, include_str!("strict/usage.sql"))
}

pub(super) fn bot(tx: &Transaction) -> Result<()> {
    rename(tx, "bot_log", "created", "created_at")?;
    rename(tx, "bot_log", "updated", "updated_at")?;
    tables(tx, include_str!("strict/bot.sql"))
}

pub(super) fn workspace(tx: &Transaction) -> Result<()> {
    for table in ["addon_drafts", "chat_previews", "connector_drafts"] {
        rename(tx, table, "created", "created_at")?;
    }
    clear_missing_thread(tx, "swarm_members", "thread_id")?;
    // The pre-STRICT lead column is NOT NULL. Convert dangling IDs and the
    // empty sentinel in its SELECT mapping while copying to the nullable column.
    tables(tx, include_str!("strict/workspace.sql"))?;
    tx.execute_batch("CREATE INDEX swarm_members_thread ON swarm_members(thread_id);")
        .map_err(err)
}

fn rename(tx: &Transaction, table: &str, old: &str, new: &str) -> Result<()> {
    tx.execute_batch(&format!("ALTER TABLE {table} RENAME COLUMN {old} TO {new}"))
        .map_err(err)
}

fn require_no_rows(tx: &Transaction, column: &str, count_sql: &str) -> Result<()> {
    let count: i64 = tx.query_row(count_sql, [], |row| row.get(0)).map_err(err)?;
    if count != 0 {
        return Err(format!("{column}: {count} row(s) cannot be migrated."));
    }
    Ok(())
}

fn clear_missing_thread(tx: &Transaction, table: &str, column: &str) -> Result<()> {
    tx.execute_batch(&format!(
        "UPDATE {table} SET {column}=NULL WHERE {column} IS NOT NULL
         AND NOT EXISTS(SELECT 1 FROM threads WHERE id={table}.{column})"
    ))
    .map_err(err)
}

fn tables(tx: &Transaction, definitions: &str) -> Result<()> {
    for statement in definitions.trim().split_terminator(';') {
        let statement = statement
            .trim()
            .strip_prefix("CREATE TABLE ")
            .ok_or_else(|| {
                "Expected a CREATE TABLE statement in the strict migration.".to_owned()
            })?;
        let (table, definition) = statement
            .split_once(' ')
            .ok_or_else(|| "Missing table definition in the strict migration.".to_owned())?;
        states::check_rows(tx, table, definition)?;
        copy_table(tx, table, definition).map_err(|cause| format!("{table}: {cause}"))?;
    }
    Ok(())
}

// Pre-array releases saved a single organization ID as plain text. Preserve its
// scope as a one-item list, and leave malformed content to fail the JSON CHECK.
const REMOTE_ORG: &str = "CASE WHEN length(org) BETWEEN 1 AND 120
    AND org NOT GLOB '*[^A-Za-z0-9_-]*' AND NOT json_valid(org)
    THEN json_array(org) ELSE org END";

fn copy_table(tx: &Transaction, table: &str, definition: &str) -> Result<()> {
    let mut query = tx
        .prepare("SELECT name FROM pragma_table_xinfo(?) WHERE hidden=0 ORDER BY cid")
        .map_err(err)?;
    let columns: Vec<String> = query
        .query_map([table], |row| row.get(0))
        .map_err(err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(err)?;
    let mut mapping: Vec<_> = columns
        .iter()
        .filter_map(|column| {
            let expr = match (table, column.as_str()) {
                ("live_decisions", "thread") => return None,
                ("thread_activity", "updated_at") => "unixepoch(updated_at)",
                ("swarm_boards", "lead_thread") => {
                    "CASE WHEN lead_thread <> '' AND EXISTS(SELECT 1 FROM threads WHERE id=swarm_boards.lead_thread)
                     THEN lead_thread END"
                }
                ("remote_codes" | "remote_devices", "org") => REMOTE_ORG,
                _ => column,
            };
            Some((column.as_str(), expr))
        })
        .collect();
    // A rowid alias is already copied through its INTEGER PRIMARY KEY column.
    if !definition.ends_with("WITHOUT ROWID") {
        let own_rowid: bool = tx.query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE pk=1 AND type='INTEGER')
                 OR EXISTS(SELECT 1 FROM pragma_index_list(?1) WHERE origin='pk')",
            [table],
            |row| row.get(0),
        ).map_err(err)?;
        if own_rowid {
            mapping.insert(0, ("rowid", "rowid"));
        }
    }
    rebuild(tx, table, definition, &mapping)
}
