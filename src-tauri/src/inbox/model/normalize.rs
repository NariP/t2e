use super::{Result, Source};
use serde_json::{json, Value};
use std::sync::LazyLock;

#[derive(serde::Deserialize)]
struct NoticeLinks {
    gmail: String,
}

static LINKS: LazyLock<NoticeLinks> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../connectors/notice-links.json"))
        .expect("invalid connector notice link prefixes")
});

pub(super) struct Event {
    pub id: String,
    pub sender: String,
    pub title: String,
    pub body: String,
    pub place: String,
    pub target: String,
    pub starts: i64,
    pub ends: Option<i64>,
    pub all_day: Option<String>,
    pub attention: bool,
    pub important: bool,
    pub at: Option<i64>,
    pub url: Option<String>,
}
pub(super) fn epoch(v: &Value) -> Option<i64> {
    let seconds = match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse::<f64>().ok().or_else(|| {
            chrono::DateTime::parse_from_rfc3339(s.trim())
                .or_else(|_| chrono::DateTime::parse_from_rfc2822(s.trim()))
                .ok()
                .map(|d| d.timestamp() as f64)
        }),
        _ => None,
    }?;
    let seconds = if seconds > 1e12 {
        seconds / 1000.0
    } else {
        seconds
    };
    (seconds.is_finite() && seconds > 0.0 && seconds < 1e11).then_some(seconds.floor() as i64)
}
pub(super) fn link(v: &Value) -> Option<String> {
    let text = v.as_str()?.trim();
    let url = url::Url::parse(text).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.host_str().is_some() && text.len() <= 2048)
        .then(|| url.to_string())
}
fn string(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or("").to_owned()
}
fn cut(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}
pub(super) fn normalize(src: &Source, v: &Value, zone: chrono_tz::Tz) -> Result<Vec<Event>> {
    if v["ok"].as_bool() == Some(false) || v["object"] == "error" || v["err"].is_string() {
        return Err("Connector reported an error".into());
    }
    let declared = crate::artifacts::services::notification(&src.service);
    let data = if let Some(service) = declared {
        service.rows(v)?
    } else {
        match src.service.as_str() {
            "slack" if v["messages"]["matches"].is_array() => &v["messages"]["matches"],
            "gmail" | "slack" => &v["messages"],
            "calendar" => &v["events"],
            "generic" => &v["items"],
            _ => return Err("Unknown notification format".into()),
        }
    };
    let rows = data
        .as_array()
        .ok_or("Notification connector must return a list")?;
    if rows.len() > 1000 {
        return Err("Notification page exceeds 1,000 items".into());
    }
    let mut result = Vec::with_capacity(rows.len());
    for raw in rows {
        let mut e = Event {
            starts: 0,
            ends: None,
            all_day: None,
            id: string(raw, "id"),
            sender: string(raw, "sender"),
            title: string(raw, "title"),
            body: string(raw, "body"),
            place: src.place.clone(),
            target: String::new(),
            attention: raw["needsReply"].as_bool() == Some(true),
            important: raw["important"].as_bool() == Some(true),
            at: ["timestamp", "date", "ts", "created_time", "created_at"]
                .iter()
                .find_map(|k| epoch(&raw[*k])),
            url: ["url", "permalink"].iter().find_map(|k| link(&raw[*k])),
        };
        match src.service.as_str() {
            "calendar" => {
                let fields = crate::inbox::calendar::fields(raw, zone)?;
                e.id = fields.external;
                e.title = fields.title;
                e.place = fields.place;
                e.body = fields.when;
                e.starts = fields.starts;
                e.ends = fields.ends;
                e.all_day = fields.all_day;
                e.at = (fields.starts > 0).then_some(fields.starts);
            }
            "gmail" => {
                e.sender = string(raw, "from");
                e.title = string(raw, "subject");
                if e.body.trim().is_empty() {
                    e.body = string(raw, "snippet");
                }
                let can_build_link = e.url.is_none()
                    && !e.id.is_empty()
                    && e.id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'));
                if can_build_link {
                    e.url = Some(format!("{}{}", LINKS.gmail, e.id));
                }
            }
            "slack" => {
                if raw["channel"]["id"]
                    .as_str()
                    .is_some_and(|id| !src.target.is_empty() && id != src.target)
                {
                    continue;
                }
                e.id = string(raw, "ts");
                e.sender = [
                    &raw["senderName"],
                    &raw["username"],
                    &raw["bot_profile"]["name"],
                    &raw["user"],
                ]
                .into_iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .find(|name| !name.is_empty())
                .unwrap_or_default()
                .to_owned();
                e.body = string(raw, "text");
                e.title = cut(&e.body, 150);
                e.target = raw["thread_ts"].as_str().unwrap_or(&e.id).to_owned();
                if src.target.is_empty() {
                    let channel = raw["channel"]["id"]
                        .as_str()
                        .filter(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_alphanumeric()))
                        .ok_or("Slack notification missing its originating channel")?;
                    if e.id.is_empty() {
                        return Err("Missing Slack timestamp".into());
                    }
                    e.target = format!("{channel}:{}", e.target);
                    e.id = if raw["discussion"] == true {
                        format!("{}:talk", e.target)
                    } else {
                        format!("{channel}:{}", e.id)
                    };
                }
                if let Some(name) = raw["channel"]["name"].as_str() {
                    e.place = name.into();
                }
            }
            _ => {
                if let Some(service) = declared {
                    let Some(row) = service.normalize(&src.target, raw)? else {
                        continue;
                    };
                    e.id = string(&row, "id");
                    e.sender = string(&row, "sender");
                    e.body = string(&row, "body");
                    e.title = string(&row, "title");
                    e.target = string(&row, "target");
                    e.at = epoch(&row["at"]).or(e.at);
                    e.url = e.url.or_else(|| link(&row["url"]));
                } else {
                    e.target = string(raw, "replyTarget");
                    if let Some(p) = raw["place"].as_str() {
                        e.place = p.into();
                    }
                }
            }
        }
        if e.id.is_empty() || e.id.len() > 512 {
            return Err("Notification lacks a stable service ID".into());
        }
        if e.title.trim().is_empty() {
            e.title = cut(&e.body, 150);
        }
        if e.title.trim().is_empty() {
            e.title = e.id.clone();
        }
        e.title = cut(&e.title, 250);
        e.body = cut(&e.body, 60_000);
        e.sender = cut(&e.sender, 300);
        e.place = cut(&e.place, 300);
        e.attention |= raw["discussion"] != true && e.body.trim_end().ends_with('?');
        result.push(e);
    }
    Ok(result)
}
pub(super) fn reply(src: &Source, target: &str, body: &str) -> Result<Value> {
    if target.is_empty() || target.len() > 512 {
        return Err("Missing reply target".into());
    }
    if let Some(service) = crate::artifacts::services::notification(&src.service) {
        return service.reply(&src.target, target, body);
    }
    match src.service.as_str() {
        "slack" => {
            let (channel, thread) = if src.target.is_empty() {
                target.split_once(':').ok_or("Slack reply target missing")?
            } else {
                (src.target.as_str(), target)
            };
            Ok(json!({"channel":channel,"thread_ts":thread,"text":body}))
        }
        "generic" => Ok(json!({"target":target,"text":body})),
        _ => Err("This source does not support replies".into()),
    }
}
