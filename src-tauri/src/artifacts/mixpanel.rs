use super::{
    execution::HttpAction,
    manifest::{Action, Operation},
};
use base64::Engine;
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{json, Value};
use zeroize::Zeroizing;

const QUERY: [&str; 3] = [
    "https://mixpanel.com",
    "https://eu.mixpanel.com",
    "https://in.mixpanel.com",
];
const EXPORT: [&str; 3] = [
    "https://data.mixpanel.com",
    "https://data-eu.mixpanel.com",
    "https://data-in.mixpanel.com",
];
pub fn allowed(origin: &str, a: &Action) -> bool {
    a.operation == Operation::Read
        && match a.id.as_str() {
            "events" => QUERY.contains(&origin) && a.path == "/api/query/events/names",
            "segmentation" => QUERY.contains(&origin) && a.path == "/api/query/segmentation",
            "export" => EXPORT.contains(&origin) && a.path == "/api/2.0/export",
            _ => false,
        }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Query {
    project_id: u64,
    from_date: Option<NaiveDate>,
    to_date: Option<NaiveDate>,
    event: Option<String>,
    limit: Option<u32>,
}
pub fn run(
    mut plan: HttpAction,
    id: &str,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let q: Query =
        serde_json::from_value(plan.body.take().unwrap_or(Value::Null)).map_err(|_| {
            "Enter the numeric Mixpanel project ID, dates and event name for this query."
        })?;
    if q.project_id == 0
        || q.event
            .as_deref()
            .is_some_and(|e| e.is_empty() || e.len() > 500 || e.chars().any(char::is_control))
    {
        return Err("Invalid Mixpanel project or event name.".into());
    }
    let mut pairs = plan.url.query_pairs_mut();
    pairs.append_pair("project_id", &q.project_id.to_string());
    if id != "events" {
        let (Some(start), Some(end)) = (q.from_date, q.to_date) else {
            return Err("Choose a start and end date.".into());
        };
        if !(0..=31).contains(&(end - start).num_days()) {
            return Err("Choose up to 31 days between the start and end dates.".into());
        }
        pairs
            .append_pair("from_date", &start.to_string())
            .append_pair("to_date", &end.to_string());
    }
    if id == "segmentation" {
        pairs.append_pair(
            "event",
            q.event.as_deref().ok_or("Choose a Mixpanel event.")?,
        );
    } else {
        let limit = q.limit.unwrap_or(100);
        if limit == 0 || limit > if id == "events" { 100 } else { 1000 } {
            return Err("The requested result limit is out of range.".into());
        }
        pairs.append_pair("limit", &limit.to_string());
        if id == "export" {
            if let Some(e) = q.event {
                pairs.append_pair("event", &json!([e]).to_string());
            }
        }
    }
    drop(pairs);
    send(&plan)
}
pub fn auth(raw: &[u8]) -> Result<(Zeroizing<String>, &str, &str), String> {
    let value = std::str::from_utf8(raw).map_err(|_| "Invalid Mixpanel service account.")?;
    let (user, secret) = value
        .split_once(':')
        .ok_or("Use the Mixpanel service account username and secret.")?;
    if user.is_empty()
        || secret.is_empty()
        || value.len() > 4096
        || !value.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err("Invalid Mixpanel service account.".into());
    }
    Ok((
        Zeroizing::new(base64::engine::general_purpose::STANDARD.encode(raw)),
        user,
        secret,
    ))
}
pub fn response(body: &str, export: bool) -> Result<Value, String> {
    if !export {
        return serde_json::from_str(body).map_err(|_| "Invalid Mixpanel JSON.".into());
    }
    let mut events = vec![];
    for line in body.lines().filter(|l| !l.trim().is_empty()) {
        if events.len() >= 1000 {
            return Err("More than 1000 events returned. Narrow the selection.".into());
        }
        let event: Value =
            serde_json::from_str(line).map_err(|_| "Invalid Mixpanel event stream.")?;
        if !event.is_object() {
            return Err("Invalid Mixpanel exported event.".into());
        }
        events.push(event);
    }
    Ok(json!({"events":events}))
}
