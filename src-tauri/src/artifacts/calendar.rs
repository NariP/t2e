use super::execution::HttpAction;
use chrono::{DateTime, NaiveDate};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use url::Url;
use uuid::Uuid;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    events_path: String,
    source_id: String,
    source_name: String,
    cursor: String,
    next_cursor: String,
    excluded_status: String,
    excluded_response: String,
    list_query: std::collections::BTreeMap<String, String>,
    event_query: std::collections::BTreeMap<String, String>,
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
fn collection(
    mut url: Url,
    config: &Schedule,
    schedule: &str,
    event: Option<&str>,
) -> Result<Url, String> {
    if [Some(schedule), event]
        .into_iter()
        .flatten()
        .any(|s| s.is_empty() || s == "." || s == ".." || s.chars().any(char::is_control))
    {
        return Err("Invalid schedule or event identifier".into());
    }

    let mut segments = url
        .path_segments_mut()
        .map_err(|()| "Invalid schedule endpoint")?;
    segments
        .pop_if_empty()
        .push(schedule)
        .push(&config.events_path);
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
    config: &Schedule,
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
            call.url
                .query_pairs_mut()
                .append_pair(&config.cursor, &token);
        }
        let data = send(&call)?;
        let items = data["items"]
            .as_array()
            .ok_or("Schedule returned an invalid list")?;
        rows.extend(items.iter().cloned());
        if rows.len() > 25_000 {
            return Err("Schedule result is too large; choose a shorter interval".into());
        }
        let Some(next) = data[&config.next_cursor]
            .as_str()
            .filter(|token| !token.is_empty())
        else {
            return Ok(rows);
        };
        if !seen.insert(next.to_owned()) {
            return Err("Schedule repeated a page token".into());
        }
        cursor = Some(next.to_owned());
    }
    Err("Schedule did not finish paging".into())
}
fn selected_snapshot(
    config: &Schedule,
    service: &crate::artifacts::services::Service,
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
    let schedules = if action == "today" {
        let mut url = base.url.clone();
        url.query_pairs_mut().extend_pairs(&config.list_query);
        pages(config, base, url, send)?
            .into_iter()
            .filter(|row| row["selected"] == true || row["primary"] == true)
            .collect::<Vec<_>>()
    } else {
        vec![json!({"id":field(args,&config.source_id)?})]
    };
    let mut events = Vec::new();
    for schedule in schedules {
        let id = field(&schedule, "id")?;
        let mut url = collection(
            base.url
                .join(service.path("list")?)
                .map_err(|e| e.to_string())?,
            config,
            id,
            None,
        )?;
        url.query_pairs_mut()
            .append_pair("timeMin", start)
            .append_pair("timeMax", end)
            .extend_pairs(&config.event_query);
        for event in pages(config, base, url, send)? {
            if event["status"] == config.excluded_status
                || event["attendees"].as_array().is_some_and(|attendees| {
                    attendees.iter().any(|a| {
                        a["self"] == true && a["responseStatus"] == config.excluded_response
                    })
                })
            {
                continue;
            }
            let mut row = summary(&event);
            row[&config.source_id] = json!(id);
            row[&config.source_name] = schedule["summary"].clone();
            events.push(row);
        }
    }
    Ok(json!({"events":events}))
}
pub fn run(
    config: &Schedule,
    service: &crate::artifacts::services::Service,
    base: &HttpAction,
    action: &str,
    args: &Value,
    request_id: Uuid,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    if action == "today" || action == "list" {
        return selected_snapshot(config, service, base, action, args, send);
    }
    let schedule_id = field(args, &config.source_id)?;
    let event_id = if action == "create" {
        None
    } else {
        Some(field(args, "eventId")?)
    };
    let mut call = base.clone();
    call.url = collection(base.url.clone(), config, schedule_id, event_id)?;
    call.body = None;
    call.method = match action {
        "get" => "GET",
        "create" => "POST",
        "update" => "PATCH",
        "delete" => "DELETE",
        _ => return Err("Unknown schedule action".into()),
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
