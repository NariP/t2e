use super::{delegation, error, Result};
use rusqlite::{params, Connection, TransactionBehavior};

pub const DEFAULT_HOURS: i64 = 6;

pub fn hours(preferences: &serde_json::Value) -> i64 {
    preferences["taskStaleHours"]
        .as_i64()
        .filter(|h| (1..=168).contains(h))
        .unwrap_or(DEFAULT_HOURS)
}

pub fn reason(hours: i64, language: crate::language::Language) -> String {
    language.text(
        format!("Closed as a stopped task after no progress for more than {hours} hours. Hand it over again if needed."),
        format!("{hours}시간 넘게 진행이 없어 멈춘 작업으로 정리했어요. 필요하면 다시 맡겨 주세요."),
    )
}

const LIVE: &str = "EXISTS(SELECT 1 FROM deliveries d WHERE d.thread_id=k.child_thread_id AND d.state='submitted')
    OR EXISTS(SELECT 1 FROM run_jobs j WHERE j.thread_id=k.child_thread_id AND j.state IN ('queued','running','waiting'))
    OR EXISTS(SELECT 1 FROM followups f WHERE f.thread_id=k.child_thread_id AND f.state IN ('ready','running','sending','held','awaiting_start'))
    OR EXISTS(SELECT 1 FROM thread_decisions q WHERE q.thread_id=k.child_thread_id AND q.state='pending')";
const MOVED: &str =
    "max(coalesce((SELECT updated_at FROM thread_activity WHERE thread_id=k.child_thread_id),0),
    coalesce((SELECT max(started) FROM run_jobs WHERE thread_id=k.child_thread_id),0),
    coalesce((SELECT max(at) FROM run_activities WHERE thread_id=k.child_thread_id),0))";

pub fn sweep(db: &mut Connection, now: i64, hours: i64) -> Result<Option<i64>> {
    let window = hours.clamp(1, 168) * 3600;
    let stale: Vec<(String, String)> = db
        .prepare(&format!(
            "SELECT k.child_thread_id AS child,k.request FROM tasks k WHERE k.state='ready' AND NOT({LIVE}) AND {MOVED}+?1<=?2"
        ))
        .map_err(error)?
        .query_map(params![window, now], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(error)?
        .collect::<rusqlite::Result<_>>()
        .map_err(error)?;
    let text = reason(hours, crate::language::Language::for_database(db));
    for (child, request) in stale {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(error)?;
        delegation::interrupt_in_tx(&tx, &child, &request, &text)?;
        let forced = delegation::set_state(
            &tx,
            delegation::TaskChange::FailStale {
                key: &request,
                at: now,
            },
        )?
        .len();
        if forced > 0 {
            tx.execute(
                "INSERT INTO messages(thread_id,role,body) SELECT parent_thread_id AS parent,'error',?2 FROM tasks WHERE request=?1",
                params![request, format!("failed\n{text}")],
            )
            .map_err(error)?;
        }
        tx.commit().map_err(error)?;
    }
    db.query_row(
        &format!("SELECT min({MOVED}+?1) FROM tasks k WHERE k.state='ready' AND NOT({LIVE})"),
        [window],
        |r| r.get(0),
    )
    .map_err(error)
}

#[cfg(test)]
#[path = "stale_tasks_tests.rs"]
mod tests;
