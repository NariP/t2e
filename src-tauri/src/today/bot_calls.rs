use super::*;
use crate::onboarding::RunnerId;

pub(crate) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS bot_proposal_notes(proposal INTEGER PRIMARY KEY REFERENCES bot_proposals(id) ON DELETE CASCADE,reason TEXT NOT NULL,messages TEXT NOT NULL);";

pub(crate) struct Creation {
    pub key: String,
    pub definition: Definition,
    pub reason: String,
    pub messages: Vec<i64>,
}

fn status(state: &str) -> &'static str {
    match state {
        "pending" => "proposed",
        "approved" => "active",
        _ => "dismissed",
    }
}

fn note(db: &Connection, proposal: i64, reason: &str, messages: &[i64]) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO bot_proposal_notes(proposal,reason,messages) VALUES(?,?,?)",
        params![proposal, reason.trim(), json!(messages).to_string()],
    )
    .map_err(err)?;
    Ok(())
}

pub(crate) fn reason(db: &Connection, proposal: i64) -> Result<String> {
    Ok(db
        .query_row(
            "SELECT reason FROM bot_proposal_notes WHERE proposal=?",
            [proposal],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .unwrap_or_default())
}

pub(crate) fn this_bot(db: &Connection, thread: &str) -> Result<Option<(String, String)>> {
    thread_bot(db, thread)
}
pub(crate) fn remembering_bot(db: &Connection, thread: &str) -> Result<Option<(String, String)>> {
    match thread_bot(db, thread)? {
        Some(found) => Ok(Some(found)),
        None => super::task_bot(db, thread),
    }
}

pub(crate) fn propose_bot(
    db: &Connection,
    thread: &str,
    org: &str,
    creation: Creation,
) -> Result<Value> {
    let request = format!("key:{}", creation.key.trim());
    let known: Option<(i64, String)> = db
        .query_row(
            "SELECT p.id,p.state FROM bot_creation_requests r JOIN bot_proposals p ON p.id=r.proposal WHERE r.thread=? AND r.request=?",
            params![thread, request],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    let (id, state) = match known {
        Some(found) => found,
        None => {
            if creation.definition.duty.trim().is_empty() {
                return Err("responsibility must describe the work the bot takes on.".into());
            }
            let id = propose(db, org, None, &creation.definition)?["id"]
                .as_i64()
                .ok_or("The proposal was not saved.")?;
            db.execute(
                "INSERT INTO bot_creation_requests(thread,request,proposal) VALUES(?,?,?)",
                params![thread, request, id],
            )
            .map_err(err)?;
            note(db, id, &creation.reason, &creation.messages)?;
            (id, "pending".to_owned())
        }
    };
    let card = format!("proposal-{id}");
    let status = status(&state);
    let mut result = json!({"id":card,"status":status});
    if status != "dismissed" {
        result["show"] = json!(format!("```t2e-bot\n{}\n```", json!({ "id": card })));
    } else {
        result["note"] = json!("The user dismissed this proposal. Do not propose it again.");
    }
    Ok(result)
}

pub(crate) fn remember(db: &Connection, org: &str, bot: &str, patch: Value) -> Result<Value> {
    let patch: memory::Patch = serde_json::from_value(patch).map_err(err)?;
    if let Some(full) = memory::apply_reporting(db, org, bot, patch)? {
        return Ok(full);
    }
    Ok(json!({"memory":basic(db, org, bot)?.1}))
}

pub(crate) enum Change {
    Responsibility(String),
    Skills(Vec<String>),
    Scope(Vec<String>),
    Provider(Option<RunnerId>),
}

pub(crate) fn suggest(
    db: &Connection,
    org: &str,
    bot: &str,
    change: Change,
    why: &str,
) -> Result<Value> {
    let mut d = definition(db, org, bot)?;
    match change {
        Change::Responsibility(duty) => d.duty = duty,
        Change::Skills(skills) => d.skills = skills,
        Change::Scope(projects) => d.projects = projects,
        Change::Provider(runner) => d.runner = runner,
    }
    let id = propose(db, org, Some(bot), &d)?["id"]
        .as_i64()
        .ok_or("The proposal was not saved.")?;
    note(db, id, why, &[])?;
    Ok(
        json!({"proposal":id,"status":"pending","definition":d,"show":format!("```t2e-suggestion\n{}\n```",json!({"id":format!("proposal-{id}")}))}),
    )
}

pub(crate) fn allow(db: &Connection, org: &str, bot: &str, kinds: &[String]) -> Result<Value> {
    basic(db, org, bot)?;
    db.execute("DELETE FROM bot_ask WHERE bot=?", [bot])
        .map_err(err)?;
    for kind in kinds {
        db.execute(
            "INSERT OR IGNORE INTO bot_ask(bot,kind) VALUES(?,?)",
            params![bot, kind],
        )
        .map_err(err)?;
    }
    Ok(json!({"allow":details(db, org, bot)?["ask"]}))
}

pub(crate) fn summary(db: &Connection, org: &str, bot: &str) -> Result<Value> {
    let (name, memory) = basic(db, org, bot)?;
    let d = definition(db, org, bot)?;
    let mut q = db
        .prepare("SELECT id,name FROM spaces WHERE org=? AND kind='project' AND connected=1 ORDER BY name LIMIT 500")
        .map_err(err)?;
    let projects = q
        .query_map([org], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?
        .into_iter()
        .filter(|(id, _)| d.projects.is_empty() || d.projects.contains(id))
        .map(|(id, name)| json!({"id":id,"name":name}))
        .collect::<Vec<_>>();
    let shown = details(db, org, bot)?;
    Ok(json!({
        "id":bot,
        "name":name,
        "definition":d,
        "memory":memory,
        "projects":projects,
        "tasks":crate::workspace::model::delegation::bot_tasks(db, bot, org, None)?,
        "ask":shown["ask"],
        "autonomous":shown["autonomous"],
    }))
}

pub(crate) fn next(db: &Connection, thread: &str, request: &str, choice: &Value) -> Result<Value> {
    let message = autonomy::provide(db, thread, request, choice)?
        .ok_or("bot_next is only for a bot that is choosing its next task on its own.")?;
    let (id, state): (String, String) = db
        .query_row(
            "SELECT id,state FROM bot_auto WHERE origin=?",
            [format!("review:{request}")],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(err)?;
    Ok(json!({"id":id,"state":state,"message":message}))
}
