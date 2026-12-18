use super::{params, Connection, Request, Value};

fn text(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= 1000)
}
pub(in crate::workspace) fn valid(outcome: &Value) -> bool {
    let summarized = text(&outcome["summary"]) || outcome["status"] == "partial";
    if outcome["source"] != "agent_report" || !summarized {
        return false;
    }
    let (Some(evidence), Some(remaining)) = (
        outcome["evidence"].as_array(),
        outcome["remaining"].as_array(),
    ) else {
        return false;
    };
    if ![evidence, remaining]
        .iter()
        .all(|list| list.len() <= 20 && list.iter().all(text))
    {
        return false;
    }
    let labelled = matches!(
        outcome["evidenceKind"].as_str(),
        Some("direct" | "inferred")
    ) && text(&outcome["basis"]);
    match outcome["status"].as_str() {
        Some("partial") => text(&outcome["answer"]) && !evidence.is_empty() && labelled,
        Some("completed") => !evidence.is_empty() && remaining.is_empty(),
        Some("incomplete" | "needs_input") => !remaining.is_empty(),
        _ => false,
    }
}
pub fn save(db: &Connection, request: &Request, outcome: &Value) -> Result<(), String> {
    let report = if valid(outcome) {
        serde_json::json!({"source":"agent_report","status":outcome["status"],"summary":outcome["summary"],"answer":outcome["answer"],"remaining":outcome["remaining"],"evidence":outcome["evidence"],"evidenceKind":outcome["evidenceKind"],"basis":outcome["basis"]})
    } else {
        serde_json::json!({"status":"unverified"})
    };
    db.execute(
        "INSERT OR REPLACE INTO run_outcomes(thread,request,body) VALUES(?,?,?)",
        params![request.thread, request.request, report.to_string()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
pub(in crate::workspace) fn evidence_line(outcome: &Value) -> Option<String> {
    let label = match outcome["evidenceKind"].as_str()? {
        "direct" => "직접 확인",
        "inferred" => "추정",
        _ => return None,
    };
    Some(format!("근거: {label} · {}", outcome["basis"].as_str()?))
}
pub fn diagnostic(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    let reason = [
        "canusetool will not be invoked",
        "permission denied",
        "unauthorized",
        "forbidden",
        "unauthenticated",
        "invalid credentials",
        "rate limit",
        "quota",
        "timeout",
        "timed out",
        "transport error",
        "connection refused",
        "connection reset",
        "econnreset",
        "econnrefused",
        "not found",
        "invalid request",
        "out of memory",
        "warning",
    ]
    .into_iter()
    .find(|known| lower.contains(known))
    .unwrap_or("runtime diagnostic");
    serde_json::json!({"reason":reason,"bytes":raw.len()}).to_string()
}
pub fn masked(raw: &str) -> String {
    let mut private = false;
    let mut result = String::new();
    for line in raw.lines() {
        let lower = line.to_ascii_lowercase();
        if lower.contains("-----begin") && lower.contains("private key") {
            private = true;
        }
        let sensitive = [
            "authorization",
            "cookie",
            "bearer ",
            "basic ",
            "password",
            "passwd",
            "secret",
            "token",
            "credential",
            "client_secret",
            "keychain",
            "signature=",
            "sessionid",
            "session_id",
            "auth=",
            "api key",
            "api_key",
            "access key",
            "private key",
            "--key ",
            "key:",
            "key\"",
            "sk_",
            "apikey",
            "api-key",
            "access_key",
            "private_key",
            "key=",
            "sk-",
            "ghp_",
            "gho_",
            "github_pat_",
            "xox",
            "aiza",
            "eyj",
            "-----begin",
        ]
        .iter()
        .filter_map(|marker| lower.find(marker))
        .min();
        if private || (lower.contains("://") && lower.contains('@')) {
            result.push_str("[REDACTED]");
        } else if let Some(at) = sensitive {
            result.push_str(&line[..at]);
            result.push_str("[REDACTED]");
        } else {
            result.push_str(line);
        }
        if lower.contains("-----end") {
            private = false;
        }
        if result.len() > 8000 {
            break;
        }
        result.push('\n');
    }
    result.trim().chars().take(2000).collect()
}
