use super::{error, normalize::Event, Result};
use crate::artifacts::services::ErrorGrouping;
use chrono::DateTime;
use rusqlite::{params, Transaction};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: i64,
    peer: String,
    title: String,
    text: String,
    date: String,
    kind: String,
    #[serde(default)]
    has_media: bool,
    #[serde(default)]
    unread: Option<bool>,
}
struct ErrorGroup {
    app: String,
    environment: String,
    exception: String,
    location: String,
    cause: String,
}
fn summary(template: &str, group: &ErrorGroup, count: u32) -> String {
    let count = count.to_string();
    let fields = [
        &group.environment,
        &group.exception,
        &group.cause,
        &group.location,
        &count,
    ];
    let mut parts = template.split("{}");
    let mut body = parts.next().unwrap_or_default().to_owned();
    for (value, part) in fields.iter().zip(parts) {
        body.push_str(value);
        body.push_str(part);
    }
    body
}

fn parse_error(body: &str, rules: &ErrorGrouping) -> Option<ErrorGroup> {
    let app = body
        .lines()
        .next()?
        .trim()
        .strip_prefix(&rules.header_prefix)?
        .strip_suffix(&rules.header_suffix)?
        .trim();
    let value = |key: &str| {
        body.lines()
            .find_map(|line| line.trim().strip_prefix(key))
            .map(|s| s.trim().chars().take(500).collect::<String>())
            .unwrap_or_default()
    };
    let exception = value(&rules.exception);
    if app.is_empty() || exception.is_empty() {
        return None;
    }
    Some(ErrorGroup {
        app: app.chars().take(120).collect(),
        environment: value(&rules.environment),
        exception,
        location: value(&rules.location),
        cause: value(&rules.cause),
    })
}
pub(super) fn unread(
    rules: &ErrorGrouping,
    tx: &Transaction,
    source: &str,
    input: &Value,
) -> Result<Vec<Event>> {
    let language = crate::language::Language::for_database(tx);
    let rows = input["items"]
        .as_array()
        .filter(|r| r.len() <= 1000)
        .ok_or("Expected up to 1,000 unread messages")?;
    let mut notices = vec![];
    let mut errors = BTreeMap::new();
    for raw in rows {
        let e: Entry = serde_json::from_value(raw.clone()).map_err(error)?;
        if e.unread == Some(false) {
            continue;
        }
        if e.id <= 0 || e.peer.is_empty() || e.peer.len() > 240 {
            return Err("Unread message has no stable peer or message ID".into());
        }
        let place: String = e.title.chars().take(250).collect();
        if let Some(group) = parse_error(&e.text, rules) {
            let day = DateTime::parse_from_rfc3339(&e.date)
                .map_err(|_| "Unread message date is invalid")?
                .with_timezone(&crate::clock::zone_for(tx))
                .date_naive();
            let key = serde_json::to_vec(&[
                &e.peer,
                &group.app,
                &group.environment,
                &group.exception,
                &group.location,
            ])
            .map_err(error)?;
            let id = format!("error:{day}:{}", crate::sha256_hex(key));
            tx.execute("INSERT INTO inbox_error_members(inbox_source_id,peer,message,group_id) VALUES(?,?,?,?) ON CONFLICT(inbox_source_id,peer,message) DO NOTHING",params![source,e.peer,e.id,id]).map_err(error)?;
            errors.insert(id, (group, place));
        } else {
            let body = if e.text.is_empty() && e.has_media {
                language
                    .text(rules.media.en.as_str(), rules.media.ko.as_str())
                    .to_owned()
            } else {
                e.text.chars().take(60000).collect::<String>()
            };
            notices.push(Event {
                starts: 0,
                ends: None,
                all_day: None,
                id: format!("{}:{}", e.peer, e.id),
                sender: place.clone(),
                title: if place.is_empty() {
                    body.chars().take(150).collect()
                } else {
                    place.clone()
                },
                important: matches!(e.kind.as_str(), "dm" | "mention"),
                attention: body.trim_end().ends_with('?') || e.kind == "mention",
                body,
                place,
                target: String::new(),
                at: super::normalize::epoch(&serde_json::Value::String(e.date.clone())),
                url: None,
            });
        }
    }
    for (id, (group, place)) in errors {
        let count = tx
            .query_row(
                "SELECT count(*) FROM inbox_error_members WHERE inbox_source_id=? AND group_id=?",
                params![source, id],
                |r| r.get::<_, u32>(0),
            )
            .map_err(error)?;
        if count == 0 {
            continue;
        }
        notices.push(Event {
            starts: 0,
            ends: None,
            all_day: None,
            id,
            title: format!("[{}] {} · {}", group.app, group.exception, group.location)
                .chars()
                .take(250)
                .collect(),
            body: summary(
                language.text(&rules.summary.en, &rules.summary.ko),
                &group,
                count,
            ),
            sender: group.app,
            place,
            target: String::new(),
            at: None,
            url: None,
            attention: false,
            important: matches!(
                group.environment.to_ascii_lowercase().as_str(),
                "prod" | "production"
            ),
        });
    }
    Ok(notices)
}

#[cfg(test)]
#[path = "grouped_errors_tests.rs"]
mod tests;
