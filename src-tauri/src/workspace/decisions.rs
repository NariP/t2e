use super::{delegation, error, followups, required, rows, Result};
use crate::workspace::Options;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS thread_decisions(id TEXT PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,source TEXT NOT NULL UNIQUE,root TEXT NOT NULL,kind TEXT NOT NULL,prompt TEXT NOT NULL,choices TEXT NOT NULL,options TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',answer TEXT NOT NULL DEFAULT '',resume TEXT UNIQUE);CREATE INDEX IF NOT EXISTS pending_by_thread ON thread_decisions(thread,state);";
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Card {
    kind: String,
    prompt: String,
    #[serde(default)]
    choices: Vec<String>,
}
fn card(raw: &str, limit: usize) -> Option<Card> {
    let data = raw
        .trim()
        .strip_prefix("```t2e-decision\n")?
        .strip_suffix("```")?;
    let mut value: Card = serde_json::from_str(data.trim()).ok()?;
    if required(&value.prompt, limit).is_err()
        || value.choices.len() > 12
        || value
            .choices
            .iter()
            .any(|v| v.trim() != v || required(v, 160).is_err())
    {
        return None;
    }
    if value
        .choices
        .iter()
        .collect::<std::collections::HashSet<_>>()
        .len()
        != value.choices.len()
    {
        return None;
    }
    match value.kind.as_str() {
        "approval" => value.choices = vec!["approve".into(), "deny".into()],
        "question" => (),
        _ => return None,
    }
    Some(value)
}
pub fn root_request(db: &Connection, thread: &str, request: &str) -> Result<String> {
    let mut links = Vec::new();
    for (table, query) in [
        (
            "thread_decisions",
            "SELECT root FROM thread_decisions WHERE thread=? AND resume=?",
        ),
        (
            "restart_resume_links",
            "SELECT root FROM restart_resume_links WHERE thread=? AND target=?",
        ),
        (
            "runner_switches",
            "SELECT root FROM runner_switches WHERE thread=? AND target=?",
        ),
    ] {
        if super::table_exists(db, table)? {
            links.push(query);
        }
    }
    let mut current = request.to_owned();
    let mut seen = std::collections::HashSet::new();
    for _ in 0..8 {
        if !seen.insert(current.clone()) {
            break;
        }
        let mut parent = None;
        for query in &links {
            parent = db
                .query_row(query, params![thread, current], |r| r.get::<_, String>(0))
                .optional()
                .map_err(error)?;
            if parent.is_some() {
                break;
            }
        }
        let Some(next) = parent else { break };
        current = next;
    }
    Ok(current)
}
pub fn from_reply(
    db: &Connection,
    thread: &str,
    source: &str,
    root: &str,
    reply: &str,
    opts: &Options,
) -> Result<Option<String>> {
    record_card(db, thread, source, root, reply, opts, 2000)
}
pub(super) fn record_card(
    db: &Connection,
    thread: &str,
    source: &str,
    root: &str,
    reply: &str,
    opts: &Options,
    limit: usize,
) -> Result<Option<String>> {
    let Some(card) = card(reply, limit) else {
        return Ok(None);
    };
    let id = uuid::Uuid::new_v4().to_string();
    db.execute("INSERT INTO thread_decisions(id,thread,source,root,kind,prompt,choices,options) VALUES(?,?,?,?,?,?,?,?)",params![id,thread,source,root,card.kind,card.prompt,json!(card.choices).to_string(),json!(opts).to_string()]).map_err(error)?;
    Ok(Some(card.prompt))
}
pub fn pending(db: &Connection, org: Option<&str>, thread: Option<&str>) -> Result<Value> {
    rows(db,"SELECT json_object('id',d.id,'thread',d.thread,'org',s.org,'kind',d.kind,'prompt',d.prompt,'choices',json(d.choices),'options',json(CASE WHEN d.kind='gitConnection' THEN json_object('repository',s.path) WHEN d.kind='loginCode' THEN json_remove(d.options,'$.resume') ELSE d.options END),'questions',coalesce(json(l.questions),json('[]')),'state',d.state,'answer',d.answer) FROM thread_decisions d JOIN threads t ON t.id=d.thread JOIN spaces s ON s.id=t.space LEFT JOIN live_decisions l ON l.decision=d.id WHERE (d.state='pending' OR (d.kind='loginCode' AND d.state='expired')) AND t.archived=0 AND s.connected=1 AND (?1 IS NULL OR s.org=?1) AND (?2 IS NULL OR t.id=?2) ORDER BY d.rowid",params![org,thread])
}
pub fn migrate(db: &Connection) -> Result<()> {
    let placed = |db: &Connection| {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('thread_decisions') WHERE name='placed')",
            [],
            |r| r.get::<_, bool>(0),
        )
        .map_err(error)
    };
    if !placed(db)? {
        let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
            .map_err(error)?;
        if !placed(&tx)? {
            tx.execute_batch("ALTER TABLE thread_decisions ADD COLUMN placed INTEGER;
                UPDATE thread_decisions SET placed=coalesce((SELECT max(m.id) FROM messages m WHERE m.thread=thread_decisions.thread AND m.request=thread_decisions.root),(SELECT max(m.id) FROM messages m WHERE m.thread=thread_decisions.thread),0);").map_err(error)?;
        }
        tx.commit().map_err(error)?;
    }
    db.execute_batch("CREATE TRIGGER IF NOT EXISTS decision_placed AFTER INSERT ON thread_decisions WHEN new.placed IS NULL
        BEGIN UPDATE thread_decisions SET placed=coalesce((SELECT max(id) FROM messages),0) WHERE id=new.id; END;").map_err(error)
}
pub fn place_after_reply(db: &Connection, thread: &str, root: &str, reply: i64) -> Result<()> {
    db.execute("UPDATE thread_decisions SET placed=?1 WHERE thread=?2 AND root=?3 AND state='pending' AND placed<?1
        AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.thread=?2 AND m.id>thread_decisions.placed AND m.id<?1)",params![reply,thread,root]).map_err(error)?;
    Ok(())
}
pub fn recent(db: &Connection, thread: &str) -> Result<Value> {
    rows(db,"SELECT json_object('id',d.id,'thread',d.thread,'kind',d.kind,'state',d.state,'answer',CASE WHEN d.kind IN ('loginCode','gitConnection') THEN '' ELSE substr(d.answer,1,300) END,'prompt',substr(d.prompt,1,600),'plan',json(CASE WHEN coalesce(json_array_length(d.options,'$.presentation.steps'),0)>0 THEN 'true' ELSE 'false' END),'after',coalesce(d.placed,0))
        FROM (SELECT d.rowid AS position,d.* FROM thread_decisions d JOIN threads t ON t.id=d.thread
            WHERE (d.thread=?1 OR (EXISTS(SELECT 1 FROM threads c JOIN spaces s ON s.id=c.space WHERE c.id=?1 AND s.kind='bot')
                AND d.thread IN (SELECT child FROM tasks WHERE parent=?1 UNION SELECT g.child FROM tasks g JOIN tasks p ON g.parent=p.child WHERE p.parent=?1)))
            AND (d.state<>'pending' OR t.archived=0)
            ORDER BY d.rowid DESC LIMIT 50) d ORDER BY d.position",[thread])
}
#[derive(Deserialize)]
struct Stored {
    state: String,
    kind: String,
    answer: String,
    prompt: String,
    choices: Vec<String>,
    options: Options,
    root: String,
}
pub enum Resolution {
    Done(Value),
    Expired(String),
}
pub fn answer(db: &Connection, thread: &str, id: &str, input: &str) -> Result<Value> {
    match answer_in_tx(db, thread, id, input)? {
        Resolution::Done(value) => Ok(value),
        Resolution::Expired(message) => Err(message),
    }
}
pub fn answer_in_tx(db: &Connection, thread: &str, id: &str, input: &str) -> Result<Resolution> {
    if id.starts_with("login-code:") {
        return crate::workspace::tools::login_code::answer(db, thread, id, input)
            .map(Resolution::Done);
    }
    let verified;
    let result = if id.starts_with("git-connect:") && input != "deny" {
        verified = crate::workspace::tools::github_connection::answer(db, thread, input)?;
        verified.as_str()
    } else {
        required(input, 4000)?
    };
    match crate::workspace::bridge::answer(db, thread, id, result)? {
        crate::workspace::bridge::Answer::Done(done) => return Ok(Resolution::Done(done)),
        crate::workspace::bridge::Answer::Expired(message) => {
            return Ok(Resolution::Expired(message))
        }
        crate::workspace::bridge::Answer::NotLive => {}
    }
    let raw:String=db.query_row("SELECT json_object('state',d.state,'kind',d.kind,'answer',d.answer,'prompt',d.prompt,'choices',json(d.choices),'options',json_remove(d.options,'$.presentation'),'root',d.root) FROM thread_decisions d JOIN threads t ON t.id=d.thread JOIN spaces s ON s.id=t.space WHERE d.id=? AND t.id=? AND t.archived=0 AND s.connected=1",params![id,thread],|r|r.get(0)).optional().map_err(error)?.ok_or("Decision unavailable.")?;
    let card: Stored = serde_json::from_str(&raw).map_err(error)?;
    if card.state != "pending" {
        return if card.answer == result {
            Ok(Resolution::Done(json!({"state":card.state})))
        } else {
            Err("This decision already has a different answer.".into())
        };
    }
    if !card.choices.is_empty() && !card.choices.iter().any(|v| v == result) {
        return Err("Choose one of the displayed answers.".into());
    }
    let denied = matches!(card.kind.as_str(), "approval" | "gitConnection") && result == "deny";
    let state = if denied { "denied" } else { "answered" };
    let text = if card.kind == "gitConnection" && !denied {
        result.to_owned()
    } else {
        format!("{}\n{}", card.prompt, result)
    };
    let close = |resume: Option<String>| {
        db.execute("UPDATE thread_decisions SET state=?,answer=?,resume=? WHERE id=? AND thread=? AND state='pending'",params![state,result,resume,id,thread]).map_err(error)
    };
    if denied {
        close(None)?;
        crate::jobs::decision_denied(db, thread, &card.root)?;
        db.execute(
            "INSERT INTO messages(thread,role,body) VALUES(?,'user',?)",
            params![thread, text],
        )
        .map_err(error)?;
        delegation::report(
            db,
            thread,
            &card.root,
            "Permission denied by user.",
            "cancelled",
        )?;
        super::relay::report(
            db,
            thread,
            &card.root,
            "Permission denied by user.",
            "cancelled",
        )?;
    } else {
        super::memory_tools::approve(db, thread, id)?;
        let row = followups::add(db, thread, &text, card.options)?;
        let request: String = db
            .query_row(
                "SELECT request FROM followups WHERE id=?",
                [row["id"].as_i64()],
                |r| r.get(0),
            )
            .map_err(error)?;
        close(Some(request))?;
    }
    Ok(Resolution::Done(json!({"state":state})))
}
