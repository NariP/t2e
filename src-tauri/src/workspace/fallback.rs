use super::{error, followups, Result, Turn};
use crate::{onboarding::RunnerId, workspace::Options};
use rusqlite::{params, Connection, OptionalExtension};
pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS runner_switches(source TEXT PRIMARY KEY,target TEXT NOT NULL UNIQUE,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,root TEXT NOT NULL);";
pub fn root(db: &Connection, id: &str, key: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT root FROM runner_switches WHERE thread=? AND target=?",
        params![id, key],
        |r| r.get(0),
    )
    .optional()
    .map_err(error)
}
pub fn target(db: &Connection, id: &str, key: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT target FROM runner_switches WHERE thread=? AND source=?",
        params![id, key],
        |r| r.get(0),
    )
    .optional()
    .map_err(error)
}
pub fn plan(
    db: &Connection,
    turn: &Turn,
    original: &str,
    options: &Options,
) -> Result<Option<String>> {
    let (runner, name) = match options.runner {
        RunnerId::Claude => (RunnerId::Codex, "Codex"),
        RunnerId::Codex => (RunnerId::Claude, "Claude"),
        RunnerId::Gemini => return Ok(None),
    };
    if root(db, &turn.id, &turn.request)?.is_some() {
        return Ok(None);
    }
    let next = Options {
        attachments: options.attachments.clone(),
        runner,
        model: String::new(),
        effort: None,
    };
    let row = followups::add(db, &turn.id, &turn.text, next)?;
    let new: String = db
        .query_row(
            "SELECT request FROM followups WHERE id=?",
            [row["id"].as_i64()],
            |r| r.get(0),
        )
        .map_err(error)?;
    db.execute(
        "INSERT INTO runner_switches(source,target,thread,root) VALUES(?,?,?,?)",
        params![turn.request, new, turn.id, original],
    )
    .map_err(error)?;
    Ok(Some(format!(
        "Subscription limit reached. Continuing this conversation with {name}."
    )))
}

pub fn continue_if_needed(
    db: &mut Connection,
    source: &Turn,
    result: Result<()>,
    dispatch: impl FnOnce(&mut Connection, &Turn, Options) -> Result<()>,
) -> Result<()> {
    if result
        .as_ref()
        .err()
        .is_none_or(|e| e != crate::workspace::USAGE_LIMIT)
    {
        return result;
    }
    let Some(next) = target(db, &source.id, &source.request)? else {
        return result;
    };
    let Some(item) = followups::claim_selected(db, &source.id, &next)? else {
        return result;
    };
    let turn = Turn {
        id: source.id.clone(),
        request: item.request.clone(),
        text: item.text.clone(),
    };
    let outcome = dispatch(db, &turn, item.options.clone());
    followups::finish(
        db,
        &item,
        outcome.as_ref().map(|_| ()).map_err(String::as_str),
    )?;
    outcome
}
