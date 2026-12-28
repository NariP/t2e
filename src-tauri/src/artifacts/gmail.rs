use super::execution::HttpAction;
use crate::language::words;
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE, URL_SAFE_NO_PAD},
    Engine,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use url::Url;

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() < 256
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn encoded_subject(mut text: &str) -> String {
    let mut encoded = String::new();
    while !text.is_empty() {
        let (word, rest) = text.split_at(text.floor_char_boundary(42));
        if !encoded.is_empty() {
            encoded.push_str("\r\n ");
        }
        encoded.push_str("=?UTF-8?B?");
        STANDARD.encode_string(word, &mut encoded);
        encoded.push_str("?=");
        text = rest;
    }
    encoded
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mail<'a> {
    to: &'a str,
    body: &'a str,
    #[serde(default)]
    subject: &'a str,
    #[serde(default)]
    thread_id: &'a str,
    #[serde(default)]
    in_reply_to: &'a str,
    #[serde(default)]
    references: &'a str,
}

fn send_payload(args: &Value) -> Result<Value, String> {
    if !args.is_object() {
        return Err("Provide Gmail message fields by name".into());
    }
    let mail = Mail::deserialize(args)
        .map_err(|_| "Provide Gmail recipient, body and optional headers as text")?;
    if mail.to.trim().is_empty() || mail.body.trim().is_empty() {
        return Err("Gmail requires a recipient and a message body".into());
    }
    for header in [mail.to, mail.subject, mail.in_reply_to, mail.references] {
        if header.contains(['\r', '\n', '\0']) {
            return Err("Invalid Gmail header".into());
        }
    }
    for (prefix, value) in [
        ("To: ", mail.to),
        ("In-Reply-To: ", mail.in_reply_to),
        ("References: ", mail.references),
    ] {
        if prefix.len() + value.len() > 998 {
            return Err("Gmail address or reply header is too long".into());
        }
    }
    if !mail.thread_id.is_empty() && !valid_id(mail.thread_id) {
        return Err("Invalid Gmail thread ID".into());
    }
    let mut mime = format!(
        "To: {}\r\nSubject: {}\r\n",
        mail.to,
        encoded_subject(mail.subject)
    );
    for (name, value) in [
        ("In-Reply-To", mail.in_reply_to),
        ("References", mail.references),
    ] {
        if !value.is_empty() {
            mime.push_str(&format!("{name}: {value}\r\n"));
        }
    }
    mime.push_str("MIME-Version: 1.0\r\nContent-Type: text/plain; charset=\"UTF-8\"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n");
    mime.push_str(mail.body);
    let mut payload = json!({"raw": URL_SAFE_NO_PAD.encode(mime)});
    if !mail.thread_id.is_empty() {
        payload["threadId"] = json!(mail.thread_id);
    }
    Ok(payload)
}

fn body_parts(part: &Value, depth: usize, plain: &mut String, html: &mut String) {
    if depth > 16
        || part["filename"]
            .as_str()
            .is_some_and(|name| !name.is_empty())
    {
        return;
    }
    if let Some(parts) = part["parts"].as_array() {
        for child in parts {
            body_parts(child, depth + 1, plain, html);
        }
        return;
    }
    let output = match part["mimeType"].as_str() {
        Some("text/plain") => plain,
        Some("text/html") => html,
        _ => return,
    };
    let Some(data) = part["body"]["data"].as_str() else {
        return;
    };
    if output.len() >= 512_000 || data.len() > 4_000_000 {
        return;
    }
    if let Ok(bytes) = URL_SAFE_NO_PAD
        .decode(data)
        .or_else(|_| URL_SAFE.decode(data))
    {
        output.push_str(&String::from_utf8_lossy(&bytes));
        output.push('\n');
    }
}

fn mail_body(message: &Value) -> String {
    let mut plain = String::new();
    let mut html = String::new();
    body_parts(&message["payload"], 0, &mut plain, &mut html);
    let text = plain.trim();
    let lower = text.to_lowercase();
    let placeholder = text.len() < 1200
        && words("html_placeholders")
            .iter()
            .any(|hint| lower.contains(hint));
    if (text.is_empty() || placeholder) && !html.is_empty() {
        let doc = dom_query::Document::from(html.as_str());
        doc.select("head,script,style,noscript,template,[hidden]")
            .remove();
        let readable = doc.select("body").formatted_text();
        if !readable.trim().is_empty() {
            return readable.trim().chars().take(60_000).collect();
        }
    }
    let body = if text.is_empty() {
        message["snippet"].as_str().unwrap_or_default()
    } else {
        text
    };
    body.chars().take(60_000).collect()
}

#[cfg(test)]
pub fn run(
    base: &HttpAction,
    action: &str,
    args: &Value,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    run_for_profile(std::path::Path::new("."), base, action, args, send)
}

pub fn run_for_profile(
    profile: &std::path::Path,
    base: &HttpAction,
    action: &str,
    args: &Value,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let mut request = base.clone();
    let root = Url::parse("https://www.googleapis.com/gmail/v1/users/me/messages")
        .map_err(|e| e.to_string())?;
    if action == "send" {
        request.method = "POST";
        request.url = root;
        request
            .url
            .path_segments_mut()
            .map_err(|()| "Invalid Gmail endpoint")?
            .push("send");
        request.body = Some(send_payload(args)?);
        return send(&request);
    }
    if action == "delete" {
        let id = args["messageId"]
            .as_str()
            .filter(|id| valid_id(id))
            .ok_or("Invalid Gmail message ID")?;
        request.method = "POST";
        request.url = root;
        request
            .url
            .path_segments_mut()
            .map_err(|()| "Invalid Gmail endpoint")?
            .extend([id, "trash"]);
        request.body = None;
        return send(&request);
    }
    let zone = crate::clock::user_zone(profile);
    let day = chrono::Utc::now().with_timezone(&zone).date_naive();
    let since = crate::clock::stamp(day, chrono::NaiveTime::MIN, zone)?;
    let recruiting = words("recruiting_terms")
        .iter()
        .map(|term| {
            if term.contains(' ') {
                format!(r#""{term}""#)
            } else {
                term.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join(" ");
    let inbox = format!(
        r#"in:inbox after:{since} ((-category:promotions -category:social) OR is:starred OR ({{category:promotions category:social}} {{{recruiting}}}))"#
    );
    let query = match action {
        "unread" => inbox,
        "important" => format!("{inbox} is:important"),
        _ => return Err("Unknown Gmail action".into()),
    };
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
            .filter(|id| valid_id(id))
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
        request.url.query_pairs_mut().append_pair("format", "full");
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
        rows.push(json!({"id":id,"threadId":m["threadId"],"subject":header("Subject"),"from":header("From"),"date":header("Date"),"snippet":m["snippet"],"body":mail_body(&m),"unread":label("UNREAD"),"starred":label("STARRED"),"important":label("IMPORTANT") || label("STARRED")}));
    }
    Ok(json!({"messages":rows,"nextPageToken":result["nextPageToken"]}))
}
