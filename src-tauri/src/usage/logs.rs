use super::*;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{BufRead, BufReader, Seek, SeekFrom},
    time::UNIX_EPOCH,
};
fn stamp(v: &Value) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(v["timestamp"].as_str()?)
        .ok()
        .map(|v| v.timestamp())
}
fn next_line(reader: &mut impl BufRead, row: &mut Vec<u8>, read: &mut u64) -> Result<Line> {
    row.clear();
    let mut too_long = false;
    loop {
        let available = reader.fill_buf().map_err(err)?;
        if available.is_empty() {
            return Ok(if !row.is_empty() || too_long {
                Line::Partial
            } else {
                Line::End
            });
        }
        let end = available.iter().position(|v| *v == b'\n');
        let n = end.unwrap_or(available.len());
        if !too_long && row.len() + n <= 4 * 1024 * 1024 {
            row.extend_from_slice(&available[..n]);
        } else {
            row.clear();
            too_long = true
        }
        let used = n + usize::from(end.is_some());
        reader.consume(used);
        *read += used as u64;
        if end.is_some() {
            return Ok(Line::Complete);
        }
    }
}
#[derive(PartialEq)]
enum Line {
    Complete,
    Partial,
    End,
}
#[derive(Clone, Serialize, Deserialize)]
struct Cursor {
    offset: u64,
    session: String,
    model: String,
    previous: Value,
}
impl Default for Cursor {
    fn default() -> Self {
        Self {
            offset: 0,
            session: String::new(),
            model: "unknown".into(),
            previous: Value::Null,
        }
    }
}
fn file(
    db: &Connection,
    path: &Path,
    provider: &str,
    (start, now): (i64, i64),
    from: Cursor,
) -> Result<Cursor> {
    let mut handle = File::open(path).map_err(err)?;
    handle.seek(SeekFrom::Start(from.offset)).map_err(err)?;
    let mut input = BufReader::new(handle);
    let mut read = from.offset;
    let mut current = from.clone();
    let mut saved = from;
    let mut buf = Vec::new();
    loop {
        let line = next_line(&mut input, &mut buf, &mut read)?;
        if line == Line::End {
            break;
        }
        if let Ok(v) = serde_json::from_slice::<Value>(&buf) {
            entry(db, &v, provider, (start, now), &mut current)?;
        }
        if line == Line::Complete {
            current.offset = read;
            saved = current.clone();
        }
    }
    Ok(saved)
}
fn entry(
    db: &Connection,
    v: &Value,
    provider: &str,
    (start, now): (i64, i64),
    c: &mut Cursor,
) -> Result<()> {
    let payload = &v["payload"];
    if provider == "codex" {
        match v["type"].as_str() {
            Some("session_meta") => {
                if let Some(id) = payload["id"].as_str() {
                    c.session = id.into()
                };
                return Ok(());
            }
            Some("turn_context") => {
                if let Some(id) = payload["model"].as_str() {
                    c.model = id.into()
                };
                return Ok(());
            }
            Some("event_msg") if payload["type"] == "token_count" => (),
            _ => return Ok(()),
        }
        if c.session.is_empty() {
            return Ok(());
        }
        let range = &payload["info"]["total_token_usage"];
        let old = std::mem::replace(&mut c.previous, range.clone());
        let Some(at) = stamp(v).filter(|t| *t >= start && *t <= now) else {
            return Ok(());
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
            c.previous = old;
            return Ok(());
        }
        let event = format!(
            "{}:{}:{}:{}",
            c.session,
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
                session: &c.session,
                model: &c.model,
                at,
                tokens: Tokens::codex(range, &old),
                cost: None,
            },
        )?;
    } else {
        let Some(at) = stamp(v).filter(|t| *t >= start && *t <= now) else {
            return Ok(());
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
            return Ok(());
        }
        let m = &v["message"];
        let (Some(id), Some(sid), Some(name)) = (
            m["id"].as_str(),
            v["sessionId"].as_str(),
            m["model"].as_str(),
        ) else {
            return Ok(());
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
    Ok(())
}
#[derive(Default, Debug, PartialEq)]
pub(super) struct Scanned {
    pub files: usize,
    pub bytes: u64,
}
pub(super) fn scan(db: &mut Connection, home: &Path, now: i64) -> Result<Scanned> {
    use std::os::unix::fs::MetadataExt;
    let since = period(now)?;
    let mut scanned = Scanned::default();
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
            let stamp = format!("{}:{}:{}", meta.ino(), meta.len(), mtime.as_nanos());
            let prior: Option<(String, String)> = db
                .query_row(
                    "SELECT stamp,cursor FROM usage_cursors WHERE digest=?",
                    [&key],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(err)?;
            if prior.as_ref().is_some_and(|(old, _)| *old == stamp) {
                continue;
            }
            let from = prior
                .filter(|(old, _)| old.split(':').next() == stamp.split(':').next())
                .and_then(|(_, cursor)| serde_json::from_str::<Cursor>(&cursor).ok())
                .filter(|cursor| cursor.offset <= meta.len())
                .unwrap_or_default();
            let offset = from.offset;
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(err)?;
            let cursor = file(&tx, e.path(), provider, (since, now), from)?;
            tx.execute(
                "INSERT INTO usage_cursors VALUES(?,?,?) ON CONFLICT(digest) DO UPDATE SET stamp=excluded.stamp,cursor=excluded.cursor",
                params![key, stamp, serde_json::to_string(&cursor).map_err(err)?],
            )
            .map_err(err)?;
            tx.commit().map_err(err)?;
            scanned.files += 1;
            scanned.bytes += meta.len().saturating_sub(offset);
        }
    }
    db.execute("DELETE FROM usage_events WHERE at<?", [since])
        .map_err(err)?;
    Ok(scanned)
}
