use super::execution::HttpAction;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use url::Url;

pub fn run(
    base: &HttpAction,
    action: &str,
    args: &Value,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let since = chrono::Local::now()
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .and_then(|midnight| midnight.and_local_timezone(chrono::Local).earliest())
        .map(|t| t.timestamp())
        .ok_or("Local midnight is unavailable")?;
    let inbox = format!("in:inbox after:{since} -category:promotions -category:social");
    let query = match action {
        "unread" => inbox,
        "important" => format!("{inbox} is:important"),
        _ => return Err("Unknown Gmail action".into()),
    };
    let mut request = base.clone();
    let root = Url::parse("https://www.googleapis.com/gmail/v1/users/me/messages")
        .map_err(|e| e.to_string())?;
    request.url = root.clone();
    request.method = "GET";
    request.body = None;
    request
        .url
        .query_pairs_mut()
        .append_pair("maxResults", "100")
        .append_pair("q", &query);
    if let Some(token) = args["pageToken"]
        .as_str()
        .filter(|t| !t.is_empty() && t.len() < 4096)
    {
        request
            .url
            .query_pairs_mut()
            .append_pair("pageToken", token);
    }
    let result = send(&request)?;
    let mut rows = vec![];
    let mut seen = BTreeSet::new();
    let messages = match &result["messages"] {
        Value::Array(rows) => rows.as_slice(),
        Value::Null => &[],
        _ => return Err("Gmail returned an invalid message list".into()),
    };
    if messages.len() > 100 {
        return Err("Gmail exceeded the requested page size".into());
    }
    for item in messages {
        let id = item["id"]
            .as_str()
            .filter(|s| {
                !s.is_empty()
                    && s.len() < 256
                    && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
            .ok_or("Gmail returned an invalid message ID")?;
        if !seen.insert(id) {
            continue;
        }
        request.url = root.clone();
        request
            .url
            .path_segments_mut()
            .map_err(|()| "Invalid Gmail endpoint")?
            .push(id);
        request
            .url
            .query_pairs_mut()
            .append_pair("format", "metadata")
            .append_pair("metadataHeaders", "Subject")
            .append_pair("metadataHeaders", "From")
            .append_pair("metadataHeaders", "Date");
        let m = send(&request)?;
        let header = |name: &str| {
            m["payload"]["headers"]
                .as_array()
                .and_then(|headers| {
                    headers.iter().find(|h| {
                        h["name"]
                            .as_str()
                            .is_some_and(|n| n.eq_ignore_ascii_case(name))
                    })
                })
                .and_then(|h| h["value"].as_str())
                .unwrap_or("")
        };
        let label = |target: &str| {
            m["labelIds"]
                .as_array()
                .is_some_and(|labels| labels.iter().any(|l| l == target))
        };
        rows.push(json!({"id":id,"threadId":m["threadId"],"subject":header("Subject"),"from":header("From"),"date":header("Date"),"snippet":m["snippet"],"unread":label("UNREAD"),"important":label("IMPORTANT")}));
    }
    Ok(json!({"messages":rows,"nextPageToken":result["nextPageToken"]}))
}
