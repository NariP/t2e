use super::{clip, json, Value};
use crate::language::words;

fn decision(text: &str) -> Option<&'static str> {
    match text
        .trim_matches(|c: char| c.is_whitespace() || matches!(c, '*' | '`' | '.' | '#'))
        .to_ascii_lowercase()
        .as_str()
    {
        word if words("review_pass").contains(&word) => Some("pass"),
        word if words("review_fix").contains(&word) => Some("fix"),
        _ => None,
    }
}

fn plain(text: &str) -> Option<Value> {
    let mut lines = text.lines().map(str::trim).filter(|s| !s.is_empty());
    let first = lines.next()?;
    let label = if let Some((key, value)) = first.split_once([':', '：']) {
        match key
            .trim_matches(['*', '#', ' '])
            .to_ascii_lowercase()
            .as_str()
        {
            word if words("verdict_labels").contains(&word) => value,
            _ => return None,
        }
    } else {
        first
    };
    let verdict = decision(label)?;
    let issues: Vec<_> = lines
        .take(12)
        .map(|s| s.trim_start_matches(['-', '*', ' ']))
        .collect();
    if verdict == "pass" && !issues.is_empty() {
        return None;
    }
    Some(json!({"verdict":verdict,"issues":issues}))
}

fn payload(body: &str) -> Option<Value> {
    let body = body.trim();
    if !body.contains('{') {
        return plain(body);
    }
    let blocks = body.split("```").skip(1).step_by(2);
    let block = blocks
        .filter(|block| {
            let tag = block.split_once('{').map(|(tag, _)| tag.trim());
            tag.is_some_and(|tag| {
                tag.is_empty()
                    || tag.eq_ignore_ascii_case("json")
                    || tag.eq_ignore_ascii_case("t2e-review")
            })
        })
        .last()
        .unwrap_or(body);
    let start = block.find('{')?;
    serde_json::from_str(block[start..].trim()).ok()
}

fn issue(value: &Value) -> Option<Value> {
    let text = value
        .as_str()
        .or_else(|| value["text"].as_str())
        .or_else(|| value["message"].as_str())?;
    let text = clip(text, 400);
    let location = clip(value["where"].as_str().unwrap_or_default(), 200);
    (!text.is_empty()).then(|| json!({"text":text,"where":location}))
}

pub(super) fn verdict(body: &str) -> Option<Value> {
    let value = payload(body)?;
    let mut verdict = decision(value["verdict"].as_str()?)?;
    let summary = clip(value["summary"].as_str().unwrap_or_default(), 300);
    let mut issues: Vec<_> = match value.get("issues").or_else(|| value.get("findings")) {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => items.iter().take(12).map(issue).collect::<Option<_>>()?,
        Some(item) => vec![issue(item)?],
    };
    if !issues.is_empty() {
        verdict = "fix";
    } else if verdict == "fix" && !summary.is_empty() {
        issues.push(json!({"text":summary}));
    }
    Some(json!({"verdict":verdict,"summary":summary,"issues":issues}))
}
