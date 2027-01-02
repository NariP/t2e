use crate::clock;
use chrono::{DateTime, Days, NaiveDate, NaiveTime};
use chrono_tz::Tz;
use rusqlite::{params, Connection};
use serde_json::{json, Value};

fn start(day: NaiveDate, zone: Tz) -> Result<DateTime<Tz>, String> {
    clock::resolve(day.and_time(NaiveTime::MIN), zone)
        .ok_or_else(|| "Invalid local calendar day.".into())
}

pub fn bounds(day: NaiveDate, zone: Tz) -> Result<Value, String> {
    let end = day
        .checked_add_days(Days::new(1))
        .ok_or("Calendar day out of range.")?;
    Ok(json!({"timeMin":start(day, zone)?.to_rfc3339(),"timeMax":start(end, zone)?.to_rfc3339()}))
}
pub struct Fields {
    pub external: String,
    pub title: String,
    pub place: String,
    pub when: String,
    pub starts: i64,
    pub ends: Option<i64>,
    pub all_day: Option<String>,
}
pub fn fields(raw: &Value, zone: Tz) -> Result<Fields, String> {
    let calendar = raw["calendarId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Missing calendar ID.")?;
    let id = raw["eventId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Missing event ID.")?;
    let external =
        crate::sha256_hex(serde_json::to_vec(&(calendar, id)).map_err(|e| e.to_string())?);
    let place = raw["calendarName"].as_str().unwrap_or(calendar).to_owned();
    let name = raw["summary"]
        .as_str()
        .unwrap_or("Calendar event")
        .to_owned();
    let clock = |v: &Value| {
        v["dateTime"]
            .as_str()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.with_timezone(&zone))
    };
    let (when, starts, ends, all_day) = if let Some(date) = raw["start"]["date"].as_str() {
        let day = NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map_err(|_| "Invalid all-day event date.")?;
        (
            format!("All day · {date}"),
            start(day, zone)?.timestamp(),
            None,
            Some(date.to_owned()),
        )
    } else if let Some(time) = clock(&raw["start"]) {
        let end = clock(&raw["end"]);
        let display = time.format("%H:%M").to_string();
        (
            match &end {
                Some(end) => format!("{display}–{}", end.format("%H:%M")),
                None => display,
            },
            time.timestamp(),
            end.map(|stamp| stamp.timestamp()),
            None,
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
        ends,
        all_day,
    })
}
pub fn status(db: &Connection, id: &str, day: NaiveDate, ok: bool) -> Result<(), String> {
    db.execute(
        "INSERT INTO inbox_calendar_runs(inbox_source_id,day,ok) VALUES(?1,?2,?3)
        ON CONFLICT(inbox_source_id) DO UPDATE SET day=excluded.day,ok=excluded.ok",
        params![id, day.to_string(), ok],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
pub fn agenda(db: &Connection, orgs: &[String], today: NaiveDate) -> Result<Value, String> {
    let today = today.to_string();
    let selected = serde_json::to_string(orgs).map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare(
            "WITH sorted AS (
            SELECT n.id,n.title,n.place,n.body,c.starts,c.end_at,c.all_day,n.inbox_source_id AS source,s.org,n.unread,
                   row_number() OVER (PARTITION BY n.external ORDER BY n.id) AS duplicate
              FROM inbox_calendar_snapshot c
              JOIN notices n ON n.id=c.notice_id
              JOIN inbox_sources s ON s.id=n.inbox_source_id
              JOIN inbox_calendar_runs r ON r.inbox_source_id=s.id
             WHERE s.org IN (SELECT value FROM json_each(?1))
               AND c.day=?2 AND r.day=c.day AND r.ok=1
        )
        SELECT id,title,place,body,source,org,starts,unread,end_at,all_day FROM sorted WHERE duplicate=1 ORDER BY starts,title,id",
        )
        .map_err(|e| e.to_string())?;
    let events = stmt
        .query_map(params![selected, today], |r| {
            Ok(json!({
                "id":r.get::<_,i64>(0)?, "title":r.get::<_,String>(1)?,
                "place":r.get::<_,String>(2)?, "when":r.get::<_,String>(3)?, "source":r.get::<_,String>(4)?,
                "org":r.get::<_,String>(5)?, "starts":r.get::<_,i64>(6)?, "read":!r.get::<_,bool>(7)?,
                "ends":r.get::<_,Option<i64>>(8)?, "allDay":r.get::<_,Option<String>>(9)?
            }))
        })
        .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
        .map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare(
            "SELECT s.name FROM inbox_sources s
        LEFT JOIN inbox_calendar_runs r ON r.inbox_source_id=s.id
        WHERE s.org IN (SELECT value FROM json_each(?1))
          AND json_extract(s.config,'$.service')='calendar'
          AND (r.day IS NULL OR r.day<>?2 OR r.ok=0)
        ORDER BY s.name,s.id",
        )
        .map_err(|e| e.to_string())?;
    let unavailable = stmt
        .query_map(params![selected, today], |r| r.get::<_, String>(0))
        .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
        .map_err(|e| e.to_string())?;
    Ok(json!({"events":events,"unavailable":unavailable}))
}
