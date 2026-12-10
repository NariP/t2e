use super::*;
use rusqlite::OptionalExtension;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{BufRead, BufReader},
    time::UNIX_EPOCH,
};
fn stamp(v: &Value) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(v["timestamp"].as_str()?)
        .ok()
        .map(|v| v.timestamp())
}
fn next_line(reader: &mut impl BufRead, row: &mut Vec<u8>) -> Result<bool> {
    row.clear();
    let mut too_long = false;
    loop {
        let available = reader.fill_buf().map_err(err)?;
        if available.is_empty() {
            return Ok(!row.is_empty() || too_long);
        }
        let end = available.iter().position(|v| *v == b'\n');
        let n = end.unwrap_or(available.len());
        if !too_long && row.len() + n <= 4 * 1024 * 1024 {
            row.extend_from_slice(&available[..n]);
        } else {
            row.clear();
            too_long = true
        }
        reader.consume(n + usize::from(end.is_some()));
        if end.is_some() {
            return Ok(true);
        }
    }
}
fn file(db: &Connection, path: &Path, provider: &str, start: i64, now: i64) -> Result<()> {
    let mut input = BufReader::new(File::open(path).map_err(err)?);
    let mut model = "unknown".to_owned();
    let mut session = String::new();
    let mut previous = Value::Null;
    let mut buf = Vec::new();
    while next_line(&mut input, &mut buf)? {
        let Ok(v) = serde_json::from_slice::<Value>(&buf) else {
            continue;
        };
        let payload = &v["payload"];
        if provider == "codex" {
            match v["type"].as_str() {
                Some("session_meta") => {
                    if let Some(id) = payload["id"].as_str() {
                        session = id.into()
                    };
                    continue;
                }
                Some("turn_context") => {
                    if let Some(id) = payload["model"].as_str() {
                        model = id.into()
                    };
                    continue;
                }
                Some("event_msg") if payload["type"] == "token_count" => (),
                _ => continue,
            }
            if session.is_empty() {
                continue;
            }
            let range = &payload["info"]["total_token_usage"];
            let old = std::mem::replace(&mut previous, range.clone());
            let Some(at) = stamp(&v).filter(|t| *t >= start && *t <= now) else {
                continue;
            };
            for name in ["primary", "secondary"] {
                let opt = &payload["rate_limits"][name];
                if let (Some(used), Some(reset)) =
                    (opt["used_percent"].as_f64(), opt["resets_at"].as_i64())
                {
                    limit(db, provider, name, used, reset, at)?
                }
            }
            if !range.is_object() {
                previous = old;
                continue;
            }
            let event = format!(
                "{}:{}:{}:{}",
                session,
                n(range, "input_tokens"),
                n(range, "output_tokens"),
                n(range, "cached_input_tokens")
            );
            record(
                db,
                Entry {
                    provider,
                    source: "direct",
                    event: &event,
                    session: &session,
                    model: &model,
                    at,
                    tokens: Tokens::codex(range, &old),
                    cost: None,
                },
            )?;
        } else {
            let Some(at) = stamp(&v).filter(|t| *t >= start && *t <= now) else {
                continue;
            };
            if v["type"] == "rate_limit_event" {
                let info = &v["rate_limit_info"];
                if let (Some(name), Some(used), Some(reset)) = (
                    info["rateLimitType"].as_str(),
                    info["utilization"].as_f64(),
                    info["resetsAt"].as_i64(),
                ) {
                    if matches!(
                        name,
                        "five_hour" | "seven_day" | "seven_day_opus" | "seven_day_sonnet"
                    ) {
                        limit(db, provider, name, used * 100., reset, at)?;
                    }
                }
            }
            if v["type"] != "assistant" {
                continue;
            }
            let m = &v["message"];
            let (Some(id), Some(sid), Some(name)) = (
                m["id"].as_str(),
                v["sessionId"].as_str(),
                m["model"].as_str(),
            ) else {
                continue;
            };
            record(
                db,
                Entry {
                    provider,
                    source: "direct",
                    event: &format!("{sid}:{id}"),
                    session: sid,
                    model: name,
                    at,
                    tokens: Tokens::claude(&m["usage"]),
                    cost: None,
                },
            )?;
        }
    }
    Ok(())
}
pub(super) fn scan(db: &mut Connection, home: &Path, now: i64) -> Result<()> {
    let since = period(now)?;
    for (provider, dir) in [
        ("claude", ".claude/projects"),
        ("codex", ".codex/sessions"),
        ("codex", ".codex/archived_sessions"),
    ] {
        let base = home.join(dir);
        if !base.is_dir() {
            continue;
        }
        for entry in walkdir::WalkDir::new(base)
            .follow_links(false)
            .follow_root_links(false)
        {
            let e = entry.map_err(err)?;
            if !e.file_type().is_file() || !e.path().extension().is_some_and(|s| s == "jsonl") {
                continue;
            }
            let meta = e.metadata().map_err(err)?;
            let mtime = meta
                .modified()
                .map_err(err)?
                .duration_since(UNIX_EPOCH)
                .map_err(err)?;
            if mtime.as_secs() < since.max(0) as u64 {
                continue;
            }
            let key = format!(
                "{:x}",
                Sha256::digest(e.path().as_os_str().as_encoded_bytes())
            );
            let stamp = format!("{}:{}", meta.len(), mtime.as_nanos());
            let prior: Option<String> = db
                .query_row(
                    "SELECT stamp FROM usage_files WHERE digest=?",
                    [&key],
                    |r| r.get(0),
                )
                .optional()
                .map_err(err)?;
            if prior.as_deref() == Some(&stamp) {
                continue;
            }
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(err)?;
            file(&tx, e.path(), provider, since, now)?;
            tx.execute("INSERT INTO usage_files VALUES(?,?) ON CONFLICT(digest) DO UPDATE SET stamp=excluded.stamp",params![key,stamp]).map_err(err)?;
            tx.commit().map_err(err)?;
        }
    }
    db.execute("DELETE FROM usage_events WHERE at<?", [since])
        .map_err(err)?;
    Ok(())
}
