use super::{error, required, rows, Result};
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};

pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('todo','journal','memo')),org TEXT NOT NULL,project TEXT REFERENCES spaces(id),day TEXT NOT NULL,tag TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,source INTEGER REFERENCES messages(id) ON DELETE SET NULL,evidence TEXT NOT NULL DEFAULT '');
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
    rows(db,"SELECT json_object('id',j.id,'kind',coalesce(c.kind,j.kind),'remindAt',c.due,'deliveredAt',c.delivered,'org',j.org,'project',j.project,'day',j.day,'tag',j.tag,'title',j.title,'body',j.body,'source',j.source,'sourceThread',m.thread,'sourceSpace',t.space,'sourceArchived',coalesce(t.archived,0),'evidence',j.evidence) FROM journal j LEFT JOIN journal_captures c ON c.entry=j.id LEFT JOIN messages m ON j.source=m.id LEFT JOIN threads t ON t.id=m.thread WHERE (?1 IS NULL OR j.org=?1) AND (?2 IS NULL OR j.project=?2) AND (?3='' OR j.tag=?3) AND j.day BETWEEN ?4 AND ?5 ORDER BY j.day,j.id",params![f.org,f.project,f.tag,f.start,f.end])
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
    if let Some(source) = e.source {
        let allowed:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM messages m JOIN threads t ON m.thread=t.id JOIN spaces s ON t.space=s.id WHERE m.id=?1 AND (s.org=?2 OR s.id='today') AND (s.kind<>'project' OR s.id=?3))",params![source,e.org,e.project],|r|r.get(0)).map_err(error)?;
        if !allowed {
            return Err("The source message belongs to another workspace.".into());
        }
    }
    let stored_kind = match e.kind.as_str() {
        "idea" | "reminder" | "memo" => "memo",
        "todo" => "todo",
        "journal" => "journal",
        _ => return Err("Unknown record type".into()),
    };
    let id:i64=match e.id{
        Some(id)=>db.query_row("UPDATE journal SET day=?,tag=?,title=?,body=? WHERE id=? AND org=? AND project IS ? AND kind=? RETURNING id",params![e.day,e.tag,title,e.body,id,e.org,e.project,stored_kind],|r|r.get(0)).map_err(error)?,
        None=>db.query_row("INSERT INTO journal(kind,org,project,day,tag,title,body,source) VALUES(?,?,?,?,?,?,?,?) RETURNING id",params![stored_kind,e.org,e.project,e.day,e.tag,title,e.body,e.source],|r|r.get(0)).map_err(error)?,
    };
    super::reminders::save(db, id, &e.kind, e.remind_at, chrono::Utc::now().timestamp())?;
    Ok(json!({"id":id}))
}
