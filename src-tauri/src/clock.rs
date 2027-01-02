use crate::{err, profile::ProfileRoot};
use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use chrono_tz::{GapInfo, Tz};
use rusqlite::Connection;
use serde_json::json;
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};

const SETTINGS: &str = "time-zone";
const REAL_CLOCK: i64 = i64::MIN;
#[cfg(not(test))]
const AT_START: i64 = REAL_CLOCK;
#[cfg(test)]
const AT_START: i64 = crate::test_support::NOW;
static HELD_AT: AtomicI64 = AtomicI64::new(AT_START);

pub fn hold_at(instant: i64) {
    HELD_AT.store(instant, Ordering::Relaxed);
}

fn held() -> Option<i64> {
    Some(HELD_AT.load(Ordering::Relaxed)).filter(|at| *at != REAL_CLOCK)
}

pub(crate) fn now() -> i64 {
    held().unwrap_or_else(|| Utc::now().timestamp())
}

pub(crate) fn moment() -> DateTime<Utc> {
    held()
        .and_then(|at| DateTime::from_timestamp(at, 0))
        .unwrap_or_else(Utc::now)
}

pub(crate) fn follow_in_sql(db: &Connection) -> rusqlite::Result<()> {
    use rusqlite::functions::FunctionFlags;
    if held().is_none() {
        return Ok(());
    }
    db.create_scalar_function(
        "unixepoch",
        0,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_INNOCUOUS,
        |_| Ok(now()),
    )
}

pub(crate) fn parse(name: &str) -> Result<Tz, String> {
    name.trim()
        .parse()
        .map_err(|_| "Choose a valid IANA time zone (for example, America/New_York).".into())
}

pub(crate) fn system_zone() -> Option<Tz> {
    iana_time_zone::get_timezone()
        .ok()
        .and_then(|name| parse(&name).ok())
}

fn saved_zone(root: &Path) -> Option<Tz> {
    let saved = ProfileRoot(root.to_owned()).read(SETTINGS).ok().flatten()?;
    parse(saved["iana"].as_str()?).ok()
}

fn refresh(root: &Path, detected: Option<Tz>) -> Result<(Tz, bool), String> {
    let saved = saved_zone(root);
    let zone = detected.or(saved).unwrap_or(Tz::UTC);
    if saved != Some(zone) {
        ProfileRoot(root.to_owned())
            .write(SETTINGS, &json!({"iana": zone.name()}))
            .map_err(err)?;
    }
    Ok((zone, detected.is_none() && saved.is_none()))
}

pub fn refresh_user_zone(root: &Path) -> Result<(Tz, bool), String> {
    refresh(root, system_zone())
}

pub(crate) fn user_zone(root: &Path) -> Tz {
    saved_zone(root).or_else(system_zone).unwrap_or(Tz::UTC)
}

pub(crate) fn zone_for(db: &Connection) -> Tz {
    if let Some(root) = db
        .path()
        .and_then(|path| Path::new(path).parent())
        .filter(|root| !root.as_os_str().is_empty())
    {
        return user_zone(root);
    }
    system_zone().unwrap_or(Tz::UTC)
}

pub(crate) fn scheduled_zone(name: Option<&str>, default: Tz) -> Result<Tz, String> {
    match name.map(str::trim).filter(|name| !name.is_empty()) {
        None | Some("local") => Ok(default),
        Some(name) => parse(name),
    }
}

pub(crate) fn at(instant: i64, zone: Tz) -> Option<DateTime<Tz>> {
    DateTime::from_timestamp(instant, 0).map(|value| value.with_timezone(&zone))
}

pub(crate) fn day_of(instant: i64, zone: Tz) -> Option<NaiveDate> {
    at(instant, zone).map(|value| value.date_naive())
}

pub(crate) fn today(root: &Path) -> NaiveDate {
    moment().with_timezone(&user_zone(root)).date_naive()
}

pub(crate) fn date_now(db: &Connection) -> NaiveDate {
    moment().with_timezone(&zone_for(db)).date_naive()
}

pub(crate) fn local_now(db: &Connection) -> DateTime<Tz> {
    moment().with_timezone(&zone_for(db))
}

pub(crate) fn resolve(wall: NaiveDateTime, zone: Tz) -> Option<DateTime<Tz>> {
    wall.and_local_timezone(zone)
        .earliest()
        .or_else(|| GapInfo::new(&wall, &zone)?.end)
}

pub(crate) fn next_at(wall: NaiveDateTime, zone: Tz, after: i64) -> Option<i64> {
    resolve(wall, zone)
        .map(|stamp| stamp.timestamp())
        .filter(|at| *at > after)
}

pub(crate) fn stamp(day: NaiveDate, time: NaiveTime, zone: Tz) -> Result<i64, String> {
    resolve(day.and_time(time), zone)
        .map(|stamp| stamp.timestamp())
        .ok_or_else(|| "Scheduled time is unavailable in this time zone.".to_owned())
}

pub(crate) fn day_is_due(last: Option<&str>, today: &str) -> bool {
    last.is_none_or(|last| last < today)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn s5_saved_zone_drives_the_calendar_and_survives_detection_failure() {
        let root = tempfile::tempdir().unwrap();
        let zone = parse("Asia/Seoul").unwrap();
        assert_eq!(refresh(root.path(), Some(zone)).unwrap(), (zone, false));
        assert_eq!(refresh(root.path(), None).unwrap(), (zone, false));
        assert_eq!(user_zone(root.path()), zone);
        let instant = DateTime::parse_from_rfc3339("2026-12-19T23:00:00Z")
            .unwrap()
            .timestamp();
        assert_eq!(day_of(instant, zone).unwrap().to_string(), "2026-12-20");
        assert_eq!(
            refresh(root.path(), Some(Tz::UTC)).unwrap(),
            (Tz::UTC, false)
        );
        assert_eq!(user_zone(root.path()), Tz::UTC);
        let empty = tempfile::tempdir().unwrap();
        assert_eq!(refresh(empty.path(), None).unwrap(), (Tz::UTC, true));
        assert_eq!(refresh(empty.path(), None).unwrap(), (Tz::UTC, false));
    }

    #[test]
    fn s5_daily_rule_skips_equal_or_earlier_dates() {
        assert!(!day_is_due(Some("2026-12-20"), "2026-12-19"));
        assert!(!day_is_due(Some("2026-12-20"), "2026-12-20"));
        assert!(day_is_due(Some("2026-12-20"), "2026-12-21"));
        assert!(day_is_due(None, "2026-12-20"));
    }
}
