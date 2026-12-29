use super::{delegation, error, followups, required, rows, Result};
use crate::workspace::{transitions::immediate, Options};
use rusqlite::{params, Connection, OptionalExtension, Params, Transaction};
use serde::Deserialize;
use serde_json::{json, Value};
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Card {
    kind: String,
    prompt: String,
    #[serde(default)]
    choices: Vec<String>,
}

pub enum Opening {
    Card,
    Live,
    LoginCode,
    GitConnection,
}

pub fn open(tx: &Transaction<'_>, opening: Opening, args: impl Params) -> Result<usize> {
    let sql = match opening {
        Opening::Card => "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?,?,?,?,?,?,?,?) RETURNING thread_id,root,kind,prompt,state",
        Opening::Live => "INSERT OR IGNORE INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?,?,?,?,?,?,?,?) RETURNING thread_id,root,kind,prompt,state",
        Opening::LoginCode => "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options)
         SELECT ?1,?2,?1,?3,'loginCode',?4,'[]',?5 WHERE NOT EXISTS(
            SELECT 1 FROM thread_decisions WHERE thread_id=?2 AND kind='loginCode' AND state='pending') RETURNING thread_id,root,kind,prompt,state",
        Opening::GitConnection => "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options)
         SELECT ?1,?2,?1,?3,'gitConnection',?4,'[]',?5 WHERE NOT EXISTS(
            SELECT 1 FROM thread_decisions WHERE thread_id=?2 AND kind='gitConnection' AND state='pending') RETURNING thread_id,root,kind,prompt,state",
    };
    let inserted: Option<(String, String, String, String, String)> = tx
        .query_row(sql, args, |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .optional()
        .map_err(error)?;
    let Some((thread, root, kind, prompt, state)) = inserted else {
        return Ok(0);
    };
    if kind == "approval" && state == "pending" {
        tx.execute(
            "INSERT OR IGNORE INTO bot_receipts(parent_thread_id,child_thread_id,request,state,phase,body,due)
             SELECT t.parent_thread_id AS parent,t.child_thread_id AS child,?1,'waiting','review',substr(?2,1,400),unixepoch()+300
             FROM tasks t JOIN threads p ON p.id=t.parent_thread_id JOIN spaces b ON b.id=p.space_id
             WHERE t.child_thread_id=?3 AND b.kind='bot' AND t.state='ready'
             AND NOT EXISTS(SELECT 1 FROM bot_flow_jobs WHERE request=t.request)",
            params![root, prompt, thread],
        )
        .map_err(error)?;
    }
    Ok(1)
}

pub enum Settlement {
    Answer,
    AnswerLive,
    ExpireLiveThread,
    ExpireLiveCard,
    ExpireTaskLiveCards,
    ExpireLoginAfterRestart,
    CloseLoginThread,
    CloseExpiredLogin,
    DenyLogin,
    FinishLogin,
    CancelThread,
    CancelClosedTasks,
}

pub fn settle(tx: &Transaction<'_>, change: Settlement, args: impl Params) -> Result<usize> {
    let sql = match change {
        Settlement::Answer => "UPDATE thread_decisions SET state=?,answer=?,resume=? WHERE id=? AND thread_id=? AND state='pending' RETURNING thread_id,root,state",
        Settlement::AnswerLive => "UPDATE thread_decisions SET state=?,answer=? WHERE id=? AND state='pending' RETURNING thread_id,root,state",
        Settlement::ExpireLiveThread => "UPDATE thread_decisions SET state='denied',answer='expired' WHERE state='pending' AND thread_id=? AND id IN (SELECT decision_id AS decision FROM live_decisions) RETURNING thread_id,root,state",
        Settlement::ExpireLiveCard => "UPDATE thread_decisions SET state='denied',answer='expired' WHERE id=? AND state='pending' AND id IN (SELECT decision_id AS decision FROM live_decisions) RETURNING thread_id,root,state",
        Settlement::ExpireTaskLiveCards => "UPDATE thread_decisions SET state='denied',answer='expired' WHERE state='pending' AND id IN (SELECT decision_id AS decision FROM live_decisions) AND thread_id IN (SELECT child_thread_id AS child FROM tasks) RETURNING thread_id,root,state",
        Settlement::ExpireLoginAfterRestart => "UPDATE thread_decisions SET state='expired',options=json_set(options,'$.code.expiresAt',0) WHERE kind='loginCode' AND state='pending' RETURNING thread_id,root,state",
        Settlement::CloseLoginThread => "UPDATE thread_decisions SET state='cancelled' WHERE thread_id=?1 AND kind='loginCode' AND state='pending' AND id NOT IN (SELECT value FROM json_each(?2)) RETURNING thread_id,root,state",
        Settlement::CloseExpiredLogin => "UPDATE thread_decisions SET state='cancelled' WHERE thread_id=? AND kind='loginCode' AND state='expired' RETURNING thread_id,root,state",
        Settlement::DenyLogin => "UPDATE thread_decisions SET state='denied' WHERE id=? AND state IN ('expired','pending','cancelled') RETURNING thread_id,root,state",
        Settlement::FinishLogin => "UPDATE thread_decisions SET state=? WHERE id=? AND state='pending' RETURNING thread_id,root,state",
        Settlement::CancelThread => "UPDATE thread_decisions SET state='cancelled' WHERE thread_id=? AND state='pending' RETURNING thread_id,root,state",
        Settlement::CancelClosedTasks => "UPDATE thread_decisions SET state='cancelled' WHERE state='pending' AND EXISTS(
            SELECT 1 FROM tasks k JOIN threads t ON t.id=k.child_thread_id WHERE k.child_thread_id=thread_decisions.thread_id AND (t.archived=1
            OR (k.state IN ('failed','cancelled') AND (thread_decisions.root=k.request
                OR EXISTS(SELECT 1 FROM task_continuations c WHERE c.child_thread_id=k.child_thread_id AND c.delivery=thread_decisions.root))))) RETURNING thread_id,root,state",
    };
    let rows = {
        let mut stmt = tx.prepare(sql).map_err(error)?;
        let rows = stmt
            .query_map(args, |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?
    };
    for (thread, root, state) in &rows {
        if state != "pending" {
            tx.execute("DELETE FROM bot_receipts WHERE child_thread_id=? AND request=? AND state='waiting' AND due IS NOT NULL",
                params![thread,root]).map_err(error)?;
        }
    }
    Ok(rows.len())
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
            "SELECT root FROM thread_decisions WHERE thread_id=? AND resume=?",
        ),
        (
            "restart_resume_links",
            "SELECT root FROM restart_resume_links WHERE thread_id=? AND target=?",
        ),
        (
            "runner_switches",
            "SELECT root FROM runner_switches WHERE thread_id=? AND target=?",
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
#[cfg(test)]
pub fn from_reply(
    db: &Connection,
    thread: &str,
    source: &str,
    root: &str,
    reply: &str,
    options: &Options,
) -> Result<Option<String>> {
    immediate(db, |tx| {
        from_reply_in_tx(tx, thread, source, root, reply, options)
    })
}
pub(super) fn from_reply_in_tx(
    db: &Transaction<'_>,
    thread: &str,
    source: &str,
    root: &str,
    reply: &str,
    opts: &Options,
) -> Result<Option<String>> {
    record_card(db, thread, source, root, reply, opts, 2000)
}
pub(super) fn record_card(
    db: &Transaction<'_>,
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
    open(
        db,
        Opening::Card,
        params![
            id,
            thread,
            source,
            root,
            card.kind,
            card.prompt,
            json!(card.choices).to_string(),
            json!(opts).to_string()
        ],
    )?;
    Ok(Some(card.prompt))
}
pub fn pending(db: &Connection, org: Option<&str>, thread: Option<&str>) -> Result<Value> {
    rows(db,"SELECT json_object('id',d.id,'thread',d.thread_id,'org',s.org,'kind',d.kind,'prompt',d.prompt,'choices',json(d.choices),'options',json(CASE WHEN d.kind='gitConnection' THEN json_object('repository',s.path) WHEN d.kind='loginCode' THEN json_remove(d.options,'$.resume','$.again') ELSE d.options END),'questions',coalesce(json(l.questions),json('[]')),'state',d.state,'answer',d.answer) FROM thread_decisions d JOIN threads t ON t.id=d.thread_id JOIN spaces s ON s.id=t.space_id LEFT JOIN live_decisions l ON l.decision_id=d.id WHERE (d.state='pending' OR (d.kind='loginCode' AND d.state='expired')) AND t.archived=0 AND s.connected=1 AND (?1 IS NULL OR s.org=?1) AND (?2 IS NOT NULL OR s.kind!='overlay') AND (?2 IS NULL OR t.id=?2) ORDER BY d.rowid",params![org,thread])
}
pub fn place_after_reply(db: &Connection, thread: &str, root: &str, reply: i64) -> Result<()> {
    db.execute("UPDATE thread_decisions SET placed=?1 WHERE thread_id=?2 AND root=?3 AND state='pending' AND placed<?1
        AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.thread_id=?2 AND m.id>thread_decisions.placed AND m.id<?1)",params![reply,thread,root]).map_err(error)?;
    Ok(())
}
pub fn recent(db: &Connection, thread: &str) -> Result<Value> {
    rows(db,"SELECT json_object('id',d.id,'thread',d.thread_id,'kind',d.kind,'state',d.state,'answer',CASE WHEN d.kind IN ('loginCode','gitConnection') THEN '' ELSE substr(d.answer,1,300) END,'prompt',substr(d.prompt,1,600),'plan',json(CASE WHEN coalesce(json_array_length(d.options,'$.presentation.steps'),0)>0 THEN 'true' ELSE 'false' END),'after',coalesce(d.placed,0),'presentation',CASE WHEN d.state<>'pending' AND d.kind NOT IN ('loginCode','gitConnection') THEN json(json_extract(d.options,'$.presentation')) END,
        'code',CASE WHEN d.again THEN json(json_set(json_extract(d.options,'$.code'),'$.expiresAt',0,'$.closed',json('true'))) END)
        FROM (SELECT d.rowid AS position,d.id,d.thread_id,d.kind,d.state,d.answer,d.prompt,d.options,d.placed,
            (d.kind='loginCode' AND d.state='cancelled' AND t.archived=0 AND json_extract(d.options,'$.code.kind')='secret' AND json_type(d.options,'$.again')='object'
                AND NOT EXISTS(SELECT 1 FROM thread_decisions n WHERE n.thread_id=d.thread_id AND n.kind='loginCode' AND n.rowid>d.rowid)) AS again
            FROM thread_decisions d JOIN threads t ON t.id=d.thread_id
            WHERE (d.thread_id=?1 OR (EXISTS(SELECT 1 FROM threads c JOIN spaces s ON s.id=c.space_id WHERE c.id=?1 AND s.kind='bot')
                AND d.thread_id IN (SELECT child_thread_id FROM tasks WHERE parent_thread_id=?1 UNION SELECT g.child_thread_id FROM tasks g JOIN tasks p ON g.parent_thread_id=p.child_thread_id WHERE p.parent_thread_id=?1)))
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
    match immediate(db, |tx| answer_in_tx(tx, thread, id, input))? {
        Resolution::Done(value) => Ok(value),
        Resolution::Expired(message) => Err(message),
    }
}
pub fn answer_in_tx(
    db: &Transaction<'_>,
    thread: &str,
    id: &str,
    input: &str,
) -> Result<Resolution> {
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
    if id.starts_with("peer-live:") {
        if !matches!(result, "approve" | "allow" | "deny") {
            return Err("Invalid permission.".into());
        }
        let next_state = if result == "deny" {
            "denied"
        } else {
            "answered"
        };
        let n = settle(
            db,
            Settlement::Answer,
            params![next_state, result, None::<String>, id, thread],
        )?;
        if n != 1 {
            return Err("Decision unavailable.".into());
        }
        db.execute("DELETE FROM live_decisions WHERE decision_id=?", [id])
            .map_err(error)?;
        return Ok(Resolution::Done(json!({"state":next_state})));
    }
    match crate::workspace::bridge::answer(db, thread, id, result)? {
        crate::workspace::bridge::Answer::Done(done) => return Ok(Resolution::Done(done)),
        crate::workspace::bridge::Answer::Expired(message) => {
            return Ok(Resolution::Expired(message))
        }
        crate::workspace::bridge::Answer::NotLive => {}
    }
    let raw:String=db.query_row("SELECT json_object('state',d.state,'kind',d.kind,'answer',d.answer,'prompt',d.prompt,'choices',json(d.choices),'options',json_remove(d.options,'$.presentation','$.meeting'),'root',d.root) FROM thread_decisions d JOIN threads t ON t.id=d.thread_id JOIN spaces s ON s.id=t.space_id WHERE d.id=? AND t.id=? AND t.archived=0 AND s.connected=1",params![id,thread],|r|r.get(0)).optional().map_err(error)?.ok_or("Decision unavailable.")?;
    let card: Stored = serde_json::from_str(&raw).map_err(error)?;
    if id.starts_with("meeting:") {
        return crate::workspace::meeting::resolve(db, thread, id, result, card.options)
            .map(Resolution::Done);
    }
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
        settle(
            db,
            Settlement::Answer,
            params![state, result, resume, id, thread],
        )
    };
    if denied {
        close(None)?;
        crate::jobs::decision_denied(db, thread, &card.root)?;
        crate::workspace::messages::append_user(db, thread, &text).map_err(error)?;
        delegation::report_in_tx(
            db,
            thread,
            &card.root,
            "Permission denied by user.",
            "cancelled",
            None,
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
