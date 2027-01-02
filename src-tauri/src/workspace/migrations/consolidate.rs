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

pub(super) fn usage_event_keys(tx: &Transaction) -> Result<()> {
    for child in ["usage_details", "usage_log_meta"] {
        let orphans: i64 = tx.query_row(
            &format!("SELECT count(*) FROM {child} c WHERE NOT EXISTS (
                SELECT 1 FROM usage_events u WHERE (u.provider,u.source,u.event)=(c.provider,c.source,c.event))"),
            [],
            |row| row.get(0),
        ).map_err(err)?;
        if orphans != 0 {
            return Err(format!("{child}: {orphans} rows have no usage event."));
        }
    }
    rebuild(
        tx,
        "usage_events",
        "(id INTEGER PRIMARY KEY, provider TEXT NOT NULL, source TEXT NOT NULL, event TEXT NOT NULL,
          session TEXT NOT NULL, model TEXT NOT NULL, at INTEGER NOT NULL, tokens INTEGER NOT NULL,
          usd REAL, UNIQUE(provider,source,event)) STRICT",
        &[
            ("provider", "provider"), ("source", "source"), ("event", "event"),
            ("session", "session"), ("model", "model"), ("at", "at"), ("tokens", "tokens"), ("usd", "usd"),
        ],
    )?;
    rebuild(
        tx,
        "usage_details",
        "(event_id INTEGER PRIMARY KEY REFERENCES usage_events(id) ON DELETE CASCADE,
          turn INTEGER NOT NULL, from_log INTEGER NOT NULL CHECK(from_log IN (0,1)),
          input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
          cache_read_tokens INTEGER NOT NULL, cache_write_tokens INTEGER NOT NULL) STRICT",
        &[
            ("event_id", "(SELECT u.id FROM usage_events u WHERE (u.provider,u.source,u.event)=(usage_details.provider,usage_details.source,usage_details.event))"),
            ("turn", "turn"), ("from_log", "from_log"), ("input_tokens", "input_tokens"),
            ("output_tokens", "output_tokens"), ("cache_read_tokens", "cache_read_tokens"), ("cache_write_tokens", "cache_write_tokens"),
        ],
    )?;
    rebuild(
        tx,
        "usage_log_meta",
        "(event_id INTEGER PRIMARY KEY REFERENCES usage_events(id) ON DELETE CASCADE,
          profile TEXT NOT NULL, hour INTEGER NOT NULL, long_context INTEGER NOT NULL CHECK(long_context IN (0,1))) STRICT",
        &[
            ("event_id", "(SELECT u.id FROM usage_events u WHERE (u.provider,u.source,u.event)=(usage_log_meta.provider,usage_log_meta.source,usage_log_meta.event))"),
            ("profile", "profile"), ("hour", "hour"), ("long_context", "long_context"),
        ],
    )?;
    tx.execute_batch("CREATE INDEX usage_source_session ON usage_events(source,session);")
        .map_err(err)
}

pub(super) fn restart_resume_timestamps(tx: &Transaction) -> Result<()> {
    rebuild(
        tx,
        "restart_resumes",
        "(request TEXT PRIMARY KEY, created_at INTEGER NOT NULL DEFAULT (unixepoch())) STRICT",
        &[("request", "request")],
    )?;
    tx.execute_batch("CREATE INDEX restart_resumes_created ON restart_resumes(created_at);")
        .map_err(err)
}
