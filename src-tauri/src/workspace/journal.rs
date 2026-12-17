use super::{error, required, rows, Result};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};

pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS journal_record_keys(key TEXT PRIMARY KEY,entry INTEGER NOT NULL UNIQUE REFERENCES journal(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('todo','journal','memo')),org TEXT NOT NULL,project TEXT REFERENCES spaces(id),day TEXT NOT NULL,tag TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,source INTEGER REFERENCES messages(id) ON DELETE SET NULL,evidence TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS journal_scope_date ON journal(org,day);";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    id: Option<i64>,
    kind: String,
    org: String,
    project: Option<String>,
    day: String,
    tag: String,
    title: String,
    body: String,
    source: Option<i64>,
    #[serde(rename = "sourceRef")]
    source_ref: Option<String>,
    #[serde(rename = "remindAt")]
    remind_at: Option<i64>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Filter {
    org: Option<String>,
    project: Option<String>,
    tag: String,
    start: String,
    end: String,
}

fn date(db: &Connection, input: &str) -> Result<()> {
    let valid: bool = db
        .query_row(
            "SELECT length(?1)=10 AND date(?1,'+0 days') IS ?1",
            [input],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !valid {
        return Err("Choose a valid calendar date.".into());
    }
    Ok(())
}
pub fn list(db: &Connection, f: Filter) -> Result<Value> {
    date(db, &f.start)?;
    date(db, &f.end)?;
    rows(db,
        "SELECT json_object('id',j.id,'kind',coalesce(c.kind,j.kind),'remindAt',c.due,'deliveredAt',c.delivered,
            'org',j.org,'project',j.project,'day',j.day,'tag',j.tag,'title',j.title,'body',j.body,
            'source',j.source,'sourceRef','msg:#'||j.source,'sourceThread',m.thread,'sourceSpace',t.space,
            'sourceArchived',coalesce(t.archived,0),'evidence',j.evidence)
         FROM journal j LEFT JOIN journal_captures c ON c.entry=j.id
         LEFT JOIN messages m ON j.source=m.id LEFT JOIN threads t ON t.id=m.thread
         WHERE (?1 IS NULL OR j.org=?1) AND (?2 IS NULL OR j.project=?2) AND (?3='' OR j.tag=?3)
         AND j.day BETWEEN ?4 AND ?5 ORDER BY j.day,j.id",
        params![f.org,f.project,f.tag,f.start,f.end])
}
pub fn save(db: &Connection, e: Entry) -> Result<Value> {
    date(db, &e.day)?;
    required(&e.org, 256)?;
    let title = required(&e.title, 256)?;
    if e.body.chars().count() > 64000 || e.tag.chars().count() > 120 {
        return Err("Entry is too long.".into());
    }
    if let Some(project) = &e.project {
        let allowed:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND kind='project' AND org=? AND connected=1)",params![project,e.org],|r|r.get(0)).map_err(error)?;
        if !allowed {
            return Err("The project is unavailable in this organization.".into());
        }
    }
    let source = message_source(e.source, e.source_ref.as_deref())?;
    if let Some(id) = source {
        validate_source(db, id, &e.org, e.project.as_deref())?;
    }
    let stored_kind = match e.kind.as_str() {
        "idea" | "reminder" | "memo" => "memo",
        "todo" => "todo",
        "journal" => "journal",
        _ => return Err("Unknown record type".into()),
    };
    let row = |r: &rusqlite::Row<'_>| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?));
    let (id, source) = match e.id {
        Some(id) => db.query_row(
            "UPDATE journal SET day=?,tag=?,title=?,body=?,source=coalesce(source,?)
             WHERE id=? AND org=? AND project IS ? AND kind=? RETURNING id,source",
            params![
                e.day,
                e.tag,
                title,
                e.body,
                source,
                id,
                e.org,
                e.project,
                stored_kind
            ],
            row,
        ),
        None => db.query_row(
            "INSERT INTO journal(kind,org,project,day,tag,title,body,source)
             VALUES(?,?,?,?,?,?,?,?) RETURNING id,source",
            params![
                stored_kind,
                e.org,
                e.project,
                e.day,
                e.tag,
                title,
                e.body,
                source
            ],
            row,
        ),
    }
    .map_err(error)?;
    super::reminders::save(db, id, &e.kind, e.remind_at, chrono::Utc::now().timestamp())?;
    Ok(saved_source(json!({"id":id}), source))
}

pub(crate) fn parse_reference(reference: &str) -> Result<(&str, i64)> {
    for prefix in ["msg:#", "journal:", "notice:"] {
        if let Some(raw) = reference.strip_prefix(prefix) {
            if let Ok(id) = raw.parse::<i64>() {
                if id > 0 && id.to_string() == raw {
                    return Ok((prefix, id));
                }
            }
        }
    }
    Err("Use msg:#<id>, journal:<id> or notice:<id> for sourceRef.".into())
}

fn message_source(source: Option<i64>, reference: Option<&str>) -> Result<Option<i64>> {
    let Some(reference) = reference else {
        return Ok(source);
    };
    let ("msg:#", id) = parse_reference(reference)? else {
        return Err("Journal entries link to messages with msg:#<id>.".into());
    };
    if source.is_some_and(|other| other != id) {
        return Err("source and sourceRef must identify the same message.".into());
    }
    Ok(Some(id))
}

fn validate_source(db: &Connection, source: i64, org: &str, project: Option<&str>) -> Result<()> {
    let allowed:bool=db.query_row(
        "SELECT EXISTS(SELECT 1 FROM messages m JOIN threads t ON m.thread=t.id JOIN spaces s ON t.space=s.id
         WHERE m.id=?1 AND m.internal=0 AND (s.org=?2 OR s.id='today') AND (s.kind<>'project' OR s.id=?3))",
        params![source,org,project],|r|r.get(0)).map_err(error)?;
    if !allowed {
        return Err("The source message belongs to another workspace.".into());
    }
    Ok(())
}

fn saved_source(mut saved: Value, source: Option<i64>) -> Value {
    if let Some(source) = source {
        saved["sourceRef"] = json!(format!("msg:#{source}"));
    }
    saved
}

pub(crate) fn save_with_source(
    db: &Connection,
    args: &Value,
    save: impl FnOnce() -> Result<Value>,
) -> Result<Value> {
    let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(error)?;
    let saved = save()?;
    let id = saved["id"].as_i64().ok_or("Missing journal id.")?;
    let (org, project, original): (String, Option<String>, Option<i64>) = tx
        .query_row(
            "SELECT org,project,source FROM journal WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(error)?;
    let reference = match &args["sourceRef"] {
        Value::Null => None,
        Value::String(value) => Some(value.as_str()),
        _ => return Err("sourceRef must be a message reference.".into()),
    };
    let source = message_source(original, reference)?;
    if let (None, Some(message)) = (original, source) {
        validate_source(&tx, message, &org, project.as_deref())?;
        tx.execute(
            "UPDATE journal SET source=? WHERE id=?",
            params![message, id],
        )
        .map_err(error)?;
    }
    let saved = saved_source(saved, source);
    tx.commit().map_err(error)?;
    Ok(saved)
}

pub(crate) fn list_with_sources(
    db: &Connection,
    list: impl FnOnce() -> Result<Value>,
) -> Result<Value> {
    let tx = Transaction::new_unchecked(db, TransactionBehavior::Deferred).map_err(error)?;
    let mut result = list()?;
    let records = result["records"]
        .as_array_mut()
        .ok_or("Missing journal records.")?;
    let ids: Vec<_> = records.iter().map(|row| row["id"].as_i64()).collect();
    let links = tx.prepare("SELECT i.key,j.source FROM json_each(?) i JOIN journal j ON j.id=i.value WHERE j.source IS NOT NULL")
        .map_err(error)?.query_map([json!(ids).to_string()],|r|Ok((r.get::<_,u32>(0)? as usize,r.get::<_,i64>(1)?)))
        .map_err(error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
    for (index, source) in links {
        records[index]["sourceRef"] = json!(format!("msg:#{source}"));
    }
    tx.commit().map_err(error)?;
    Ok(result)
}
