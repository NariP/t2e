use super::{decide, err, propose, Connection, Definition, OptionalExtension, Result};
use rusqlite::params;
use serde_json::{json, Value};

pub(crate) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS bot_creation_requests(
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL, proposal INTEGER NOT NULL UNIQUE REFERENCES bot_proposals(id),
    PRIMARY KEY(thread,request));";

pub(super) const INSTRUCTIONS: &str = "When asked to create a bot, propose its name, responsibility and project scope in this conversation. Ask a question if its purpose is unclear. Return one fenced t2e-bot JSON block with kind=propose and definition={name,duty,skills,projects,runner}. Use JSON arrays for skills and projects, runner=null or claude/codex/gemini. Projects are permitted project IDs. An empty array gives organization-wide scope. The user creates the bot by accepting its card.";

pub(super) fn from_reply(
    db: &Connection,
    thread: &str,
    request: &str,
    raw: &str,
) -> Result<Option<String>> {
    let input: Value = match serde_json::from_str(raw) {
        Ok(value) => value,
        Err(_) => return Ok(None),
    };
    if input["kind"] != "propose" {
        return Ok(None);
    }
    let org:Option<String>=db.query_row("SELECT CASE WHEN s.id='today' AND s.org='' THEN 'personal' ELSE s.org END FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND s.kind IN ('today','project') AND s.connected=1",[thread],|row|row.get(0)).optional().map_err(err)?;
    let Some(org) = org else { return Ok(None) };
    let old: Option<i64> = db
        .query_row(
            "SELECT proposal FROM bot_creation_requests WHERE thread=? AND request=?",
            params![thread, request],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let id = match old {
        Some(id) => id,
        None => {
            let definition: Definition =
                serde_json::from_value(input["definition"].clone()).map_err(err)?;
            if definition.duty.trim().is_empty() {
                return Err("봇이 맡을 업무를 입력해 주세요.".into());
            }
            let id = propose(db, &org, None, &definition)?["id"]
                .as_i64()
                .ok_or("Invalid bot proposal.")?;
            db.execute(
                "INSERT INTO bot_creation_requests(thread,request,proposal) VALUES(?,?,?)",
                params![thread, request, id],
            )
            .map_err(err)?;
            id
        }
    };
    Ok(Some(format!(
        "```t2e-bot\n{}\n```",
        json!({"id":format!("proposal-{id}")})
    )))
}

pub fn list(db: &Connection, org: Option<&str>, state: &str) -> Result<Vec<Value>> {
    let mut query=db.prepare("SELECT p.id,p.org,t.space,p.definition FROM bot_proposals p JOIN bot_creation_requests r ON r.proposal=p.id JOIN threads t ON t.id=r.thread JOIN spaces s ON s.id=t.space WHERE p.state=?1 AND (?2 IS NULL OR p.org=?2) AND s.connected=1 ORDER BY p.id DESC").map_err(err)?;
    let rows = query
        .query_map(params![state, org], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(err)?;
    rows.map(|row|{
        let (id,org,space,raw)=row.map_err(err)?;
        let d:Definition=serde_json::from_str(&raw).map_err(err)?;
        Ok(json!({"id":format!("proposal-{id}"),"org":org,"projectId":space,"name":d.name,"runner":d.runner,"memory":"","status":if state=="pending"{"proposed"}else{"dismissed"}}))
    }).collect()
}

pub(super) fn card(
    db: &Connection,
    org: &str,
    space: &str,
    proposal: i64,
    approve: Option<bool>,
    hidden: &[String],
) -> Result<Value> {
    let (raw,mut state,bot):(String,String,Option<String>)=db.query_row("SELECT p.definition,p.state,p.bot FROM bot_proposals p JOIN bot_creation_requests r ON r.proposal=p.id JOIN threads t ON t.id=r.thread JOIN spaces s ON s.id=t.space WHERE p.id=? AND p.org=? AND t.space=? AND s.connected=1",params![proposal,org,space],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"이 대화에서 확인할 수 없는 봇 제안이에요.")?;
    if bot.is_some_and(|id| hidden.contains(&id)) {
        return Err("Choose a visible bot.".into());
    }
    let d: Definition = serde_json::from_str(&raw).map_err(err)?;
    if let Some(approve) = approve {
        let result = decide(db, org, proposal, approve, hidden)?;
        state = result["state"]
            .as_str()
            .ok_or("Invalid proposal state.")?
            .to_owned();
    }
    let mut scope = vec![org.to_owned()];
    for id in &d.projects {
        let label: Option<String> = db
            .query_row(
                "SELECT name FROM spaces WHERE id=? AND org=?",
                params![id, org],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        scope.push(label.unwrap_or_else(|| id.clone()));
    }
    Ok(
        json!({"id":format!("proposal-{proposal}"),"projectId":space,"name":d.name,"responsibility":d.duty,"scopeLabel":scope.join(" · "),"status":match state.as_str(){"pending"=>"proposed","approved"=>"active",_=>"dismissed"},"skills":d.skills,"reason":"","memory":"","provider":d.runner,"revision":0}),
    )
}
