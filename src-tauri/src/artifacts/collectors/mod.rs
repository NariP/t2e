mod personal;
use super::HttpAction;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use url::Url;

pub(super) fn allowed(read: &str, write: Option<(&str, &str)>) -> bool {
    read == "/api/conversations.history" && write == Some(("/api/chat.postMessage", "POST"))
}

fn token(data: &Value, key: &str) -> Result<String, String> {
    let s = data[key]
        .as_str()
        .filter(|s| {
            !s.trim().is_empty()
                && s.len() <= 256
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
        })
        .ok_or_else(|| format!("Choose a valid {key}"))?;
    if s == "." || s == ".." {
        return Err(format!("Invalid {key}"));
    }
    Ok(s.to_string())
}
fn message(s: Option<&str>) -> Result<&str, String> {
    s.filter(|v| !v.trim().is_empty() && v.len() <= 16000)
        .ok_or_else(|| "Enter a reply of up to 16 KB".into())
}
fn endpoint(url: &Url, path: &str) -> Result<Url, String> {
    url.join(path)
        .map_err(|_| "Invalid provider endpoint".into())
}
fn response(
    call: &HttpAction,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let value = send(call)?;
    if value["ok"] != true {
        let code = value["error"]
            .as_str()
            .filter(|s| s.len() < 120 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'))
            .unwrap_or("invalid_response");
        return Err(format!("The messaging service returned {code}"));
    }
    Ok(value)
}
fn search(
    plan: &HttpAction,
    phrase: &str,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Vec<Value>, String> {
    let mut rows = vec![];
    for page in 1..=20 {
        let mut call = plan.clone();
        call.url = endpoint(&plan.url, "/api/search.messages")?;
        call.url
            .query_pairs_mut()
            .append_pair("query", phrase)
            .append_pair("count", "50")
            .append_pair("sort", "timestamp")
            .append_pair("sort_dir", "desc")
            .append_pair("page", &page.to_string());
        let result = response(&call, send)?;
        rows.extend(
            result["messages"]["matches"]
                .as_array()
                .ok_or("The messaging service returned invalid search results")?
                .iter()
                .cloned(),
        );
        let pages = result["messages"]["paging"]["pages"]
            .as_i64()
            .or(result["messages"]["pagination"]["page_count"].as_i64())
            .unwrap_or(1);
        if page >= pages {
            return Ok(rows);
        }
    }
    Err(
        "The messaging service search returned too many pages; restrict the source to a channel"
            .into(),
    )
}
fn history(
    plan: &HttpAction,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Vec<Value>, String> {
    let mut cursor = String::new();
    let mut rows = vec![];
    let mut seen = BTreeSet::new();
    for _ in 0..30 {
        let mut call = plan.clone();
        if !cursor.is_empty() {
            call.url.query_pairs_mut().append_pair("cursor", &cursor);
        }
        let result = response(&call, send)?;
        rows.extend(
            result["messages"]
                .as_array()
                .ok_or("The messaging service returned an invalid history")?
                .iter()
                .cloned(),
        );
        cursor = result["response_metadata"]["next_cursor"]
            .as_str()
            .unwrap_or("")
            .into();
        if cursor.is_empty() {
            return Ok(rows);
        }
        if !seen.insert(cursor.clone()) {
            return Err("The messaging service repeated a page cursor".into());
        }
    }
    Err("The messaging service history is too large; narrow the selected interval".into())
}
pub(super) fn run(
    rule: &super::NameRule,
    plan: &HttpAction,
    action: &str,
    args: &Value,
    now: i64,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let mut call = plan.clone();
    call.body = None;
    match action {
        "collect" => {
            call.method = "GET";
            let now = chrono::DateTime::from_timestamp(now, 0).ok_or("Invalid collection time")?;
            if args["target"].as_str().unwrap_or("").is_empty() {
                return personal::collect(rule, &call, now, send);
            }
            let channel = token(args, "target")?;
            let oldest = (now - chrono::Duration::days(2)).timestamp().to_string();
            call.url
                .query_pairs_mut()
                .append_pair("channel", &channel)
                .append_pair("limit", "100")
                .append_pair("oldest", &oldest);
            let mut rows = history(&call, send)?;
            for r in &mut rows {
                r["channel"] = json!({"id":channel});
            }
            personal::enrich_rows(&call, &mut rows, Default::default(), send);
            Ok(json!({"messages":rows}))
        }
        "reply" => {
            call.method = "POST";
            call.body = Some(
                json!({"channel":token(args,"channel")?,"thread_ts":token(args,"thread_ts")?,"text":message(args["text"].as_str())?}),
            );
            response(&call, send)
        }
        _ => Err("Unknown comment connector action".into()),
    }
}

pub(super) fn rows(input: &Value) -> Result<&Value, String> {
    let messages = &input["messages"];
    let rows = if messages["matches"].is_array() {
        &messages["matches"]
    } else {
        messages
    };
    if !rows.is_array() {
        return Err("Missing notification rows".into());
    }
    Ok(rows)
}

pub(super) fn normalize(source: &str, raw: &Value) -> Result<Option<Value>, String> {
    let field = |key: &str| raw[key].as_str().unwrap_or_default().to_owned();

    if raw["channel"]["id"]
        .as_str()
        .is_some_and(|id| !source.is_empty() && id != source)
    {
        return Ok(None);
    }
    let mut id = field("ts");
    let sender = [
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
    let body = field("text");
    let title: String = body.chars().take(150).collect();
    let mut target = raw["thread_ts"].as_str().unwrap_or(&id).to_owned();
    if source.is_empty() {
        let channel = raw["channel"]["id"]
            .as_str()
            .filter(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_alphanumeric()))
            .ok_or("Feed notification missing its originating channel")?;
        if id.is_empty() {
            return Err("Missing notification timestamp".into());
        }
        target = format!("{channel}:{}", target);
        id = if raw["discussion"] == true {
            format!("{}:talk", target)
        } else {
            format!("{channel}:{}", id)
        };
    }
    Ok(Some(
        json!({"id":id,"sender":sender,"body":body,"title":title,"target":target,"place":raw["channel"]["name"]}),
    ))
}
pub(super) fn destination<'a>(
    source: &'a str,
    target: &'a str,
) -> Result<(&'a str, &'a str), String> {
    if source.is_empty() {
        target
            .split_once(':')
            .ok_or_else(|| "Missing reply target.".into())
    } else {
        Ok((source, target))
    }
}
