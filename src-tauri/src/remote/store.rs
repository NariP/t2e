use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
pub const TTL: i64 = 30 * 24 * 60 * 60;
use crate::err;
pub fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
pub(super) fn hash(secret: &str) -> String {
    crate::sha256_hex(secret.as_bytes())
}
fn encode_orgs(orgs: &[String]) -> Result<String> {
    if orgs.is_empty()
        || orgs
            .iter()
            .any(|org| org.trim().is_empty() || org.len() > 120)
    {
        return Err("Select one or more organizations".into());
    }
    serde_json::to_string(orgs).map_err(err)
}

pub(super) fn decode_orgs(raw: &str) -> Vec<String> {
    if raw.trim_start().starts_with('[') {
        if let Ok(orgs) = serde_json::from_str::<Vec<String>>(raw) {
            return orgs;
        }
    }
    if raw.trim().is_empty() {
        Vec::new()
    } else {
        vec![raw.to_owned()]
    }
}

pub(super) fn visible(db: &Connection, org: &str) -> bool {
    db.path()
        .and_then(|p| std::path::Path::new(p).parent())
        .is_none_or(|root| crate::today::dialogue::privacy(root, org).is_ok())
}

pub(super) fn visible_orgs(db: &Connection, raw: &str) -> Vec<String> {
    let mut orgs = decode_orgs(raw);
    orgs.retain(|org| visible(db, org));
    orgs
}

pub(super) fn allows(db: &Connection, raw: &str, org: &str) -> bool {
    decode_orgs(raw).iter().any(|id| id == org) && visible(db, org)
}

#[cfg(test)]
pub fn issue(db: &mut Connection, org: &str, writable: bool, time: i64) -> Result<(String, i64)> {
    issue_many(db, &[org.to_owned()], writable, time)
}

pub(super) fn issue_many(
    db: &mut Connection,
    orgs: &[String],
    writable: bool,
    time: i64,
) -> Result<(String, i64)> {
    let encoded = encode_orgs(orgs)?;
    let code = loop {
        let mut bytes = [0; 4];
        getrandom::getrandom(&mut bytes).map_err(err)?;
        let n = u32::from_le_bytes(bytes);
        const RANGE: u32 = 100_000_000;
        if n < u32::MAX / RANGE * RANGE {
            break format!("{:08}", n % RANGE);
        }
    };
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute("DELETE FROM remote_codes WHERE expires<=?1", [time])
        .map_err(err)?;
    let mut stmt = tx
        .prepare("SELECT digest,org_ids AS org FROM remote_codes")
        .map_err(err)?;
    let codes = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(stmt);
    for (digest, raw) in codes {
        if decode_orgs(&raw).iter().any(|org| orgs.contains(org)) {
            tx.execute("DELETE FROM remote_codes WHERE digest=?", [digest])
                .map_err(err)?;
        }
    }
    tx.execute(
        "INSERT INTO remote_codes(digest,org_ids,writable,expires) VALUES(?,?,?,?)",
        params![hash(&code), encoded, writable, time + 300],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok((code, time + 300))
}
pub fn pair(db: &mut Connection, code: &str, name: &str, time: i64) -> Result<String> {
    let code: String = code
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    if name.trim().is_empty()
        || name.chars().count() > 80
        || code.len() != 8
        || !code.bytes().all(|c| c.is_ascii_digit())
    {
        return Err("Invalid pairing request".into());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let Some((org, writable)) = take_code(&tx, &code, time)? else {
        tx.commit().map_err(err)?;
        return Err("Invalid or expired code".into());
    };
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    insert_device(
        &tx,
        &hash(&token),
        name.trim(),
        &encode_orgs(&decode_orgs(&org))?,
        writable,
        time,
    )?;
    tx.commit().map_err(err)?;
    Ok(token)
}
pub fn devices(db: &Connection) -> Result<Value> {
    let mut stmt = db
        .prepare(
            "SELECT id,name,org_ids AS org,writable,expires FROM remote_devices ORDER BY name,id",
        )
        .map_err(err)?;
    let rows = stmt
        .query_map([], |r| {
            let orgs = decode_orgs(&r.get::<_, String>(2)?);
            Ok(json!({
                "id":r.get::<_,String>(0)?, "name":r.get::<_,String>(1)?,
                "organization":orgs.first().cloned().unwrap_or_default(), "organizations":orgs,
                "writable":r.get::<_,bool>(3)?, "expires":r.get::<_,i64>(4)?
            }))
        })
        .map_err(err)?;
    Ok(Value::Array(
        rows.collect::<rusqlite::Result<_>>().map_err(err)?,
    ))
}
pub fn revoke(db: &mut Connection, id: &str) -> Result<()> {
    db.execute("DELETE FROM remote_devices WHERE id=?", [id])
        .map_err(err)?;
    Ok(())
}
pub fn pending_code(db: &Connection, now: i64) -> Result<Option<String>> {
    db.query_row(
        "SELECT digest FROM remote_codes WHERE expires>? ORDER BY rowid DESC LIMIT 1",
        [now],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}
pub fn invalidate_codes(db: &Connection) -> Result<()> {
    db.execute("DELETE FROM remote_codes", []).map_err(err)?;
    Ok(())
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    ClientRequest {
        #[serde(rename = "sessionId", alias = "thread")]
        thread_id: String,
        #[serde(rename = "requestId", alias = "id")]
        request_id: Uuid,
        text: String,
    },
    ClientResult {
        #[serde(rename = "requestId", alias = "id")]
        request_id: Uuid,
    },
    Identity,
    ScreenPack,
    Today {
        day: String,
    },
    Board,
    Notices,
    Decisions,
    Answer {
        #[serde(rename = "sessionId", alias = "thread")]
        thread_id: String,
        #[serde(rename = "decisionId", alias = "id")]
        decision_id: String,
        answer: String,
    },
    MarkRead {
        id: i64,
    },
    Threads,
    Read {
        #[serde(rename = "sessionId", alias = "id")]
        thread_id: String,
    },
    Draft {
        #[serde(rename = "sessionId", alias = "id")]
        thread_id: String,
        text: String,
    },
}
pub(super) fn require_thread(db: &Connection, orgs: &[String], id: &str) -> Result<String> {
    db.query_row(
        "SELECT s.org FROM threads t JOIN spaces s ON s.id=t.space_id
        WHERE t.id=?1 AND s.org IN (SELECT value FROM json_each(?2)) AND s.connected=1 AND t.archived=0",
        params![id, json!(orgs).to_string()],
        |r| r.get(0),
    )
        .optional()
        .map_err(err)?
        .ok_or_else(|| "Conversation outside device scope".into())
}

fn threads(db: &Connection, orgs: &[String]) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT t.id,t.title,s.kind,s.name,s.org FROM threads t JOIN spaces s ON s.id=t.space_id
        WHERE s.org IN (SELECT value FROM json_each(?1)) AND s.kind!='today' AND s.connected=1 AND t.archived=0 ORDER BY t.rowid DESC LIMIT 250",
    ).map_err(err)?;
    let rows=stmt.query_map([json!(orgs).to_string()],|r|Ok(json!({
        "id":r.get::<_,String>(0)?, "title":r.get::<_,String>(1)?, "kind":r.get::<_,String>(2)?,
        "space":r.get::<_,String>(3)?, "organization":r.get::<_,String>(4)?
    }))).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

pub(super) struct Device {
    pub id: String,
    pub orgs: Vec<String>,
    pub writable: bool,
}

pub(super) fn authenticate(db: &Connection, token: &str, time: i64) -> Result<Device> {
    if token.len() != 64 {
        return Err("Device disconnected".into());
    }
    authenticate_digest(db, &hash(token), time)
}
fn authenticate_digest(db: &Connection, digest: &str, time: i64) -> Result<Device> {
    let (raw,writable,id):(String,bool,String)=db.query_row(
        "UPDATE remote_devices SET expires=? WHERE digest=? AND expires>? RETURNING org_ids,writable,id",
        params![time+TTL,digest,time],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))
    ).optional().map_err(err)?.ok_or("Device disconnected")?;
    let orgs = visible_orgs(db, &raw);
    if orgs.is_empty() {
        return Err("Device disconnected".into());
    }
    Ok(Device { id, orgs, writable })
}
pub(super) fn logout(db: &Connection, token: &str) -> Result<()> {
    db.execute("DELETE FROM remote_devices WHERE digest=?", [hash(token)])
        .map_err(err)?;
    Ok(())
}
pub fn access(db: &mut Connection, token: &str, command: Command, time: i64) -> Result<Value> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let Device {
        id: device,
        orgs,
        writable,
    } = authenticate(&tx, token, time)?;
    if !writable && matches!(command, Command::ClientRequest { .. }) {
        return Err("Read-only device".into());
    }
    let answered = matches!(&command, Command::Answer { .. });
    let res = match command {
        Command::ClientResult { request_id } => {
            super::clients::result(&tx, &orgs, &device, request_id, time)?
        }
        Command::ClientRequest {
            thread_id,
            request_id,
            text,
        } => super::clients::incoming(&tx, &orgs, &device, &thread_id, request_id, &text, time)?,
        Command::ScreenPack => crate::language::Language::for_database(&tx)
            .phone_pack(true)
            .unwrap_or(Value::Null),
        Command::Identity => {
            let language = crate::language::Language::for_database(&tx);
            let mut row = json!({"organization":orgs.first(),"organizations":orgs,"writable":writable,"language":language.code()});
            if let Some(pack) = language.phone_pack(false) {
                row["pack"] = pack;
            }
            row
        }
        Command::Today { day } => {
            json!({"writable":writable,"items":super::dashboard::today(&tx,&orgs,&day)?})
        }
        Command::Board => json!({"writable":writable,"items":super::dashboard::board(&tx,&orgs)?}),
        Command::Notices => {
            json!({"writable":writable,"items":super::dashboard::notices(&tx,&orgs)?})
        }
        Command::MarkRead { id } => {
            if !writable {
                return Err("Read-only device".into());
            }
            super::dashboard::mark_read(&tx, &orgs, id)?
        }

        Command::Decisions => {
            let mut items = crate::workspace::model::decisions::pending(&tx, None, None)?;
            if let Some(rows) = items.as_array_mut() {
                rows.retain(|item| orgs.iter().any(|org| item["org"] == org.as_str()));
            }
            json!({"writable":writable,"items":items})
        }
        Command::Answer {
            thread_id,
            decision_id,
            answer,
        } => {
            if !writable {
                return Err("Read-only device".into());
            }
            require_thread(&tx, &orgs, &thread_id)?;
            match crate::workspace::model::decisions::answer_in_tx(
                &tx,
                &thread_id,
                &decision_id,
                &answer,
            )? {
                crate::workspace::model::decisions::Resolution::Done(value) => value,
                crate::workspace::model::decisions::Resolution::Expired(message) => {
                    tx.commit().map_err(err)?;
                    return Err(message);
                }
            }
        }
        Command::Threads => {
            json!({"organization":orgs.first(),"organizations":orgs,"writable":writable,"threads":threads(&tx,&orgs)?})
        }
        Command::Read { thread_id } => {
            require_thread(&tx, &orgs, &thread_id)?;
            let mut stmt=tx.prepare("SELECT role,substr(body,1,32768),request FROM (SELECT role,body,request,id FROM messages WHERE internal=0 AND thread_id=? ORDER BY id DESC LIMIT 80) ORDER BY id").map_err(err)?;
            let rows = stmt
                .query_map([&thread_id], |r| {
                    Ok(json!({"role":r.get::<_,String>(0)?,"text":r.get::<_,String>(1)?,"request":r.get::<_,Option<String>>(2)?}))
                })
                .map_err(err)?;
            let draft: String = tx
                .query_row("SELECT draft FROM threads WHERE id=?", [&thread_id], |r| {
                    r.get(0)
                })
                .map_err(err)?;
            let messages = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
            let queue = crate::workspace::model::followups::visible(&tx, &thread_id)?;
            json!({"messages":messages,"followUps":queue,"draft":draft,"writable":writable})
        }
        Command::Draft { thread_id, text } => {
            if !writable {
                return Err("Read-only device".into());
            }
            if text.len() > 32768 {
                return Err("Draft is too long".into());
            }
            require_thread(&tx, &orgs, &thread_id)?;
            tx.execute(
                "UPDATE threads SET draft=? WHERE id=?",
                params![text, thread_id],
            )
            .map_err(err)?;
            json!({"saved":true})
        }
    };
    tx.commit().map_err(err)?;
    if answered {
        if let Some(root) = db.path().and_then(|p| std::path::Path::new(p).parent()) {
            crate::jobs::notify_wakes(root);
        }
    }
    Ok(res)
}

fn take_code(tx: &Connection, code: &str, time: i64) -> Result<Option<(String, bool)>> {
    let key = hash(code);
    let matched: Option<(String, bool)> = tx
        .query_row(
            "DELETE FROM remote_codes WHERE digest=? AND expires>? RETURNING org_ids,writable",
            params![key, time],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    if matched.is_none() {
        tx.execute(
            "UPDATE remote_codes SET attempts=attempts+1 WHERE expires>?",
            [time],
        )
        .map_err(err)?;
        tx.execute(
            "DELETE FROM remote_codes WHERE attempts>=5 OR expires<=?",
            [time],
        )
        .map_err(err)?;
    }
    Ok(matched)
}
#[derive(Debug)]
pub(super) struct ExternalDevice {
    pub id: String,
    pub orgs: Vec<String>,
    pub writable: bool,
}

pub(super) fn consume_pairing_code(
    db: &mut Connection,
    code: &str,
    now: i64,
) -> Result<(Vec<String>, bool)> {
    let normalized: String = code
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let valid = normalized.len() == 8 && normalized.bytes().all(|c| c.is_ascii_digit());
    let result = take_code(&tx, if valid { &normalized } else { "" }, now)?;
    tx.commit().map_err(err)?;
    let (raw, writable) = result.ok_or("Invalid or expired code")?;
    let orgs = decode_orgs(&raw);
    encode_orgs(&orgs)?;
    Ok((orgs, writable))
}

pub(super) fn random_secret() -> Result<String> {
    use base64::Engine;
    let mut bytes = [0; 32];
    getrandom::getrandom(&mut bytes).map_err(err)?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
}

fn external_digest(secret: &str, issuer: Option<&str>) -> Result<String> {
    match issuer {
        Some(iss) if iss.is_empty() || iss.contains('\0') => Err("Invalid issuer".into()),
        Some(iss) => Ok(hash(&format!("poppy\0{iss}\0{secret}"))),
        None => Ok(hash(&format!("mcp\0{secret}"))),
    }
}

pub(super) fn issue_external_device(
    db: &mut Connection,
    name: &str,
    orgs: &[String],
    writable: bool,
    poppy_issuer: Option<&str>,
    now: i64,
) -> Result<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err("Invalid label".into());
    }
    let secret = random_secret()?;
    let prefix = if poppy_issuer.is_some() {
        "t2e_p1_"
    } else {
        "t2e_m1_"
    };
    insert_device(
        db,
        &external_digest(&secret, poppy_issuer)?,
        name,
        &encode_orgs(orgs)?,
        writable,
        now,
    )?;
    Ok(format!("{prefix}{secret}"))
}

pub(super) fn verify_external_token(
    db: &mut Connection,
    raw_token: &str,
    verified_poppy_issuer: Option<&str>,
    now: i64,
) -> Result<ExternalDevice> {
    let digest = if let Some(secret) = raw_token.strip_prefix("t2e_p1_") {
        external_digest(
            secret,
            Some(verified_poppy_issuer.ok_or("Missing session")?),
        )?
    } else if let Some(secret) = raw_token.strip_prefix("t2e_m1_") {
        external_digest(secret, None)?
    } else {
        return Err("Invalid bearer".into());
    };
    let Device { id, orgs, writable } = authenticate_digest(db, &digest, now)?;
    Ok(ExternalDevice { id, orgs, writable })
}

fn insert_device(
    db: &Connection,
    digest: &str,
    name: &str,
    encoded: &str,
    writable: bool,
    time: i64,
) -> Result<()> {
    db.execute(
        "INSERT INTO remote_devices(id,digest,name,org_ids,writable,expires) VALUES(?,?,?,?,?,?)",
        params![
            Uuid::new_v4().to_string(),
            digest,
            name,
            encoded,
            writable,
            time + TTL
        ],
    )
    .map_err(err)?;
    Ok(())
}
