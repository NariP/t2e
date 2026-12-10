use chrono::{DateTime, Days, Local, NaiveDate, TimeZone};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

fn start(day: NaiveDate) -> Result<DateTime<Local>, String> {
    (0..24)
        .find_map(|hour| {
            Local
                .from_local_datetime(&day.and_hms_opt(hour, 0, 0)?)
                .earliest()
        })
        .ok_or_else(|| "Invalid local calendar day.".into())
}
pub fn bounds(day: NaiveDate) -> Result<Value, String> {
    let end = day
        .checked_add_days(Days::new(1))
        .ok_or("Calendar day out of range.")?;
    Ok(json!({"timeMin":start(day)?.to_rfc3339(),"timeMax":start(end)?.to_rfc3339()}))
}
pub struct Fields {
    pub external: String,
    pub title: String,
    pub place: String,
    pub when: String,
    pub starts: i64,
}
pub fn fields(raw: &Value) -> Result<Fields, String> {
    let calendar = raw["calendarId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Missing calendar ID.")?;
    let id = raw["eventId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Missing event ID.")?;
    let external = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(calendar, id)).map_err(|e| e.to_string())?)
    );
    let place = raw["calendarName"].as_str().unwrap_or(calendar).to_owned();
    let name = raw["summary"]
        .as_str()
        .unwrap_or("Calendar event")
        .to_owned();
    let clock = |v: &Value| {
        v["dateTime"]
            .as_str()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.with_timezone(&Local))
    };
    let (when, starts) = if let Some(date) = raw["start"]["date"].as_str() {
        let day = NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map_err(|_| "Invalid all-day event date.")?;
        (format!("All day · {date}"), start(day)?.timestamp())
    } else if let Some(time) = clock(&raw["start"]) {
        let display = time.format("%H:%M").to_string();
        (
            match clock(&raw["end"]) {
                Some(end) => format!("{display}–{}", end.format("%H:%M")),
                None => display,
            },
            time.timestamp(),
        )
    } else {
        return Err("Calendar event has no start time.".into());
    };
    Ok(Fields {
        external,
        title: name,
        place,
        when,
        starts,
    })
}
pub fn setup(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS inbox_calendar_snapshot(
            notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE,
            day TEXT NOT NULL,
            starts INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS inbox_calendar_runs(
            source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE,
            day TEXT NOT NULL,
            ok INTEGER NOT NULL
        );",
    )?;
    let has_start = |db: &Connection| -> rusqlite::Result<bool> {
        db.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('inbox_calendar_snapshot') WHERE name='starts')",[],|r|r.get(0))
    };
    if !has_start(db)? {
        let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
        if !has_start(&tx)? {
            tx.execute_batch(
                "ALTER TABLE inbox_calendar_snapshot ADD COLUMN starts INTEGER NOT NULL DEFAULT 0",
            )?;
        }
        tx.commit()?;
    }
    Ok(())
}
pub fn status(db: &Connection, id: &str, day: NaiveDate, ok: bool) -> Result<(), String> {
    db.execute(
        "INSERT INTO inbox_calendar_runs(source,day,ok) VALUES(?1,?2,?3)
        ON CONFLICT(source) DO UPDATE SET day=excluded.day,ok=excluded.ok",
        params![id, day.to_string(), ok],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
pub fn agenda(db: &Connection, orgs: &[String]) -> Result<Value, String> {
    let selected = serde_json::to_string(orgs).map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare(
            "WITH sorted AS (
            SELECT n.id,n.title,n.place,n.body,c.starts,n.source,s.org,n.unread,
                   row_number() OVER (PARTITION BY n.external ORDER BY n.id) AS duplicate
              FROM inbox_calendar_snapshot c
              JOIN notices n ON n.id=c.notice
              JOIN inbox_sources s ON s.id=n.source
              JOIN inbox_calendar_runs r ON r.source=s.id
             WHERE s.org IN (SELECT value FROM json_each(?1))
               AND c.day=date('now','localtime') AND r.day=c.day AND r.ok=1
        )
        SELECT id,title,place,body,source,org,starts,unread FROM sorted WHERE duplicate=1 ORDER BY starts,title,id",
        )
        .map_err(|e| e.to_string())?;
    let events = stmt
        .query_map([&selected], |r| {
            Ok(json!({
                "id":r.get::<_,i64>(0)?, "title":r.get::<_,String>(1)?,
                "place":r.get::<_,String>(2)?, "when":r.get::<_,String>(3)?, "source":r.get::<_,String>(4)?,
                "org":r.get::<_,String>(5)?, "starts":r.get::<_,i64>(6)?, "read":!r.get::<_,bool>(7)?
            }))
        })
        .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
        .map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare(
            "SELECT s.name FROM inbox_sources s
        LEFT JOIN inbox_calendar_runs r ON r.source=s.id
        WHERE s.org IN (SELECT value FROM json_each(?1))
          AND json_extract(s.config,'$.service')='calendar'
          AND (r.day IS NULL OR r.day!=date('now','localtime') OR r.ok=0)
        ORDER BY s.name,s.id",
        )
        .map_err(|e| e.to_string())?;
    let unavailable = stmt
        .query_map([selected], |r| r.get::<_, String>(0))
        .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
        .map_err(|e| e.to_string())?;
    Ok(json!({"events":events,"unavailable":unavailable}))
}
