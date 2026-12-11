use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
pub const TTL: i64 = 30 * 24 * 60 * 60;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
pub(super) fn hash(secret: &str) -> String {
    format!("{:x}", Sha256::digest(secret.as_bytes()))
}
pub(super) fn schema(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS remote_codes(digest TEXT PRIMARY KEY,org TEXT NOT NULL,writable INTEGER NOT NULL,expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS remote_devices(id TEXT PRIMARY KEY,digest TEXT NOT NULL UNIQUE,name TEXT NOT NULL,org TEXT NOT NULL,writable INTEGER NOT NULL,expires INTEGER NOT NULL);").map_err(err)
}
pub fn issue(db: &mut Connection, org: &str, writable: bool, time: i64) -> Result<(String, i64)> {
    if org.trim().is_empty() || org.len() > 120 {
        return Err("Select one organization".into());
    }
    schema(db)?;
    let code = Uuid::new_v4().simple().to_string()[..12].to_owned();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute(
        "DELETE FROM remote_codes WHERE expires<=?1 OR org=?2",
        params![time, org],
    )
    .map_err(err)?;
    tx.execute(
        "INSERT INTO remote_codes VALUES(?,?,?,?)",
        params![hash(&code), org, writable, time + 300],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok((code, time + 300))
}
pub fn pair(db: &mut Connection, code: &str, name: &str, time: i64) -> Result<String> {
    if name.trim().is_empty() || name.chars().count() > 80 || code.len() != 12 {
        return Err("Invalid pairing request".into());
    }
    schema(db)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let key = hash(code);
    let (org, writable): (String, bool) = tx
        .query_row(
            "DELETE FROM remote_codes WHERE digest=? AND expires>? RETURNING org,writable",
            params![key, time],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?
        .ok_or("Invalid or expired code")?;
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    tx.execute(
        "INSERT INTO remote_devices VALUES(?,?,?,?,?,?)",
        params![
            Uuid::new_v4().to_string(),
            hash(&token),
            name.trim(),
            org,
            writable,
            time + TTL
        ],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(token)
}
pub fn devices(db: &Connection) -> Result<Value> {
    schema(db)?;
    let mut stmt = db
        .prepare("SELECT id,name,org,writable,expires FROM remote_devices ORDER BY name,id")
        .map_err(err)?;
    let rows=stmt.query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"organization":r.get::<_,String>(2)?,"writable":r.get::<_,bool>(3)?,"expires":r.get::<_,i64>(4)?}))).map_err(err)?;
    Ok(Value::Array(
        rows.collect::<rusqlite::Result<_>>().map_err(err)?,
    ))
}
pub fn revoke(db: &mut Connection, id: &str) -> Result<()> {
    schema(db)?;
    db.execute("DELETE FROM remote_devices WHERE id=?", [id])
        .map_err(err)?;
    Ok(())
}
pub fn pending_code(db: &Connection, now: i64) -> Result<Option<String>> {
    schema(db)?;
    db.query_row(
        "SELECT digest FROM remote_codes WHERE expires>? ORDER BY rowid DESC LIMIT 1",
        [now],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}
pub fn invalidate_codes(db: &Connection) -> Result<()> {
    schema(db)?;
    db.execute("DELETE FROM remote_codes", []).map_err(err)?;
    Ok(())
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    ClientRequest {
        thread: String,
        id: Uuid,
        text: String,
    },
    ClientResult {
        id: Uuid,
    },
    Identity,
    Today {
        day: String,
    },
    Board,
    Notices,
    Decisions,
    Deployments,
    Answer {
        thread: String,
        id: String,
        answer: String,
    },
    MarkRead {
        id: i64,
    },
    Threads,
    Read {
        id: String,
    },
    Draft {
        id: String,
        text: String,
    },
}
pub(super) fn require_thread(db: &Connection, org: &str, id: &str) -> Result<()> {
    let scope:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND s.org=? AND s.connected=1 AND t.archived=0)",params![id,org],|r|r.get(0)).map_err(err)?;
    if !scope {
        return Err("Conversation outside device scope".into());
    }
    Ok(())
}
pub fn access(db: &mut Connection, token: &str, command: Command, time: i64) -> Result<Value> {
    if token.len() != 64 {
        return Err("Device disconnected".into());
    }
    schema(db)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let digest = hash(token);
    let (org, writable, device): (String, bool, String) = tx
        .query_row(
            "SELECT org,writable,id FROM remote_devices WHERE digest=? AND expires>?",
            params![digest, time],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(err)?
        .ok_or("Device disconnected")?;
    if !writable && matches!(command, Command::ClientRequest { .. }) {
        return Err("Read-only device".into());
    }
    let answered = matches!(&command, Command::Answer { .. });
    let res = match command {
        Command::ClientResult { id } => super::clients::result(&tx, &org, &device, id, time)?,
        Command::ClientRequest { thread, id, text } => {
            super::clients::incoming(&tx, &org, &device, &thread, id, &text, time)?
        }
        Command::Deployments => {
            json!({"writable":writable,"items":super::deploy::tickets(&tx,token,time)?})
        }
        Command::Identity => json!({"organization":org,"writable":writable}),
        Command::Today { day } => {
            json!({"writable":writable,"items":super::dashboard::today(&tx,&org,&day)?})
        }
        Command::Board => json!({"writable":writable,"items":super::dashboard::board(&tx,&org)?}),
        Command::Notices => {
            crate::inbox::model::setup(&tx)?;
            json!({"writable":writable,"items":super::dashboard::notices(&tx,&org)?})
        }
        Command::MarkRead { id } => {
            if !writable {
                return Err("Read-only device".into());
            }
            crate::inbox::model::setup(&tx)?;
            super::dashboard::mark_read(&tx, &org, id)?
        }

        Command::Decisions => {
            json!({"writable":writable,"items":crate::workspace::model::decisions::pending(&tx,Some(&org),None)?})
        }
        Command::Answer { thread, id, answer } => {
            if !writable {
                return Err("Read-only device".into());
            }
            require_thread(&tx, &org, &thread)?;
            match crate::workspace::model::decisions::answer_in_tx(&tx, &thread, &id, &answer)? {
                crate::workspace::model::decisions::Resolution::Done(value) => value,
                crate::workspace::model::decisions::Resolution::Expired(message) => {
                    tx.commit().map_err(err)?;
                    return Err(message);
                }
            }
        }
        Command::Threads => {
            let mut stmt=tx.prepare("SELECT t.id,t.title,s.kind,s.name FROM threads t JOIN spaces s ON s.id=t.space WHERE s.org=? AND s.connected=1 AND t.archived=0 ORDER BY t.rowid DESC LIMIT 250").map_err(err)?;
            let rows=stmt.query_map([&org],|r|Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"kind":r.get::<_,String>(2)?,"space":r.get::<_,String>(3)?}))).map_err(err)?;
            json!({"organization":org,"writable":writable,"threads":rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?})
        }
        Command::Read { id } => {
            require_thread(&tx, &org, &id)?;
            let mut stmt=tx.prepare("SELECT role,substr(body,1,32768),request FROM (SELECT role,body,request,id FROM messages WHERE thread=? ORDER BY id DESC LIMIT 80) ORDER BY id").map_err(err)?;
            let rows = stmt
                .query_map([&id], |r| {
                    Ok(json!({"role":r.get::<_,String>(0)?,"text":r.get::<_,String>(1)?,"request":r.get::<_,Option<String>>(2)?}))
                })
                .map_err(err)?;
            let draft: String = tx
                .query_row("SELECT draft FROM threads WHERE id=?", [&id], |r| r.get(0))
                .map_err(err)?;
            let messages = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
            let queue = crate::workspace::model::followups::list(&tx, &id)?;
            json!({"messages":messages,"followUps":queue,"draft":draft,"writable":writable})
        }
        Command::Draft { id, text } => {
            if !writable {
                return Err("Read-only device".into());
            }
            if text.len() > 32768 {
                return Err("Draft is too long".into());
            }
            let count=tx.execute("UPDATE threads SET draft=? WHERE id=? AND archived=0 AND space IN (SELECT id FROM spaces WHERE org=? AND connected=1)",params![text,id,org]).map_err(err)?;
            if count != 1 {
                return Err("Conversation outside device scope".into());
            }
            json!({"saved":true})
        }
    };
    tx.execute(
        "UPDATE remote_devices SET expires=? WHERE digest=?",
        params![time + TTL, digest],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    if answered {
        if let Some(root) = db.path().and_then(|p| std::path::Path::new(p).parent()) {
            crate::jobs::notify_wakes(root);
        }
    }
    Ok(res)
}
