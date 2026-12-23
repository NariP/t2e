use super::{shortcuts, Decision, Work};
use crate::{
    profile::ProfileRoot,
    workspace::{
        model::{self, Mutation, Query, Turn, OVERLAY_SPACE},
        Options,
    },
};
use agent_kit_task_queue::State;
use rusqlite::Connection;
use serde_json::Value;

/// The AI a new conversation in the main window starts with, and the model saved for it.
const DEFAULT_RUNNER: &str = "claude";

fn chosen(root: &ProfileRoot) -> Result<Options, String> {
    let saved = root
        .read("preferences")
        .map_err(crate::err)?
        .unwrap_or_default();
    let text = |group: &str| {
        saved[group][DEFAULT_RUNNER]
            .as_str()
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    serde_json::from_value(serde_json::json!({
        "runner": DEFAULT_RUNNER,
        "model": text("models").unwrap_or_default(),
        "effort": text("efforts"),
    }))
    .map_err(|_| "저장된 AI 모델 설정을 확인해 주세요.".into())
}

pub(super) fn prepare(
    root: &ProfileRoot,
    session: Option<&str>,
    text: &str,
) -> Result<(Turn, Options), String> {
    let text = text.trim();
    if text.is_empty() || text.len() > 64000 {
        return Err("보낼 요청을 확인해 주세요.".into());
    }
    let chosen = chosen(root)?;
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
            .ok_or("티이 오버레이 세션을 만들지 못했어요.")?
            .to_owned()
    };
    let turn = Turn {
        id,
        request: uuid::Uuid::new_v4().to_string(),
        text: text.into(),
    };
    let options = model::fallback::continuing(&db, &turn, chosen)?;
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
        Err("티이 오버레이 세션을 찾지 못했어요.".into())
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
    let id = row["id"].as_i64().ok_or("후속 요청을 저장하지 못했어요.")?;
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
        .ok_or("후속 요청을 찾지 못했어요.")?;
    Ok(Work {
        session_id: turn.id,
        request: request.into(),
    })
}

/// Opens what this exact request opened before, without a runner. False means a runner must handle it.
pub(super) fn replay(
    root: &ProfileRoot,
    turn: &Turn,
    options: &Options,
    now: i64,
    act: &dyn Fn(&Value) -> Result<Value, String>,
) -> Result<bool, String> {
    let db = model::database(&root.0)?;
    let Some(opened) = shortcuts::recall(&db, &turn.text)? else {
        return Ok(false);
    };
    if !act(&opened.call()).is_ok_and(|result| result["ok"] == true) {
        shortcuts::forget(&db, Some(&turn.text))?;
        return Ok(false);
    }
    shortcuts::used(&db, &turn.text, now)?;
    drop(db);
    let answer = format!("바로 열었어요: {}", opened.label());
    crate::jobs::with_options(&root.0, turn, options, false, || {
        let mut db = model::database(&root.0)?;
        model::mutate(
            &mut db,
            Mutation::LocalExchange {
                id: turn.id.clone(),
                text: turn.text.clone(),
                answer,
            },
        )?;
        Ok(())
    })?;
    Ok(true)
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
            prompt.push_str("\n");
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
    let mut db = model::database(&root.0)?;
    visible(&db, &work.session_id)?;
    let current = pending(&db, work)?
        .filter(|row| row.id == id)
        .ok_or("현재 표시 중인 결정이 아니에요.")?;
    if current.kind == "approval" && !matches!(answer.as_str(), "approve" | "deny") {
        return Err("승인 또는 거절을 선택해 주세요.".into());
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
            .map(short_detail)
    });
    let was_interrupted = job
        .result
        .as_ref()
        .is_some_and(|result| result["reason"] == "execution_interrupted");
    if detail.is_none() && status == "error" {
        detail = Some(if was_interrupted {
            crate::jobs::interruption::REASON.into()
        } else {
            "요청을 끝내지 못했어요. 다시 보내 주세요.".into()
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
                    row["text"].as_str().map(short_detail)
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
                    row["text"].as_str().map(short_detail)
                } else {
                    None
                }
            });
    }
    Ok((status.into(), detail))
}

fn short_detail(text: &str) -> String {
    text.chars().take(250).collect()
}
