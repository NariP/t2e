use super::{decide, err, Connection, Definition, OptionalExtension, Result};
use rusqlite::params;
use serde_json::{json, Value};

pub(crate) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS bot_creation_requests(
    thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    request TEXT NOT NULL, proposal INTEGER NOT NULL UNIQUE REFERENCES bot_proposals(id),
    PRIMARY KEY(thread,request));";

pub(super) const INSTRUCTIONS: &str = "When the user asks for a bot, or a persistent responsibility keeps coming back, first call bots to reuse an existing one, then call bot_propose with the name, responsibility, reason and the user message IDs it rests on. Ask a question if its purpose is unclear. bot_propose only saves a proposal: put its returned show block in your answer and the user creates the bot by accepting the card. T2E never acts on code blocks in your answer.";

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

pub(super) fn relocate(db: &Connection, org: &str, proposal: i64, target: &str) -> Result<()> {
    if !crate::artifacts::manifest::identifier(target) {
        return Err("Choose an organization.".into());
    }
    let (raw, all): (String, bool) = db
        .query_row(
            "SELECT p.definition,s.id='today' AND s.org='' FROM bot_proposals p JOIN bot_creation_requests r ON r.proposal=p.id JOIN threads t ON t.id=r.thread JOIN spaces s ON s.id=t.space WHERE p.id=? AND p.org=? AND p.state='pending'",
            params![proposal, org],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "Only a pending proposal can change its organization.".to_owned())?;
    if !all {
        return Err("Only a bot proposed from all of Today can change its organization.".into());
    }
    let d: Definition = serde_json::from_str(&raw).map_err(err)?;
    for project in &d.projects {
        let inside: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND org=?)",
                params![project, target],
                |r| r.get(0),
            )
            .map_err(err)?;
        if !inside {
            return Err("The proposal names projects outside that organization.".into());
        }
    }
    db.execute(
        "UPDATE bot_proposals SET org=? WHERE id=? AND state='pending'",
        params![target, proposal],
    )
    .map_err(err)?;
    Ok(())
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
        json!({"id":format!("proposal-{proposal}"),"projectId":space,"name":d.name,"responsibility":d.duty,"scopeLabel":scope.join(" · "),"status":match state.as_str(){"pending"=>"proposed","approved"=>"active",_=>"dismissed"},"skills":d.skills,"reason":super::calls::reason(db,proposal)?,"memory":"","provider":d.runner,"revision":0}),
    )
}
