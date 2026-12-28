use super::{Result, Source};
use serde_json::{json, Value};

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
    } else if src.service == "generic" {
        &v["items"]
    } else {
        return Err("Unknown notification format".into());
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
            _ if declared.is_some_and(|service| service.is_schedule()) => {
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
            _ if declared.and_then(|s| s.mail_fields()).is_some() => {
                let mapping = declared
                    .and_then(|s| s.mail_fields())
                    .ok_or("Missing mail mapping")?;
                e.sender = string(raw, &mapping.sender);
                e.title = string(raw, &mapping.title);
                if e.body.trim().is_empty() {
                    e.body = string(raw, &mapping.fallback);
                }
                let can_build_link = e.url.is_none()
                    && !e.id.is_empty()
                    && e.id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'));
                if can_build_link {
                    e.url = Some(mapping.url_template.replace("{{id}}", &e.id));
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
                    if let Some(place) = row["place"].as_str() {
                        e.place = place.into();
                    }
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
        "generic" => Ok(json!({"target":target,"text":body})),
        _ => Err("This source does not support replies".into()),
    }
}
