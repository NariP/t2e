use super::execution::HttpAction;
use chrono::{DateTime, NaiveDate};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use url::Url;
use uuid::Uuid;

const BASE: &str = "https://www.googleapis.com/calendar/v3/";
pub fn allowed(base: &str, id: &str, operation: &super::manifest::Operation) -> bool {
    use super::manifest::Operation::*;
    base == "https://www.googleapis.com"
        && matches!(
            (id, operation),
            ("today" | "list" | "get", Read)
                | ("create", Create)
                | ("update", Update)
                | ("delete", Delete)
        )
}
fn field<'a>(data: &'a Value, key: &str) -> Result<&'a str, String> {
    data[key]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 4096 && !s.chars().any(char::is_control))
        .ok_or_else(|| format!("Enter a valid {key}"))
}
fn date(raw: &str) -> Result<Value, String> {
    if DateTime::parse_from_rfc3339(raw).is_ok() {
        return Ok(json!({"dateTime":raw}));
    }
    NaiveDate::parse_from_str(raw, "%Y-%m-%d")
        .map(|_| json!({"date":raw}))
        .map_err(|_| "Enter a date or a timestamp with its UTC offset".into())
}
fn collection(calendar: &str, event: Option<&str>) -> Result<Url, String> {
    if [Some(calendar), event]
        .into_iter()
        .flatten()
        .any(|s| s.is_empty() || s == "." || s == ".." || s.chars().any(char::is_control))
    {
        return Err("Invalid calendar or event identifier".into());
    }
    let mut url = Url::parse(BASE).map_err(|e| e.to_string())?;
    let mut segments = url
        .path_segments_mut()
        .map_err(|()| "Invalid calendar endpoint")?;
    segments
        .pop_if_empty()
        .push("calendars")
        .push(calendar)
        .push("events");
    if let Some(id) = event {
        segments.push(id);
    }
    drop(segments);
    Ok(url)
}
fn summary(data: &Value) -> Value {
    json!({"eventId":data["id"],"etag":data["etag"],"summary":data["summary"],"start":data["start"],"end":data["end"],"status":data["status"]})
}
fn pages(
    base: &HttpAction,
    url: Url,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Vec<Value>, String> {
    let mut rows = Vec::new();
    let mut cursor: Option<String> = None;
    let mut seen = BTreeSet::new();
    for _ in 0..100 {
        let mut call = base.clone();
        call.url = url.clone();
        call.method = "GET";
        call.body = None;
        if let Some(token) = cursor {
            call.url.query_pairs_mut().append_pair("pageToken", &token);
        }
        let data = send(&call)?;
        let items = data["items"]
            .as_array()
            .ok_or("Calendar returned an invalid list")?;
        rows.extend(items.iter().cloned());
        if rows.len() > 25_000 {
            return Err("Calendar result is too large; choose a shorter interval".into());
        }
        let Some(next) = data["nextPageToken"]
            .as_str()
            .filter(|token| !token.is_empty())
        else {
            return Ok(rows);
        };
        if !seen.insert(next.to_owned()) {
            return Err("Calendar repeated a page token".into());
        }
        cursor = Some(next.to_owned());
    }
    Err("Calendar did not finish paging".into())
}
fn selected_snapshot(
    base: &HttpAction,
    action: &str,
    args: &Value,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let start = field(args, "timeMin")?;
    let end = field(args, "timeMax")?;
    let parse = |s: &str| {
        DateTime::parse_from_rfc3339(s).map_err(|_| "Select a time range with UTC offsets")
    };
    if parse(start)? >= parse(end)? {
        return Err("End must follow start".into());
    }
    let calendars = if action == "today" {
        let url = Url::parse(BASE)
            .and_then(|u| u.join("users/me/calendarList?maxResults=250"))
            .map_err(|e| e.to_string())?;
        pages(base, url, send)?
            .into_iter()
            .filter(|row| row["selected"] == true || row["primary"] == true)
            .collect::<Vec<_>>()
    } else {
        vec![json!({"id":field(args,"calendarId")?})]
    };
    let mut events = Vec::new();
    for calendar in calendars {
        let id = field(&calendar, "id")?;
        let mut url = collection(id, None)?;
        url.query_pairs_mut()
            .append_pair("timeMin", start)
            .append_pair("timeMax", end)
            .append_pair("singleEvents", "true")
            .append_pair("orderBy", "startTime")
            .append_pair("maxResults", "2500");
        for event in pages(base, url, send)? {
            if event["status"] == "cancelled"
                || event["attendees"].as_array().is_some_and(|attendees| {
                    attendees
                        .iter()
                        .any(|a| a["self"] == true && a["responseStatus"] == "declined")
                })
            {
                continue;
            }
            let mut row = summary(&event);
            row["calendarId"] = json!(id);
            row["calendarName"] = calendar["summary"].clone();
            events.push(row);
        }
    }
    Ok(json!({"events":events}))
}
pub fn run(
    base: &HttpAction,
    action: &str,
    args: &Value,
    request_id: Uuid,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    if action == "today" || action == "list" {
        return selected_snapshot(base, action, args, send);
    }
    let calendar_id = field(args, "calendarId")?;
    let event_id = if action == "create" {
        None
    } else {
        Some(field(args, "eventId")?)
    };
    let mut call = base.clone();
    call.url = collection(calendar_id, event_id)?;
    call.body = None;
    call.method = match action {
        "get" => "GET",
        "create" => "POST",
        "update" => "PATCH",
        "delete" => "DELETE",
        _ => return Err("Unknown calendar action".into()),
    };
    if action == "delete" || action == "update" {
        let etag = field(args, "etag")?;
        if etag.len() < 3
            || !etag.starts_with('"')
            || !etag.ends_with('"')
            || etag[1..etag.len() - 1].contains('"')
            || !etag.is_ascii()
        {
            return Err("Enter the current event ETag".into());
        }
        call.etag = Some(etag.into());
    }
    if action == "create" || action == "update" {
        let mut body = json!({});
        if action == "create" {
            body["id"] = json!(request_id.simple().to_string());
        }
        for key in ["summary", "start", "end"] {
            if action == "create" || args.get(key).is_some() {
                let value = field(args, key)?;
                body[key] = if key == "summary" {
                    json!(value)
                } else {
                    date(value)?
                };
            }
        }
        if body.as_object().is_none_or(|o| o.is_empty()) {
            return Err("Enter a change to the event".into());
        }
        call.body = Some(body);
    }
    let data = send(&call)?;
    if action == "delete" {
        Ok(json!({"deleted":true,"eventId":event_id}))
    } else {
        Ok(summary(&data))
    }
}
