use super::{err, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
#[path = "bot_creation.rs"]
pub(crate) mod creation;
#[path = "bot_memory.rs"]
mod memory;
#[path = "bot_renderer.rs"]
pub(super) mod renderer;
#[cfg(test)]
#[path = "bot_tests.rs"]
mod tests;
pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS bot_config(bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,definition TEXT,revision INTEGER NOT NULL DEFAULT 0,position INTEGER,motion INTEGER NOT NULL DEFAULT 1,autonomous INTEGER NOT NULL DEFAULT 0);CREATE TABLE IF NOT EXISTS bot_ask(bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,kind TEXT NOT NULL,PRIMARY KEY(bot,kind));CREATE TABLE IF NOT EXISTS bot_proposals(id INTEGER PRIMARY KEY,org TEXT NOT NULL,bot TEXT REFERENCES spaces(id),version INTEGER NOT NULL,definition TEXT NOT NULL,state TEXT NOT NULL);CREATE INDEX IF NOT EXISTS bot_proposals_org ON bot_proposals(org,state);CREATE TABLE IF NOT EXISTS bot_handoffs(request TEXT PRIMARY KEY,source TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,bot TEXT NOT NULL REFERENCES spaces(id),thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,prompt TEXT NOT NULL);";
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Definition {
    pub name: String,
    pub duty: String,
    pub skills: Vec<String>,
    pub projects: Vec<String>,
    pub runner: Option<crate::onboarding::RunnerId>,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    DecideNext {
        bot: String,
        id: String,
        approve: bool,
    },
    Handoff {
        source: String,
        bot: Option<String>,
        text: String,
        request: String,
    },
    Details {
        bot: String,
    },
    CreationCard {
        space: String,
        proposal: i64,
        approve: Option<bool>,
    },
    DismissedCreations,
    OpenChat {
        bot: String,
    },
    Proposals {
        #[serde(default)]
        dismissed: bool,
    },
    Propose {
        bot: Option<String>,
        definition: Definition,
    },
    Decide {
        edited: Option<Definition>,
        proposal: i64,
        approve: bool,
    },
    RendererSettings {
        bot: String,
        op: String,
        revision: Option<i64>,
        patch: Option<Value>,
    },
    Reorder {
        ids: Vec<String>,
    },
    EditMemory {
        bot: String,
        patch: memory::Patch,
    },
    SetAsk {
        bot: String,
        category: String,
        allowed: bool,
    },
    Motion {
        bot: String,
        enabled: bool,
    },
    Autonomy {
        bot: String,
        enabled: bool,
    },
}
fn basic(db: &Connection, org: &str, id: &str) -> Result<(String, String)> {
    db.query_row(
        "SELECT name,memory FROM spaces WHERE id=? AND kind='bot' AND org=? AND connected=1",
        params![id, org],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .map_err(|_| "Choose a bot in this organization.".into())
}
fn definition(db: &Connection, org: &str, id: &str) -> Result<Definition> {
    let (name, _) = basic(db, org, id)?;
    let raw: Option<String> = db
        .query_row("SELECT definition FROM bot_config WHERE bot=?", [id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(err)?
        .flatten();
    if let Some(s) = raw {
        return serde_json::from_str(&s).map_err(err);
    }
    Ok(Definition {
        name,
        duty: String::new(),
        skills: vec![],
        projects: vec![],
        runner: None,
    })
}
fn version(db: &Connection, id: &str) -> Result<i64> {
    db.query_row(
        "SELECT coalesce((SELECT revision FROM bot_config WHERE bot=?),0)",
        [id],
        |r| r.get(0),
    )
    .map_err(err)
}
fn details(db: &Connection, org: &str, id: &str) -> Result<Value> {
    let (_, memory) = basic(db, org, id)?;
    let ask = db
        .prepare("SELECT kind FROM bot_ask WHERE bot=? ORDER BY kind")
        .map_err(err)?
        .query_map([id], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let flags: (bool, bool) = db
        .query_row(
            "SELECT motion,autonomous FROM bot_config WHERE bot=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?
        .unwrap_or((true, false));
    Ok(
        json!({"id":id,"definition":definition(db,org,id)?,"memory":memory,"ask":ask,"motion":flags.0,"autonomous":flags.1,"next":autonomy::gates(db,org,id)?}),
    )
}
fn validate(db: &Connection, org: &str, d: &Definition) -> Result<()> {
    if d.name.trim().is_empty()
        || d.name.chars().count() > 160
        || d.duty.chars().count() > 1600
        || d.skills.len() > 32
        || d.projects.len() > 128
        || d.skills
            .iter()
            .any(|s| s.trim().is_empty() || s.chars().count() > 100)
        || d.skills.iter().collect::<BTreeSet<_>>().len() != d.skills.len()
        || d.projects.iter().collect::<BTreeSet<_>>().len() != d.projects.len()
    {
        return Err("Check the bot name, duty, skills and scope.".into());
    }
    for id in &d.projects {
        let ok:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND org=? AND kind='project' AND connected=1)",params![id,org],|r|r.get(0)).map_err(err)?;
        if !ok {
            return Err("Choose projects in this organization.".into());
        }
    }
    Ok(())
}
fn propose(db: &Connection, org: &str, bot: Option<&str>, d: &Definition) -> Result<Value> {
    validate(db, org, d)?;
    let rev = if let Some(id) = bot {
        basic(db, org, id)?;
        version(db, id)?
    } else {
        0
    };
    db.execute(
        "INSERT INTO bot_proposals(org,bot,version,definition,state)VALUES(?,?,?,?,'pending')",
        params![org, bot, rev, json!(d).to_string()],
    )
    .map_err(err)?;
    Ok(json!({"id":db.last_insert_rowid()}))
}
fn decide(
    db: &Connection,
    org: &str,
    proposal: i64,
    approve: bool,
    hidden: &[String],
) -> Result<Value> {
    let (bot, revision, raw, state): (Option<String>, i64, String, String) = db
        .query_row(
            "SELECT bot,version,definition,state FROM bot_proposals WHERE id=? AND org=?",
            params![proposal, org],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|_| "Choose a proposal in this organization.")?;
    if bot.as_ref().is_some_and(|id| hidden.contains(id)) {
        return Err("Choose a visible bot.".into());
    }
    if state != "pending" {
        return Ok(json!({"bot":bot,"state":state}));
    }
    if !approve {
        db.execute(
            "UPDATE bot_proposals SET state='dismissed' WHERE id=?",
            [proposal],
        )
        .map_err(err)?;
        return Ok(json!({"state":"dismissed"}));
    }
    let d: Definition = serde_json::from_str(&raw).map_err(err)?;
    validate(db, org, &d)?;
    let id = if let Some(id) = bot {
        basic(db, org, &id)?;
        if version(db, &id)? != revision {
            return Err("The bot changed since this proposal. Review a new proposal.".into());
        }
        db.execute(
            "UPDATE spaces SET name=? WHERE id=?",
            params![d.name.trim(), id],
        )
        .map_err(err)?;
        id
    } else {
        db.query_row(
            "INSERT INTO spaces(kind,name,org)VALUES('bot',?,?) RETURNING id",
            params![d.name.trim(), org],
            |r| r.get(0),
        )
        .map_err(err)?
    };
    db.execute("INSERT INTO bot_config(bot,definition,revision)VALUES(?,?,1) ON CONFLICT(bot) DO UPDATE SET definition=excluded.definition,revision=bot_config.revision+1",params![id,raw]).map_err(err)?;
    db.execute(
        "UPDATE bot_proposals SET bot=?,state='approved' WHERE id=?",
        params![id, proposal],
    )
    .map_err(err)?;
    Ok(json!({"bot":id,"state":"approved"}))
}
pub fn roster(db: &Connection) -> Result<Value> {
    let jobs: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='run_jobs')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    let job = if jobs {
        "(SELECT json_object('state',json_extract(j.record,'$.state'),'title',coalesce(a.prompt,t.title)) FROM run_jobs j JOIN threads t ON t.id=j.thread LEFT JOIN tasks a ON a.child=t.id LEFT JOIN threads parent ON parent.id=a.parent WHERE (t.space=s.id OR parent.space=s.id) AND json_extract(j.record,'$.state') IN ('running','waiting','queued') ORDER BY j.started DESC,j.rowid DESC LIMIT 1)"
    } else {
        "NULL"
    };
    let sql=format!("SELECT s.id,s.name,s.org,s.memory,coalesce(c.motion,1),c.definition,coalesce({job},CASE WHEN EXISTS(SELECT 1 FROM tasks a JOIN threads t ON a.parent=t.id WHERE t.space=s.id AND a.state='ready') THEN json_object('state','assigned') ELSE json_object('state','idle') END),(SELECT substr(m.body,1,250) FROM messages m JOIN threads t ON t.id=m.thread WHERE t.space=s.id AND m.role='assistant' ORDER BY m.id DESC LIMIT 1),(SELECT substr(a.prompt,1,160) FROM tasks a JOIN threads t ON a.parent=t.id WHERE t.space=s.id ORDER BY a.rowid DESC LIMIT 1)  ,(SELECT json_group_array(k.kind) FROM bot_ask k WHERE k.bot=s.id),(SELECT count(*) FROM bot_auto a WHERE a.bot=s.id AND a.state='gated'),coalesce(c.revision,0),coalesce(x.meta,'{{}}'),coalesce(x.paused,0),(SELECT json_object('enabled',json(iif(r.enabled,'true','false')),'time',r.hm) FROM bot_report r WHERE r.bot=s.id) FROM spaces s LEFT JOIN bot_renderer_settings x ON x.bot=s.id LEFT JOIN bot_config c ON c.bot=s.id WHERE s.kind='bot' AND s.connected=1 ORDER BY s.org,coalesce(c.position,2147483647),s.rowid");
    let mut q = db.prepare(&sql).map_err(err)?;
    let rows=q.query_map([],|r|{
        let d:Option<Definition>=r.get::<_,Option<String>>(5)?.and_then(|s|serde_json::from_str(&s).ok());
        let activity:Value=serde_json::from_str(&r.get::<_,String>(6)?).unwrap_or(Value::Null);
        let status=activity["state"].as_str().unwrap_or("idle");
        let last=r.get::<_,Option<String>>(7)?.unwrap_or_default();
        let task=r.get::<_,Option<String>>(8)?.unwrap_or_default();
        let line=if status=="idle"{last.lines().next().unwrap_or_default()}else{activity["title"].as_str().unwrap_or(&task).lines().next().unwrap_or_default()};
        Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"org":r.get::<_,String>(2)?,"memory":r.get::<_,String>(3)?,"motion":r.get::<_,bool>(4)?,"definition":d,"revision":r.get::<_,i64>(11)?,"meta":serde_json::from_str::<Value>(&r.get::<_,String>(12)?).unwrap_or(Value::Null),"paused":r.get::<_,bool>(13)?,"dailyReport":r.get::<_,Option<String>>(14)?.and_then(|s|serde_json::from_str::<Value>(&s).ok()),"runner":d.and_then(|d|d.runner),"status":status,"line":line,"ask":serde_json::from_str::<Value>(&r.get::<_,String>(9)?).unwrap_or_else(|_|json!([])),"gated":r.get::<_,i64>(10)?}))
    }).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    Ok(json!(rows))
}
fn scoped_reorder(db: &Connection, org: &str, ids: &[String], hidden: &[String]) -> Result<()> {
    let all = roster(db)?;
    let mut order = all
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["org"] == org)
        .filter_map(|r| r["id"].as_str().map(str::to_owned))
        .collect::<Vec<_>>();
    let visible = order
        .iter()
        .filter(|id| !hidden.contains(id))
        .collect::<BTreeSet<_>>();
    if visible.len() != ids.len() || visible != ids.iter().collect() {
        return Err("The roster changed. Reload before reordering.".into());
    }
    let mut it = ids.iter();
    for id in &mut order {
        if !hidden.contains(id) {
            *id = it.next().ok_or("Invalid order")?.to_owned();
        }
    }
    for (pos, id) in order.iter().enumerate() {
        db.execute("INSERT INTO bot_config(bot,position)VALUES(?,?) ON CONFLICT(bot) DO UPDATE SET position=excluded.position",params![id,pos as i64]).map_err(err)?;
    }
    Ok(())
}
pub fn control(db: &mut Connection, org: &str, action: Action, hidden: &[String]) -> Result<Value> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let check = |id: &str| -> Result<()> {
        if hidden.iter().any(|s| s == id) {
            return Err("Choose a visible bot.".into());
        }
        basic(&tx, org, id).map(|_| ())
    };
    let result = match action {
        Action::DecideNext { bot, id, approve } => {
            check(&bot)?;
            autonomy::approve(&tx, org, &bot, &id, approve)?;
            details(&tx, org, &bot)?
        }
        Action::Handoff {
            source,
            bot,
            text,
            request,
        } => route::handoff(&tx, org, &source, bot.as_deref(), &text, &request, hidden)?,
        Action::Details { bot } => {
            check(&bot)?;
            details(&tx, org, &bot)?
        }
        Action::OpenChat { bot } => {
            check(&bot)?;
            let current:Option<String>=tx.query_row("SELECT id FROM threads WHERE space=? AND archived=0 ORDER BY rowid DESC LIMIT 1",[&bot],|r|r.get(0)).optional().map_err(err)?;
            let session = match current {
                Some(id) => id,
                None => crate::workspace::model::new_thread(&tx, &bot, &basic(&tx, org, &bot)?.0)?,
            };
            json!({"sessionId":session,"projectId":bot})
        }
        Action::CreationCard {
            space,
            proposal,
            approve,
        } => creation::card(&tx, org, &space, proposal, approve, hidden)?,
        Action::DismissedCreations => json!(creation::list(&tx, Some(org), "dismissed")?),
        Action::Proposals { dismissed } => {
            let mut q=tx.prepare("SELECT id,bot,definition,state FROM bot_proposals WHERE org=?1 AND (state='pending' OR (?2 AND state='dismissed')) ORDER BY id").map_err(err)?;
            let data = q
                .query_map(rusqlite::params![org, dismissed], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })
                .map_err(err)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(err)?;
            json!(data.into_iter().filter(|(_,id,_,_)|id.as_ref().is_none_or(|id|!hidden.contains(id))).map(|(id,bot,raw,state)|json!({"id":id,"bot":bot,"dismissed":state=="dismissed","definition":serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null)})).collect::<Vec<_>>())
        }
        Action::Propose { bot, definition } => {
            if let Some(id) = &bot {
                check(id)?;
            }
            propose(&tx, org, bot.as_deref(), &definition)?
        }
        Action::Decide {
            proposal,
            approve,
            edited,
        } => {
            if let Some(definition) = edited.filter(|_| approve) {
                validate(&tx, org, &definition)?;
                tx.execute("UPDATE bot_proposals SET definition=? WHERE id=? AND org=? AND state='pending'",params![json!(definition).to_string(),proposal,org]).map_err(err)?;
            }
            decide(&tx, org, proposal, approve, hidden)?
        }
        Action::RendererSettings {
            bot,
            op,
            revision,
            patch,
        } => {
            check(&bot)?;
            renderer::settings(&tx, org, &bot, &op, revision, &patch.unwrap_or(Value::Null))?
        }
        Action::Reorder { ids } => {
            scoped_reorder(&tx, org, &ids, hidden)?;
            Value::Null
        }
        Action::EditMemory { bot, patch } => {
            check(&bot)?;
            memory::apply(&tx, org, &bot, patch)?;
            details(&tx, org, &bot)?
        }
        Action::SetAsk {
            bot,
            category,
            allowed,
        } => {
            check(&bot)?;
            if !matches!(
                category.as_str(),
                "publish" | "merge" | "send" | "delete-outside"
            ) {
                return Err("Unknown approval category.".into());
            }
            if allowed {
                tx.execute(
                    "INSERT OR IGNORE INTO bot_ask VALUES(?,?)",
                    params![bot, category],
                )
            } else {
                tx.execute(
                    "DELETE FROM bot_ask WHERE bot=? AND kind=?",
                    params![bot, category],
                )
            }
            .map_err(err)?;
            details(&tx, org, &bot)?
        }
        Action::Motion { bot, enabled } => {
            check(&bot)?;
            tx.execute("INSERT INTO bot_config(bot,motion)VALUES(?,?) ON CONFLICT(bot) DO UPDATE SET motion=excluded.motion",params![bot,enabled]).map_err(err)?;
            details(&tx, org, &bot)?
        }
        Action::Autonomy { bot, enabled } => {
            check(&bot)?;
            tx.execute("INSERT INTO bot_config(bot,autonomous)VALUES(?,?) ON CONFLICT(bot) DO UPDATE SET autonomous=excluded.autonomous",params![bot,enabled]).map_err(err)?;
            if !enabled {
                tx.execute("UPDATE bot_auto SET state='stopped' WHERE bot=? AND state IN ('ready','gated')",[&bot]).map_err(err)?;
            }
            details(&tx, org, &bot)?
        }
    };
    tx.commit().map_err(err)?;
    Ok(result)
}
pub fn covers(db: &Connection, id: &str, org: &str, project: &str) -> Result<bool> {
    let d = definition(db, org, id)?;
    Ok(d.projects.is_empty() || d.projects.iter().any(|x| x == project))
}
pub fn may_skip_ask(db: &Connection, thread: &str, category: &str) -> Result<bool> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM threads t JOIN bot_ask b ON b.bot=t.space JOIN spaces s ON s.id=b.bot WHERE t.id=? AND s.kind='bot' AND b.kind=?)",params![thread,category],|r|r.get(0)).map_err(err)
}
pub fn prompt(db: &Connection, thread: &str) -> Result<String> {
    let scope = thread_bot(db, thread)?;
    let Some((id, org)) = scope else {
        return Ok(creation::INSTRUCTIONS.to_owned());
    };
    let d = definition(db, &org, &id)?;
    Ok(format!("Bot role and allowed project scope (user-approved): {}. Use read-only and built-in T2E actions. For a multi-step plan return one fenced t2e-flow JSON object with title, steps. Each step has a title and kind work, user, decision or design. Work and design require an approved project ID. Optional branch and base describe a branch stack. Decisions have choices. T2E shows the draft for approval before any step and inserts a mandatory review after design. To read your current memory, approved definition, project scope or tasks, return kind=read and section=memory/definition/projects/tasks in a fenced t2e-bot JSON block. For a bot memory line edit return a fenced t2e-bot JSON block with kind=memory and patch.add/remove arrays of lines or patch.replace array of {{from,to}}. For changes to your definition, return kind=definition and the proposed complete definition; the user must approve. Never approve a proposal on behalf of the user.",json!(d)))
}
fn thread_bot(db: &Connection, thread: &str) -> Result<Option<(String, String)>> {
    db.query_row("SELECT s.id,s.org FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND s.kind='bot'",[thread],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(err)
}
pub fn from_reply(
    db: &Connection,
    thread: &str,
    request: &str,
    answer: &str,
) -> Result<Option<String>> {
    let Some((_, after)) = answer.split_once("```t2e-bot\n") else {
        return Ok(None);
    };
    let Some((raw, _)) = after.split_once("\n```") else {
        return Ok(None);
    };
    if raw.len() > 18000 {
        return Ok(Some("The bot proposal exceeded the size limit.".into()));
    }
    let Some((bot, org)) = thread_bot(db, thread)? else {
        db.execute_batch("SAVEPOINT chat_bot_proposal")
            .map_err(err)?;
        return match creation::from_reply(db, thread, request, raw) {
            Ok(card) => {
                db.execute_batch("RELEASE chat_bot_proposal").map_err(err)?;
                Ok(card)
            }
            Err(cause) => {
                db.execute_batch("ROLLBACK TO chat_bot_proposal; RELEASE chat_bot_proposal")
                    .map_err(err)?;
                Ok(Some(format!("봇 제안을 저장할 수 없어요. {cause}")))
            }
        };
    };
    let apply = || -> Result<String> {
        let value: Value = serde_json::from_str(raw).map_err(err)?;
        match value["kind"].as_str() {
            Some("next") => autonomy::provide(db, thread, request, &value)?
                .ok_or_else(|| "This bot is not reviewing an opted-in next task.".into()),
            Some("read") => {
                let info = match value["section"].as_str() {
                    Some("definition") => json!(definition(db, &org, &bot)?),
                    Some("memory") => json!(basic(db, &org, &bot)?.1),
                    Some("tasks") => {
                        crate::workspace::model::delegation::bot_tasks(db, &bot, &org, None)?
                    }
                    Some("projects") => {
                        let d = definition(db, &org, &bot)?;
                        let mut q=db.prepare("SELECT id,name FROM spaces WHERE org=? AND kind='project' AND connected=1 ORDER BY name LIMIT 500").map_err(err)?;
                        let rows = q
                            .query_map([&org], |r| {
                                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                            })
                            .map_err(err)?
                            .collect::<rusqlite::Result<Vec<_>>>()
                            .map_err(err)?;
                        json!(rows
                            .into_iter()
                            .filter(|(id, _)| d.projects.is_empty() || d.projects.contains(id))
                            .map(|(id, name)| json!({"id":id,"name":name}))
                            .collect::<Vec<_>>())
                    }
                    _ => return Err("Choose an available read-only bot tool.".into()),
                };
                Ok(serde_json::to_string_pretty(&info).map_err(err)?)
            }
            Some("memory") => {
                memory::apply(
                    db,
                    &org,
                    &bot,
                    serde_json::from_value(value["patch"].clone()).map_err(err)?,
                )?;
                Ok("Updated the matching lines in my memory.".into())
            }
            Some("definition") => {
                let p = propose(
                    db,
                    &org,
                    Some(&bot),
                    &serde_json::from_value(value["definition"].clone()).map_err(err)?,
                )?;
                Ok(format!(
                    "Bot definition proposal #{} is ready for your review.",
                    p["id"]
                ))
            }
            _ => Err("Unknown bot action.".into()),
        }
    };
    Ok(Some(apply().unwrap_or_else(|e| {
        format!("Bot action requires review. {e}")
    })))
}

#[path = "bot_route.rs"]
mod route;

#[path = "bot_autonomy.rs"]
pub(crate) mod autonomy;
