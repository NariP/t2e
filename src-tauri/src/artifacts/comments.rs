#[path = "comments/personal.rs"]
mod personal;
use super::{
    execution::HttpAction,
    manifest::{Action, Operation, Provider},
};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use url::Url;

fn base(provider: &Provider) -> Result<&'static str, String> {
    match provider {
        Provider::Slack => Ok("https://slack.com"),
        _ => Err("Unknown comment provider".into()),
    }
}
pub fn allowed(provider: &Provider, url: &str, a: &Action) -> bool {
    let expected = match provider {
        Provider::Slack if a.id == "reply" => "/api/chat.postMessage",
        Provider::Slack => "/api/conversations.history",
        _ => return false,
    };
    a.path == expected
        && base(provider).ok() == Some(url)
        && matches!(
            (a.id.as_str(), &a.operation),
            ("collect", Operation::Read) | ("reply", Operation::Create)
        )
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
fn endpoint(url: &str, path: &str) -> Result<Url, String> {
    Url::parse(url)
        .and_then(|u| u.join(path))
        .map_err(|_| "Invalid provider endpoint".into())
}
fn response(
    provider: &Provider,
    call: &HttpAction,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let value = send(call)?;
    if matches!(provider, Provider::Slack) && value["ok"] != true {
        let code = value["error"]
            .as_str()
            .filter(|s| s.len() < 120 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'))
            .unwrap_or("invalid_response");
        return Err(format!("Slack returned {code}"));
    }
    Ok(value)
}
fn slack_search(
    plan: &HttpAction,
    phrase: &str,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Vec<Value>, String> {
    let mut rows = vec![];
    for page in 1..=20 {
        let mut call = plan.clone();
        call.url = endpoint("https://slack.com", "/api/search.messages")?;
        call.url
            .query_pairs_mut()
            .append_pair("query", phrase)
            .append_pair("count", "50")
            .append_pair("sort", "timestamp")
            .append_pair("sort_dir", "desc")
            .append_pair("page", &page.to_string());
        let result = response(&Provider::Slack, &call, send)?;
        rows.extend(
            result["messages"]["matches"]
                .as_array()
                .ok_or("Slack returned invalid search results")?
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
    Err("Slack search returned too many pages; restrict the source to a channel".into())
}
fn slack_history(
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
        let result = response(&Provider::Slack, &call, send)?;
        rows.extend(
            result["messages"]
                .as_array()
                .ok_or("Slack returned an invalid history")?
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
            return Err("Slack repeated a page cursor".into());
        }
    }
    Err("Slack history is too large; narrow the selected interval".into())
}
pub fn run(
    provider: &Provider,
    plan: &HttpAction,
    action: &str,
    args: &Value,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let root = base(provider)?;
    let mut call = plan.clone();
    call.body = None;
    match (provider, action) {
        (Provider::Slack, "collect") => {
            call.method = "GET";
            if args["target"].as_str().unwrap_or("").is_empty() {
                return personal::collect(&call, send);
            }
            let channel = token(args, "target")?;
            call.url = endpoint(root, "/api/conversations.history")?;
            let oldest = (chrono::Utc::now() - chrono::Duration::days(2))
                .timestamp()
                .to_string();
            call.url
                .query_pairs_mut()
                .append_pair("channel", &channel)
                .append_pair("limit", "100")
                .append_pair("oldest", &oldest);
            let mut rows = slack_history(&call, send)?;
            for r in &mut rows {
                r["channel"] = json!({"id":channel});
            }
            personal::enrich_slack_rows(&call, &mut rows, Default::default(), send);
            Ok(json!({"messages":rows}))
        }
        (Provider::Slack, "reply") => {
            call.method = "POST";
            call.url = endpoint(root, "/api/chat.postMessage")?;
            call.body = Some(
                json!({"channel":token(args,"channel")?,"thread_ts":token(args,"thread_ts")?,"text":message(args["text"].as_str())?}),
            );
            response(provider, &call, send)
        }
        _ => Err("Unknown comment connector action".into()),
    }
}
