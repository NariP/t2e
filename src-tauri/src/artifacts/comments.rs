#[path = "comments/personal.rs"]
mod personal;
use super::{
    execution::HttpAction,
    manifest::{Action, Operation, Provider},
};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use url::Url;
use uuid::Uuid;

fn base(provider: &Provider) -> Result<&'static str, String> {
    match provider {
        Provider::Slack => Ok("https://slack.com"),
        Provider::Notion => Ok("https://api.notion.com"),
        Provider::Figma => Ok("https://api.figma.com"),
        _ => Err("Unknown comment provider".into()),
    }
}
fn headers(provider: &Provider) -> &'static [(&'static str, &'static str)] {
    match provider {
        Provider::Notion => &[("Notion-Version", "2022-06-28")],
        _ => &[],
    }
}
pub fn credential_header(provider: &Provider) -> Option<&'static str> {
    match provider {
        Provider::Figma => Some("X-Figma-Token"),
        _ => None,
    }
}
pub fn allowed(provider: &Provider, url: &str, a: &Action) -> bool {
    let expected = match provider {
        Provider::Slack if a.id == "reply" => "/api/chat.postMessage",
        Provider::Slack => "/api/conversations.history",
        Provider::Notion => "/v1/comments",
        Provider::Figma => "/v1/files",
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
    call.headers.extend_from_slice(headers(provider));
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
        (Provider::Notion, "collect") => {
            let target = Uuid::parse_str(&token(args, "target")?)
                .map_err(|_| "Enter a Notion page or block ID")?;
            let url = endpoint(root, "/v1/comments")?;
            let mut rows = vec![];
            let mut cursor = String::new();
            let mut seen = BTreeSet::new();
            for _ in 0..100 {
                call.url = url.clone();
                call.method = "GET";
                call.url
                    .query_pairs_mut()
                    .append_pair("block_id", &target.to_string())
                    .append_pair("page_size", "100");
                if !cursor.is_empty() {
                    call.url
                        .query_pairs_mut()
                        .append_pair("start_cursor", &cursor);
                }
                let result = response(provider, &call, send)?;
                rows.extend(
                    result["results"]
                        .as_array()
                        .ok_or("Notion returned an invalid comment list")?
                        .iter()
                        .cloned(),
                );
                if result["has_more"] != true {
                    return Ok(json!({"results":rows}));
                }
                cursor = token(&result, "next_cursor")?;
                if !seen.insert(cursor.clone()) {
                    return Err("Notion repeated a page cursor".into());
                }
            }
            Err("Notion returned too many pages".into())
        }
        (Provider::Notion, "reply") => {
            let discussion = Uuid::parse_str(&token(args, "discussion_id")?)
                .map_err(|_| "Enter a Notion discussion ID")?;
            let items = args["rich_text"]
                .as_array()
                .filter(|xs| !xs.is_empty() && xs.len() <= 8)
                .ok_or("Enter the reply text")?;
            let mut rich = vec![];
            for item in items {
                let text = message(item["text"]["content"].as_str())?;
                if text.chars().count() > 2000 {
                    return Err("Each Notion text block is limited to 2,000 characters".into());
                }
                rich.push(json!({"type":"text","text":{"content":text}}));
            }
            call.method = "POST";
            call.url = endpoint(root, "/v1/comments")?;
            call.body = Some(json!({"discussion_id":discussion,"rich_text":rich}));
            response(provider, &call, send)
        }
        (Provider::Figma, "collect" | "reply") => {
            let write = action == "reply";
            let key = token(args, if write { "fileKey" } else { "target" })?;
            call.url = endpoint(root, "/v1/files/")?;
            call.url
                .path_segments_mut()
                .map_err(|()| "Invalid file endpoint")?
                .pop_if_empty()
                .push(&key)
                .push("comments");
            call.method = if write { "POST" } else { "GET" };
            if write {
                call.body = Some(
                    json!({"comment_id":token(args,"comment_id")?,"message":message(args["message"].as_str())?}),
                );
            }
            let mut result = response(provider, &call, send)?;
            if !write {
                let comments = result
                    .get_mut("comments")
                    .and_then(Value::as_array_mut)
                    .ok_or("Figma returned an invalid comment list")?;
                let cutoff = chrono::Utc::now() - chrono::Duration::days(7);
                comments.retain(|comment| {
                    let resolved = comment["resolved_at"]
                        .as_str()
                        .is_some_and(|s| !s.trim().is_empty());
                    let too_old = comment["created_at"]
                        .as_str()
                        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                        .is_some_and(|created| created < cutoff);
                    !resolved && !too_old
                });
            }
            Ok(result)
        }
        _ => Err("Unknown comment connector action".into()),
    }
}
