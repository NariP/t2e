use super::{changed, error, required, rows, Result};
use crate::workspace::Options;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS followups(id INTEGER PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,text TEXT NOT NULL,options TEXT NOT NULL,rank INTEGER NOT NULL,state TEXT NOT NULL DEFAULT 'ready',request TEXT NOT NULL DEFAULT(lower(hex(randomblob(16)))),error TEXT NOT NULL DEFAULT '');CREATE INDEX IF NOT EXISTS followups_order ON followups(thread,state,rank,id);";
pub const LINKS: &str = "CREATE TRIGGER IF NOT EXISTS followups_forget_reused_submission AFTER INSERT ON followups BEGIN UPDATE renderer_queue_submissions SET row_id=0 WHERE row_id=new.id; END;";
const CLIENT_REQUEST: &str = "coalesce((SELECT q.request FROM renderer_queue_submissions q WHERE q.row_id=f.id AND q.thread=f.thread ORDER BY q.rowid DESC LIMIT 1),f.request)";
#[derive(Deserialize, Copy, Clone)]
#[serde(rename_all = "camelCase")]
pub enum Control {
    Edit,
    Hold,
    First,
    Release,
    Delete,
    Retry,
}
pub fn add(db: &Connection, thread: &str, text: &str, options: Options) -> Result<Value> {
    let text = required(text, 64000)?;
    let id:i64=db.query_row("INSERT INTO followups(thread,text,options,rank) SELECT id,?2,?3,coalesce((SELECT max(rank)+1 FROM followups WHERE thread=?1),0) FROM threads WHERE id=?1 AND archived=0 RETURNING id",params![thread,text,serde_json::to_string(&options).map_err(error)?],|r|r.get(0)).map_err(error)?;
    Ok(json!({"id":id}))
}
pub(super) fn is_internal(db: &Connection, thread: &str, request: &str) -> Result<bool> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM bot_auto WHERE id=?2 AND parent=?1 AND kind IN ('report','review'))
        OR EXISTS(SELECT 1 FROM followups f WHERE thread=?1 AND request=?2 AND
        (EXISTS(SELECT 1 FROM wait_resumes w WHERE w.followup=f.id) OR EXISTS(SELECT 1 FROM async_results a WHERE a.followup=f.id)))",params![thread,request],|r|r.get(0)).map_err(error)
}
pub fn visible(db: &Connection, thread: &str) -> Result<Value> {
    let mut queue = list(db, thread)?;
    if let Some(items) = queue.as_array_mut() {
        items.retain(|item| item["internal"] != 1);
    }
    Ok(queue)
}
pub fn list(db: &Connection, thread: &str) -> Result<Value> {
    rows(db,&format!("SELECT json_object('id',f.id,'text',f.text,'state',f.state,'error',f.error,'request',{CLIENT_REQUEST},'internal',EXISTS(SELECT 1 FROM wait_resumes WHERE followup=f.id) OR EXISTS(SELECT 1 FROM async_results WHERE followup=f.id)) FROM followups f WHERE f.thread=? AND NOT(f.state='running' AND EXISTS(SELECT 1 FROM messages m WHERE m.thread=f.thread AND m.role='user' AND m.request={CLIENT_REQUEST})) ORDER BY f.rank,f.id"),[thread])
}
pub fn client_request(db: &Connection, thread: &str, request: &str) -> Result<String> {
    let found: Option<String> = db
        .query_row(
            &format!("SELECT {CLIENT_REQUEST} FROM followups f WHERE f.thread=? AND f.request=?"),
            params![thread, request],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    Ok(found.unwrap_or_else(|| request.to_owned()))
}
pub fn control(
    db: &Connection,
    thread: &str,
    id: i64,
    op: Control,
    text: &str,
    expected: Option<&str>,
) -> Result<Value> {
    let original: String = db
        .query_row(
            "SELECT request FROM followups WHERE thread=? AND id=?",
            params![thread, id],
            |r| r.get(0),
        )
        .map_err(error)?;
    if let Some(expected) = expected {
        let matches: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM followups WHERE thread=? AND id=? AND text=?)",
                params![thread, id, expected],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !matches {
            return Err("다른 화면에서 대기 메시지를 변경했어요.".into());
        }
    }
    let params = params![thread, id];
    let n=match op{
        Control::Hold=>db.execute("UPDATE followups SET state='held' WHERE thread=?1 AND id=?2 AND state='ready'",params),
        Control::Release=>db.execute("UPDATE followups SET state='ready' WHERE thread=?1 AND id=?2 AND state='held'",params),
        Control::First=>db.execute("UPDATE followups SET state='ready',rank=(SELECT min(rank)-1 FROM followups WHERE thread=?1) WHERE thread=?1 AND id=?2 AND state IN ('held','ready')",params),
        Control::Edit=>db.execute("UPDATE followups SET text=?3,state=CASE WHEN ?4 THEN 'ready' ELSE state END WHERE thread=?1 AND id=?2 AND state IN ('held','ready')",params![thread,id,required(text,64000)?,expected.is_some()]),
        Control::Delete=>db.execute("DELETE FROM followups WHERE thread=?1 AND id=?2 AND state IN ('held','ready','failed')",params),
        Control::Retry=>db.execute("UPDATE followups SET state='ready',error='',request=lower(hex(randomblob(16))) WHERE thread=?1 AND id=?2 AND state='failed'",params)
    }.map_err(error)?;
    changed(n)?;
    match op {
        Control::Retry => {
            let new: String = db
                .query_row(
                    "SELECT request FROM followups WHERE thread=? AND id=?",
                    params![thread, id],
                    |r| r.get(0),
                )
                .map_err(error)?;
            super::delegation::retry_revision(db, thread, &original, &new)?;
            db.execute(
                "UPDATE conversation_mail SET queue_request=?,state='queued' WHERE queue_request=?",
                params![new, original],
            )
            .map_err(error)?;
            db.execute(
                "UPDATE runner_switches SET target=? WHERE target=?",
                params![new, original],
            )
            .map_err(error)?;
            if super::table_exists(db, "restart_resume_links")? {
                db.execute(
                    "UPDATE restart_resume_links SET target=? WHERE target=? AND thread=?",
                    params![new, original, thread],
                )
                .map_err(error)?;
            }
            db.execute(
                "UPDATE thread_decisions SET resume=? WHERE resume=?",
                params![new, original],
            )
            .map_err(error)?;
        }
        Control::Delete => {
            super::delegation::close_revision(db, &original, "cancelled")?;
            db.execute(
                "UPDATE conversation_mail SET state='cancelled',closed=unixepoch() WHERE queue_request=?",
                [original],
            )
            .map_err(error)?;
        }
        _ => (),
    }
    Ok(Value::Null)
}
pub struct Claim {
    pub id: i64,
    pub request: String,
    pub text: String,
    pub options: Options,
}
pub fn claim(db: &mut Connection, thread: &str) -> Result<Option<Claim>> {
    claim_next(db, thread, None)
}
pub fn claim_selected(db: &mut Connection, thread: &str, request: &str) -> Result<Option<Claim>> {
    claim_next(db, thread, Some(request))
}
fn claim_next(db: &mut Connection, thread: &str, wanted: Option<&str>) -> Result<Option<Claim>> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    let next:Option<(i64,String,String,String)>=tx.query_row("UPDATE followups SET state='running' WHERE id=(SELECT f.id FROM followups f JOIN threads t ON t.id=f.thread WHERE f.thread=?1 AND f.state='ready' AND t.archived=0 AND NOT EXISTS(SELECT 1 FROM followups s WHERE s.thread=?1 AND s.state='sending') AND (?2 IS NULL OR f.request=?2) ORDER BY rank,f.id LIMIT 1) RETURNING id,request,text,options",params![thread,wanted],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(error)?;
    let value = match next {
        Some((id, request, text, raw)) => Some(Claim {
            id,
            request,
            text,
            options: serde_json::from_str(&raw).map_err(error)?,
        }),
        None => None,
    };
    tx.commit().map_err(error)?;
    Ok(value)
}
pub fn finish(db: &Connection, item: &Claim, result: std::result::Result<(), &str>) -> Result<()> {
    let tx = super::completion_transaction(db, "대기 메시지의 처리 상태를")?;
    match result{
        Ok(())=>tx.execute("DELETE FROM followups WHERE id=? AND request=? AND state='running'",params![item.id,item.request]),
        Err(reason)=>tx.execute("UPDATE followups SET state='failed',error=? WHERE id=? AND request=? AND state='running'",params![reason,item.id,item.request])
    }.map_err(error)?;
    if result.is_err() {
        super::delegation::close_revision(&tx, &item.request, "failed")?;
    }
    tx.commit().map_err(error)
}
pub fn recover(db: &Connection, thread: &str) -> Result<()> {
    db.execute("DELETE FROM followups WHERE thread=? AND state='running' AND EXISTS(SELECT 1 FROM deliveries d WHERE d.request=followups.request AND d.state='done')",[thread]).map_err(error)?;
    db.execute("UPDATE followups SET state='failed',error='전달이 중단됐어요. 대화를 확인한 뒤 다시 시도해 주세요.' WHERE thread=? AND state='running'",[thread]).map_err(error)?;
    db.execute("UPDATE followups SET state='failed',error='실행기의 수신 확인을 받지 못했어요.' WHERE thread=? AND state='sending'",[thread]).map_err(error)?;
    Ok(())
}

fn selected_options(db: &Connection, turn: &super::Turn, item: &Claim) -> Result<Options> {
    if !super::table_exists(db, "renderer_queue_submissions")? {
        return Ok(item.options.clone());
    }
    let manual: Option<bool> = db
        .query_row(
            "SELECT json_extract(body,'$.manualRunner') FROM renderer_queue_submissions
         WHERE thread=? AND row_id=? AND json_extract(body,'$.provider') IS NOT NULL",
            params![turn.id, item.id],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    match manual {
        Some(manual) => super::fallback::next_options(db, turn, item.options.clone(), manual),
        None => Ok(item.options.clone()),
    }
}

pub fn drain(
    db: &mut Connection,
    thread: &str,
    mut dispatch: impl FnMut(&mut Connection, &super::Turn, Options) -> Result<()>,
    notify: impl Fn(),
) -> Result<()> {
    while let Some(item) = claim(db, thread)? {
        notify();
        let turn = super::Turn {
            id: thread.into(),
            request: item.request.clone(),
            text: item.text.clone(),
        };
        let mut outcome =
            selected_options(db, &turn, &item).and_then(|options| dispatch(db, &turn, options));
        if outcome
            .as_ref()
            .err()
            .is_some_and(|e| e == crate::workspace::USAGE_LIMIT)
            && super::fallback::target(db, thread, &turn.request)?.is_some()
        {
            outcome = Ok(());
        }
        finish(
            db,
            &item,
            outcome.as_ref().map(|_| ()).map_err(String::as_str),
        )?;
        notify();
    }
    Ok(())
}
