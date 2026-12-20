use super::{Decision, Target, Work};
use crate::{
    profile::{hidden_ids, ProfileRoot},
    workspace::{
        model::{self, Mutation, Query, Turn},
        Options,
    },
};
use agent_kit_task_queue::State;
use rusqlite::Connection;
use serde_json::Value;

const TODAY: &str = "today";

pub(super) fn targets(root: &ProfileRoot, db: &Connection) -> Result<Vec<Target>, String> {
    let preferences = root
        .read("preferences")
        .map_err(crate::err)?
        .unwrap_or_default();
    let orgs = hidden_ids(&preferences, "organizations");
    let bots = hidden_ids(&preferences, "bots");
    let projects = model::query(db, Query::Projects)?;
    let roster = model::query(db, Query::Bots)?;
    let mut targets = vec![Target {
        id: TODAY.into(),
        name: "오늘".into(),
        org: String::new(),
        kind: "today".into(),
    }];
    for (kind, rows) in [("project", projects), ("bot", roster)] {
        for row in rows.as_array().into_iter().flatten() {
            let (Some(id), Some(name), Some(org)) = (
                row["id"].as_str(),
                row["name"].as_str(),
                row["org"].as_str(),
            ) else {
                continue;
            };
            if orgs.iter().any(|hidden| hidden == org)
                || (org.is_empty() && (!orgs.is_empty() || !bots.is_empty()))
                || (kind == "bot"
                    && (row["paused"] == true || bots.iter().any(|hidden| hidden == id)))
            {
                continue;
            }
            targets.push(Target {
                id: id.into(),
                name: name.into(),
                org: org.into(),
                kind: kind.into(),
            });
        }
    }
    Ok(targets)
}

pub(super) fn prepare(
    root: &ProfileRoot,
    target: &str,
    text: &str,
) -> Result<(Turn, Options), String> {
    let text = text.trim();
    if text.is_empty() || text.len() > 64000 {
        return Err("보낼 요청을 확인해 주세요.".into());
    }
    let mut db = model::database(&root.0)?;
    let target = targets(root, &db)?
        .into_iter()
        .find(|row| row.id == target)
        .ok_or("이 대상은 현재 대화 목록에 없어요.")?;
    let options = if target.kind == "bot" {
        crate::today::bots::autonomy::bot_options(&root.0, &db, &target.org, &target.id, "lead")?
    } else {
        let onboarding = root
            .read("onboarding")
            .map_err(crate::err)?
            .unwrap_or_default();
        let runner = serde_json::from_value(onboarding["runner"].clone())
            .map_err(|_| "먼저 티투이에서 실행기를 연결해 주세요.")?;
        Options::builtin(runner)
    };
    let request = uuid::Uuid::new_v4().to_string();
    let title = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(70)
        .collect();
    let created = model::mutate(
        &mut db,
        Mutation::NewThread {
            space: target.id,
            title,
        },
    )?;
    let id = created["id"]
        .as_str()
        .ok_or("대화를 만들지 못했어요.")?
        .to_owned();
    Ok((
        Turn {
            id,
            request,
            text: text.into(),
        },
        options,
    ))
}

pub(super) fn visible(root: &ProfileRoot, db: &Connection, work: &Work) -> Result<(), String> {
    let thread = model::query(
        db,
        Query::Thread {
            id: work.session_id.clone(),
        },
    )?;
    let scope = thread["space"].as_str().ok_or("대화를 찾지 못했어요.")?;
    if !targets(root, db)?.iter().any(|target| target.id == scope) {
        return Err("이 대화는 현재 대화 목록에 없어요.".into());
    }
    if !model::query(
        db,
        Query::Threads {
            space: scope.into(),
            search: String::new(),
            archived: false,
        },
    )?
    .as_array()
    .is_some_and(|rows| rows.iter().any(|row| row["id"] == work.session_id))
    {
        return Err("이 대화는 현재 대화 목록에 없어요.".into());
    }
    Ok(())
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
    pet: &crate::desktop_pet::Pet,
    work: &Work,
    id: &str,
    answer: String,
) -> Result<(), String> {
    crate::desktop_pet::target(root, pet, &work.session_id)?;
    let mut db = model::database(&root.0)?;
    visible(root, &db, work)?;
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

pub(super) fn run_state(db: &Connection, work: &Work) -> Result<(String, Option<String>), String> {
    let Some(job) =
        crate::jobs::desktop_run(db, &work.request)?.filter(|job| job.scope == work.session_id)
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
                if row["request"] == work.request {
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
