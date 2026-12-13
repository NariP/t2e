use super::store;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub(super) fn setup(db: &Connection) -> Result<()> {
    super::store::schema(db)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS client_requests(id TEXT PRIMARY KEY, org TEXT NOT NULL, device TEXT NOT NULL, thread TEXT, prompt TEXT NOT NULL, state TEXT NOT NULL, response TEXT, expires INTEGER NOT NULL);
       CREATE INDEX IF NOT EXISTS client_request_device ON client_requests(device,expires);
       CREATE INDEX IF NOT EXISTS client_request_org ON client_requests(org,expires);
       CREATE TRIGGER IF NOT EXISTS forget_client_requests AFTER DELETE ON remote_devices BEGIN DELETE FROM client_requests WHERE device=OLD.id; END;").map_err(err)
}
fn checked(text: &str) -> Result<&str> {
    let text = text.trim();
    if text.is_empty() || text.len() > 32768 {
        return Err("Enter between 1 and 32768 bytes of text".into());
    }
    Ok(text)
}
struct Entry<'a> {
    org: &'a str,
    device: &'a str,
    thread: Option<&'a str>,
    id: Uuid,
    text: &'a str,
}
fn create(db: &Connection, entry: Entry<'_>, now: i64) -> Result<Value> {
    setup(db)?;
    let Entry {
        org,
        device,
        thread,
        id,
        text,
    } = entry;
    let text = checked(text)?;
    let id = id.to_string();
    db.execute("DELETE FROM client_requests WHERE expires<=? OR NOT EXISTS(SELECT 1 FROM remote_devices d WHERE d.id=client_requests.device)",[now]).map_err(err)?;
    if let Some(state)=db.query_row("SELECT state FROM client_requests WHERE id=? AND org=? AND device=? AND thread IS ? AND prompt=?",params![id,org,device,thread,text],|r|r.get::<_,String>(0)).optional().map_err(err)?{
        return Ok(json!({"id":id,"state":state}));
    }
    let reserved:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM client_requests WHERE id=?) OR (SELECT count(*) FROM client_requests WHERE device=?)>=128",params![id,device],|r|r.get(0)).map_err(err)?;
    if reserved {
        return Err("Request ID unavailable or device inbox is full".into());
    }
    db.execute("INSERT INTO client_requests(id,org,device,thread,prompt,state,expires) VALUES(?,?,?,?,?,'pending',?)",params![id,org,device,thread,text,now+super::store::TTL]).map_err(err)?;
    Ok(json!({"id":id,"state":"pending"}))
}
pub(super) fn incoming(
    db: &Connection,
    orgs: &[String],
    device: &str,
    thread: &str,
    id: Uuid,
    text: &str,
    now: i64,
) -> Result<Value> {
    let thread_org = store::require_thread(db, orgs, thread)?;
    create(
        db,
        Entry {
            org: &thread_org,
            device,
            thread: Some(thread),
            id,
            text,
        },
        now,
    )
}
pub(super) fn result(
    db: &Connection,
    orgs: &[String],
    device: &str,
    id: Uuid,
    now: i64,
) -> Result<Value> {
    setup(db)?;
    let sql = format!(
        "SELECT state,response FROM client_requests
        WHERE id=?1 AND device=?2 AND expires>?3 AND org IN ({})",
        store::placeholders(orgs, 4)
    );
    db.query_row(
        &sql,
        store::scoped_params([&id.to_string(), &device, &now], orgs),
        |r| {
            Ok(json!({
                "id":id,"state":r.get::<_,String>(0)?,"response":r.get::<_,Option<String>>(1)?
            }))
        },
    )
    .optional()
    .map_err(err)?
    .ok_or("Request is unavailable".into())
}
pub(super) fn inbox(db: &Connection, org: &str, now: i64) -> Result<Value> {
    setup(db)?;
    if !store::visible(db, org) {
        return Ok(json!([]));
    }
    let mut stmt = db
        .prepare(
            "SELECT q.id,q.prompt,q.state,q.response,q.thread,d.name,t.title,d.org
        FROM client_requests q JOIN remote_devices d ON d.id=q.device
        LEFT JOIN threads t ON t.id=q.thread AND t.space IN (SELECT id FROM spaces WHERE org=q.org)
        WHERE q.org=?1 AND q.expires>?2 AND d.expires>?2 ORDER BY q.rowid DESC",
        )
        .map_err(err)?;
    let mut rows = stmt.query(params![org, now]).map_err(err)?;
    let mut items = Vec::new();
    while let Some(r) = rows.next().map_err(err)? {
        let scope: String = r.get(7).map_err(err)?;
        if !store::decode_orgs(&scope).iter().any(|id| id == org) {
            continue;
        }
        items.push(json!({
            "id":r.get::<_,String>(0).map_err(err)?, "prompt":r.get::<_,String>(1).map_err(err)?,
            "state":r.get::<_,String>(2).map_err(err)?, "response":r.get::<_,Option<String>>(3).map_err(err)?,
            "thread":r.get::<_,Option<String>>(4).map_err(err)?, "device":r.get::<_,String>(5).map_err(err)?,
            "threadTitle":r.get::<_,Option<String>>(6).map_err(err)?
        }));
        if items.len() == 250 {
            break;
        }
    }
    Ok(Value::Array(items))
}

fn scoped_request(
    tx: &Connection,
    org: &str,
    id: Uuid,
    now: i64,
) -> Result<(String, String, String)> {
    let (state,thread,prompt,scope):(String,String,String,String)=tx.query_row(
        "SELECT q.state,q.thread,q.prompt,d.org FROM client_requests q JOIN remote_devices d ON d.id=q.device
        WHERE q.org=?1 AND q.id=?2 AND q.thread IS NOT NULL AND q.expires>?3 AND d.expires>?3",
        params![org,id.to_string(),now],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))
        .optional().map_err(err)?.ok_or("Request is unavailable")?;
    if !store::allows(tx, &scope, org) {
        return Err("Request is unavailable".into());
    }
    store::require_thread(tx, &[org.to_owned()], &thread)?;
    Ok((state, thread, prompt))
}

pub(super) fn accept(db: &mut Connection, org: &str, id: Uuid, now: i64) -> Result<Value> {
    setup(db)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let result = accept_in(&tx, org, id, now)?;
    tx.commit().map_err(err)?;
    Ok(result)
}
fn accept_in(tx: &Connection, org: &str, id: Uuid, now: i64) -> Result<Value> {
    let (state, thread, prompt) = scoped_request(tx, org, id, now)?;
    if state == "pending" {
        let changed=tx.execute("UPDATE threads SET draft=CASE WHEN draft='' THEN ?1 ELSE draft||char(10,10)||?1 END WHERE id=?2 AND length(cast(draft AS BLOB))+length(cast(?1 AS BLOB))+CASE WHEN draft='' THEN 0 ELSE 2 END<=32768",params![prompt,thread]).map_err(err)?;
        if changed != 1 {
            return Err("The combined draft exceeds 32 KiB".into());
        }
        tx.execute(
            "UPDATE client_requests SET state='accepted' WHERE id=?",
            [id.to_string()],
        )
        .map_err(err)?;
    }

    Ok(json!({"id":id,"state":if state=="pending" {"accepted"} else {&state}}))
}
pub(super) fn respond(
    db: &mut Connection,
    org: &str,
    id: Uuid,
    text: &str,
    now: i64,
) -> Result<Value> {
    setup(db)?;
    let text = checked(text)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    scoped_request(&tx, org, id, now)?;
    let ok = tx
        .execute(
            "UPDATE client_requests SET state='answered',response=?1 WHERE id=?2 AND org=?3
        AND (state='accepted' OR (state='answered' AND response=?1))",
            params![text, id.to_string(), org],
        )
        .map_err(err)?;
    if ok != 1 {
        return Err("Review this request first".into());
    }
    tx.commit().map_err(err)?;
    Ok(json!({"id":id,"state":"answered"}))
}
