use super::{rebuild, Result};
use crate::err;
use rusqlite::Transaction;

pub(super) fn flag(
    tx: &Transaction,
    child: &str,
    child_key: &str,
    parent: &str,
    parent_key: &str,
    flag: &str,
) -> Result<()> {
    tx.execute_batch(&format!(
        "ALTER TABLE {parent} ADD COLUMN {flag} INTEGER NOT NULL DEFAULT 0 CHECK({flag} IN (0,1));"
    ))
    .map_err(err)?;
    let old: i64 = tx
        .query_row(&format!("SELECT count(*) FROM {child}"), [], |row| {
            row.get(0)
        })
        .map_err(err)?;
    let transferred = tx.execute(
        &format!("UPDATE {parent} SET {flag}=1 WHERE {parent_key} IN (SELECT {child_key} FROM {child})"),
        [],
    ).map_err(err)?;
    if old != transferred as i64 {
        return Err(format!("{child}: {old} flags found, {transferred} copied."));
    }
    tx.execute_batch(&format!("DROP TABLE {child};"))
        .map_err(err)
}

pub(super) fn message_timestamps(tx: &Transaction) -> Result<()> {
    rebuild(
        tx,
        "messages",
        "(id INTEGER PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          role TEXT NOT NULL, body TEXT NOT NULL, rating TEXT NOT NULL DEFAULT '',
          feedback TEXT NOT NULL DEFAULT '', edit_version INTEGER NOT NULL DEFAULT 0,
          request TEXT, run TEXT, internal INTEGER NOT NULL DEFAULT 0 CHECK(internal IN (0,1)),
          inbox_alert INTEGER NOT NULL DEFAULT 0 CHECK(inbox_alert IN (0,1)),
          created_at INTEGER DEFAULT (unixepoch())) STRICT",
        &[
            ("id", "id"),
            ("thread", "thread"),
            ("role", "role"),
            ("body", "body"),
            ("rating", "rating"),
            ("feedback", "feedback"),
            ("edit_version", "edit_version"),
            ("request", "request"),
            ("run", "run"),
            ("internal", "internal"),
            ("inbox_alert", "inbox_alert"),
            ("created_at", "NULL"),
        ],
    )
}

pub(super) fn peer_reviewers(tx: &Transaction) -> Result<()> {
    let orphans: i64 = tx.query_row(
        "SELECT (SELECT count(*) FROM peer_review_order o WHERE NOT EXISTS(SELECT 1 FROM peer_reviews r WHERE r.request=o.request))
              + (SELECT count(*) FROM peer_review_pair p WHERE NOT EXISTS(SELECT 1 FROM peer_reviews r WHERE r.request=p.request))",
        [],
        |row| row.get(0),
    ).map_err(err)?;
    if orphans != 0 {
        return Err(format!("Peer reviewers: {orphans} rows have no review."));
    }
    tx.execute_batch(
        "ALTER TABLE peer_reviews ADD COLUMN first_reviewer TEXT NOT NULL DEFAULT 'claude';
         ALTER TABLE peer_reviews ADD COLUMN second_reviewer TEXT NOT NULL DEFAULT 'codex';
         UPDATE peer_reviews SET first_reviewer='codex',second_reviewer='claude'
            WHERE request IN (SELECT request FROM peer_review_order WHERE first_reviewer='codex');
         UPDATE peer_reviews AS r SET (first_reviewer,second_reviewer) =
            (SELECT first_reviewer,second_reviewer FROM peer_review_pair p WHERE p.request=r.request)
            WHERE r.request IN (SELECT request FROM peer_review_pair);
         DROP TABLE peer_review_pair;
         DROP TABLE peer_review_order;"
    ).map_err(err)
}
