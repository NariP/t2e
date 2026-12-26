use super::{
    shortcuts::{self, Opened},
    Decision, Work,
};
use crate::{
    agent_desktop::Held,
    language::Language,
    profile::ProfileRoot,
    workspace::{
        model::{self, Mutation, Query, Turn, OVERLAY_SPACE},
        Options,
    },
};
use agent_kit_task_queue::State;
use rusqlite::Connection;
use serde_json::Value;

const TIER: &str = "light";

fn chosen(root: &ProfileRoot) -> Options {
    Options::builtin(crate::onboarding::RunnerId::Claude).with_tier(&root.0, TIER)
}

fn taken_over(root: &ProfileRoot, runner: crate::onboarding::RunnerId) -> Options {
    Options::builtin(runner).apply_tier_for_current_runner(&root.0, TIER)
}

pub(super) fn prepare(
    root: &ProfileRoot,
    session: Option<&str>,
    text: &str,
) -> Result<(Turn, Options), String> {
    let language = Language::read(&root.0);
    let text = text.trim();
    if text.is_empty() || text.len() > 64000 {
        return Err(language
            .text(
                "Check the request you want to send.",
                "보낼 요청을 확인해 주세요.",
            )
            .into());
    }
    let mut db = model::database(&root.0)?;
    let id = if let Some(session) = session {
        visible(&db, session)?;
        session.to_owned()
    } else {
        let title = text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(70)
            .collect();
        model::mutate(
            &mut db,
            Mutation::NewThread {
                space: OVERLAY_SPACE.into(),
                title,
            },
        )?["id"]
            .as_str()
            .ok_or(language.text(
                "Couldn't start a Tii Overlay session.",
                "티이 오버레이 세션을 만들지 못했어요.",
            ))?
            .to_owned()
    };
    let turn = Turn {
        id,
        request: uuid::Uuid::new_v4().to_string(),
        text: text.into(),
    };
    let options =
        model::fallback::continuing(&db, &turn, chosen(root), &|runner| taken_over(root, runner))?;
    Ok((turn, options))
}

pub(super) fn visible(db: &Connection, session: &str) -> Result<(), String> {
    let threads = model::query(
        db,
        Query::Threads {
            space: OVERLAY_SPACE.into(),
            search: String::new(),
            archived: false,
        },
    )?;
    if threads
        .as_array()
        .is_some_and(|rows| rows.iter().any(|row| row["id"] == session))
    {
        Ok(())
    } else {
        Err(Language::for_database(db)
            .text(
                "Couldn't find the Tii Overlay session.",
                "티이 오버레이 세션을 찾지 못했어요.",
            )
            .into())
    }
}

pub(super) fn archive(root: &ProfileRoot, session: &str) -> Result<(), String> {
    let mut db = model::database(&root.0)?;
    visible(&db, session)?;
    model::mutate(
        &mut db,
        Mutation::ArchiveThread {
            id: session.into(),
            archived: true,
        },
    )?;
    Ok(())
}

pub(super) fn queue(root: &ProfileRoot, turn: Turn, options: Options) -> Result<Work, String> {
    let mut db = model::database(&root.0)?;
    visible(&db, &turn.id)?;
    let row = model::mutate(
        &mut db,
        Mutation::QueueMessage {
            id: turn.id.clone(),
            text: turn.text,
            options,
        },
    )?;
    let language = Language::read(&root.0);
    let id = row["id"].as_i64().ok_or(language.text(
        "Couldn't save the follow-up request.",
        "후속 요청을 저장하지 못했어요.",
    ))?;
    let queued = model::query(
        &db,
        Query::Followups {
            id: turn.id.clone(),
        },
    )?;
    let request = queued
        .as_array()
        .into_iter()
        .flatten()
        .find(|row| row["id"].as_i64() == Some(id))
        .and_then(|row| row["request"].as_str())
        .ok_or(language.text(
            "Couldn't find the follow-up request.",
            "후속 요청을 찾지 못했어요.",
        ))?;
    crate::workspace::bridge::steer(&root.0, &db, &turn.id, id)?;
    Ok(Work {
        session_id: turn.id,
        request: request.into(),
    })
}

pub(super) fn open_remembered(
    root: &ProfileRoot,
    turn: &Turn,
    now: i64,
    act: &dyn Fn(&Value) -> Result<Value, String>,
) -> Result<Option<Opened>, String> {
    let db = model::database(&root.0)?;
    let Some(opened) = shortcuts::recall(&db, &turn.text)? else {
        return Ok(None);
    };
    let result = act(&opened.call());
    let is_held = Held::by(&result).is_some();
    if is_held || !result.is_ok_and(|done| done["ok"] == true) {
        shortcuts::forget(&db, Some(&turn.text))?;
        return Ok(None);
    }
    shortcuts::used(&db, &turn.text, now)?;
    Ok(Some(opened))
}

pub(crate) fn latest_requests(db: &Connection, session: &str) -> Result<Vec<String>, String> {
    db.prepare(
        "SELECT body FROM messages WHERE thread_id=? AND role='user' AND internal=0 ORDER BY id DESC LIMIT 3",
    )
    .and_then(|mut query| query.query_map([session], |row| row.get(0))?.collect())
    .map_err(crate::err)
}

pub(super) enum Done<'a> {
    Opened(&'a str),
    Waiting(&'a str),
    Sent { to: &'a str, body: &'a str },
}

impl Done<'_> {
    pub(super) fn said(&self, language: Language) -> String {
        match self {
            Self::Opened(name) => {
                language.text(format!("Opened: {name}"), format!("바로 열었어요: {name}"))
            }
            Self::Waiting(name) => language.text(
                format!("Waiting for the run button: {name}"),
                format!("실행 버튼을 기다리고 있어요: {name}"),
            ),
            Self::Sent { to, body } => language.text(
                format!("Sent to {to}: {body}"),
                format!("{to}에게 보냈어요: {body}"),
            ),
        }
    }
}

pub(super) fn note_done(root: &ProfileRoot, session: &str, done: &Done) -> Result<(), String> {
    let db = &model::database(&root.0)?;
    let said = done.said(Language::read(&root.0));
    crate::workspace::messages::append_assistant(db, session, &said).map_err(crate::err)?;
    model::history::mark(db, session)
}

pub(super) fn record_waiting(root: &ProfileRoot, turn: &Turn, name: &str) -> Result<(), String> {
    exchange(root, turn, &Done::Waiting(name))
}

pub(super) fn record(root: &ProfileRoot, turn: &Turn, opened: &Opened) -> Result<(), String> {
    exchange(root, turn, &Done::Opened(&opened.label()))
}

fn exchange(root: &ProfileRoot, turn: &Turn, done: &Done) -> Result<(), String> {
    let mut db = model::database(&root.0)?;
    model::mutate(
        &mut db,
        Mutation::LocalExchange {
            id: turn.id.clone(),
            text: turn.text.clone(),
            answer: done.said(Language::read(&root.0)),
        },
    )?;
    model::history::mark(&db, &turn.id)
}

pub(super) fn replay(
    root: &ProfileRoot,
    turn: &Turn,
    options: &Options,
    now: i64,
    act: &dyn Fn(&Value) -> Result<Value, String>,
) -> Result<bool, String> {
    let Some(opened) = open_remembered(root, turn, now, act)? else {
        return Ok(false);
    };
    crate::jobs::with_options(&root.0, turn, options, false, || {
        record(root, turn, &opened)
    })?;
    Ok(true)
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Follow {
    Waiting,
    Taken,
    Lost,
}

pub(super) fn follow(db: &Connection, next: &Work) -> Result<Follow, String> {
    use rusqlite::OptionalExtension;
    if crate::jobs::desktop_run(db, &next.request)?.is_some() {
        return Ok(Follow::Waiting);
    }
    let state: Option<String> = db
        .query_row(
            "SELECT state FROM followups WHERE thread_id=? AND request=?",
            rusqlite::params![next.session_id, next.request],
            |row| row.get(0),
        )
        .optional()
        .map_err(crate::err)?;
    Ok(match state.as_deref() {
        None => Follow::Taken,
        Some("failed") => Follow::Lost,
        Some(_) => Follow::Waiting,
    })
}

pub(super) fn decision_from(row: &Value) -> Option<Decision> {
    if row["state"] != "pending" || !matches!(row["kind"].as_str(), Some("approval" | "question")) {
        return None;
    }
    Some(Decision {
        id: row["id"].as_str()?.into(),
        kind: row["kind"].as_str()?.into(),
        prompt: decision_prompt(row)?,
        choices: serde_json::from_value(row["choices"].clone()).ok()?,
        questions: row["questions"].as_array().cloned().unwrap_or_default(),
    })
}

fn decision_prompt(row: &Value) -> Option<String> {
    let mut prompt = row["prompt"].as_str()?.to_owned();
    let card = &row["options"]["presentation"];
    for key in ["task", "description"] {
        if let Some(value) = card[key].as_str().filter(|value| !value.is_empty()) {
            prompt.push('\n');
            prompt.push_str(value);
        }
    }
    for (group, field) in [
        ("targets", "value"),
        ("blocks", "body"),
        ("steps", "target"),
    ] {
        for detail in card[group].as_array().into_iter().flatten() {
            if let (Some(label), Some(value)) = (
                detail["label"]
                    .as_str()
                    .or_else(|| detail["summary"].as_str()),
                detail[field].as_str(),
            ) {
                prompt.push_str(&format!("\n{label}: {value}"));
                if let Some(caution) = detail["caution"].as_str() {
                    prompt.push_str(&format!("\n{caution}"));
                }
            }
        }
    }
    Some(prompt)
}

pub(super) fn pending(db: &Connection, work: &Work) -> Result<Option<Decision>, String> {
    Ok(model::decisions::pending(db, None, Some(&work.session_id))?
        .as_array()
        .and_then(|rows| rows.iter().find_map(decision_from)))
}

pub(super) fn decide(
    root: &ProfileRoot,
    work: &Work,
    id: &str,
    answer: String,
) -> Result<(), String> {
    let language = Language::read(&root.0);
    let mut db = model::database(&root.0)?;
    visible(&db, &work.session_id)?;
    let current = pending(&db, work)?
        .filter(|row| row.id == id)
        .ok_or(language.text(
            "This isn't the decision being shown now.",
            "현재 표시 중인 결정이 아니에요.",
        ))?;
    if current.kind == "approval" && !matches!(answer.as_str(), "approve" | "deny") {
        return Err(language
            .text("Choose Approve or Deny.", "승인 또는 거절을 선택해 주세요.")
            .into());
    }
    model::mutate(
        &mut db,
        Mutation::AnswerDecision {
            thread: work.session_id.clone(),
            id: id.into(),
            answer,
        },
    )?;
    crate::jobs::notify_wakes(&root.0);
    Ok(())
}

pub(super) fn unfinished(language: Language) -> &'static str {
    language.text(
        "The request did not finish. Send it again.",
        "요청을 끝내지 못했어요. 다시 보내 주세요.",
    )
}

pub(super) fn explained(root: &ProfileRoot, text: String) -> String {
    let en = match text.as_str() {
        crate::jobs::interruption::REASON => {
            "The run was interrupted. Check what was already done."
        }
        _ => return text,
    };
    Language::read(&root.0).text(en, &text).to_owned()
}

fn continued_request(db: &Connection, work: &Work) -> Result<String, String> {
    let mut request = work.request.clone();
    for _ in 0..8 {
        match model::fallback::target(db, &work.session_id, &request)? {
            Some(next) => request = next,
            None => break,
        }
    }
    Ok(request)
}

pub(super) fn run_state(db: &Connection, work: &Work) -> Result<(String, Option<String>), String> {
    let request = continued_request(db, work)?;
    let Some(job) =
        crate::jobs::desktop_run(db, &request)?.filter(|job| job.scope == work.session_id)
    else {
        return Ok(("running".into(), None));
    };
    let status = match job.state {
        State::Succeeded => "done",
        State::Failed | State::Uncertain | State::Cancelled => "error",
        State::Waiting => "waiting",
        State::Queued => "queued",
        State::Running => "running",
    };
    let mut detail = job.result.as_ref().and_then(|result| {
        result["summary"]
            .as_str()
            .or_else(|| result["message"].as_str())
            .map(shown_detail)
    });
    let was_interrupted = job
        .result
        .as_ref()
        .is_some_and(|result| result["reason"] == "execution_interrupted");
    if detail.is_none() && status == "error" {
        detail = Some(if was_interrupted {
            crate::jobs::interruption::REASON.into()
        } else {
            failure_reason(db, &work.session_id, &request)?
                .unwrap_or_else(|| unfinished(Language::for_database(db)).into())
        });
    }
    if detail.is_none() && status == "done" {
        let messages = model::query(
            db,
            Query::Messages {
                id: work.session_id.clone(),
                before: None,
            },
        )?;
        detail = messages
            .as_array()
            .into_iter()
            .flatten()
            .rev()
            .find_map(|row| {
                if row["role"] == "assistant" && row["internal"] != true {
                    row["text"].as_str().map(shown_detail)
                } else {
                    None
                }
            });
    }
    if detail.is_none() && status == "running" {
        let progress = model::query(
            db,
            Query::Activities {
                id: work.session_id.clone(),
            },
        )?;
        detail = progress
            .as_array()
            .into_iter()
            .flatten()
            .rev()
            .find_map(|row| {
                if row["request"] == request {
                    row["text"].as_str().map(shown_detail)
                } else {
                    None
                }
            });
    }
    Ok((status.into(), detail))
}

fn failure_reason(db: &Connection, session: &str, request: &str) -> Result<Option<String>, String> {
    use rusqlite::OptionalExtension;
    db.query_row(
        "SELECT body FROM messages WHERE thread_id=? AND run=? AND role='error' ORDER BY id DESC LIMIT 1",
        [session, request],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map(|body| body.filter(|body| !body.trim().is_empty()).map(|body| shown_detail(&body)))
    .map_err(crate::err)
}

const SHOWN_CHARS: usize = 2000;

fn shown_detail(text: &str) -> String {
    text.chars().take(SHOWN_CHARS).collect()
}
