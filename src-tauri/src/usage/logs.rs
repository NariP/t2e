use super::*;
use crate::runners::RunnerAdapter;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufRead, BufReader, Seek, SeekFrom},
    path::PathBuf,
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
fn default_source() -> String {
    "direct".into()
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Cursor {
    offset: u64,
    session: String,
    model: String,
    previous: Value,
    turns: BTreeMap<String, TurnState>,
    #[serde(default = "default_source")]
    pub(crate) source: String,
    #[serde(default)]
    pub(crate) profile_id: String,
}
impl Default for Cursor {
    fn default() -> Self {
        Self {
            offset: 0,
            session: String::new(),
            model: "unknown".into(),
            previous: Value::Null,
            turns: BTreeMap::new(),
            source: default_source(),
            profile_id: String::new(),
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct TurnState {
    number: u64,
    key: Option<String>,
    last: Option<String>,
}
impl TurnState {
    fn observe(&mut self, fallback: Option<&str>) {
        let key = self
            .key
            .clone()
            .or_else(|| fallback.map(|id| format!("{:x}", Sha256::digest(id))));
        if key.is_none() || key != self.last {
            self.number += 1;
            self.last = key;
        }
    }
}

fn signal(
    db: &Connection,
    provider: &str,
    session: &str,
    kind: &str,
    at: i64,
    cursor: &Cursor,
) -> Result<()> {
    let category = match kind {
        "context_compacted" | "compact_boundary" | "compacted" => "compaction",
        "retry" | "api_retry" => "retry",
        "error" | "turn.failed" | "api_error" => "error",
        "correction" | "user_correction" => "correction",
        _ => return Ok(()),
    };
    if !session.is_empty() && session.len() <= 250 {
        db.execute(
            "INSERT INTO usage_signals(provider,session,at,category,position,from_app)
             VALUES(?,?,?,?,?,?) ON CONFLICT DO UPDATE SET from_app=MAX(from_app,excluded.from_app)",
            params![provider,session,at,category,cursor.offset as i64,cursor.source=="app"]
        ).map_err(err)?;
    }
    Ok(())
}

fn file(
    db: &Connection,
    path: &Path,
    adapter: &dyn RunnerAdapter,
    window: (i64, i64),
    from: Cursor,
    skipped: &mut usize,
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
            adapter.read_session_log(db, &v, window, &mut current)?;
        } else {
            *skipped += 1;
        }
        if line == Line::Complete {
            current.offset = read;
            saved = current.clone();
        }
    }
    Ok(saved)
}
fn record_log(db: &Connection, profile: &str, e: Entry) -> Result<()> {
    let args = (
        e.provider,
        e.source,
        e.event,
        profile,
        e.tokens.write_long as i64,
        e.tokens.long_context,
        e.tokens.total() as i64,
    );
    record(db, e)?;
    db.execute(
        "INSERT INTO usage_log_meta
        SELECT provider,source,event,?4,?5,?6 FROM usage_events
        WHERE provider=?1 AND source=?2 AND event=?3 AND tokens=?7
        ON CONFLICT(provider,source,event) DO UPDATE SET
        hour=excluded.hour,long_context=excluded.long_context,profile=excluded.profile",
        args,
    )
    .map_err(err)?;
    Ok(())
}
pub(crate) fn codex(
    db: &Connection,
    v: &Value,
    provider: &str,
    (start, now): (i64, i64),
    c: &mut Cursor,
) -> Result<()> {
    let payload = &v["payload"];
    match v["type"].as_str() {
        Some("session_meta") => {
            if let Some(id) = payload["id"].as_str() {
                if id != c.session {
                    c.previous = Value::Null;
                    c.session = id.into();
                }
            };
            return Ok(());
        }
        Some("turn_context") => {
            c.turns.entry(c.session.clone()).or_default().key = payload["turn_id"]
                .as_str()
                .map(|id| format!("{:x}", Sha256::digest(id)));
            if let Some(id) = payload["model"].as_str() {
                c.model = id.into()
            };
            return Ok(());
        }
        Some("event_msg") if payload["type"] == "token_count" => (),
        Some("event_msg" | "compacted") => {
            if let Some(at) = stamp(v).filter(|t| *t >= start && *t <= now) {
                let kind = if v["type"] == "compacted" {
                    "compacted"
                } else {
                    payload["type"].as_str().unwrap_or_default()
                };
                signal(db, provider, &c.session, kind, at, c)?;
            }
            return Ok(());
        }
        _ => return Ok(()),
    }
    if c.session.is_empty() || c.session.len() > 250 {
        return Ok(());
    }
    let turn = c.turns.entry(c.session.clone()).or_default();
    let range = &payload["info"]["total_token_usage"];
    let mut tokens = Tokens::codex(range, &c.previous);
    tokens.long_context = pricing::is_long_context(
        &c.model,
        n(&payload["info"]["last_token_usage"], "input_tokens"),
    );
    if range.is_object() {
        c.previous = json!({
            "input_tokens": n(range,"input_tokens"),
            "output_tokens": n(range,"output_tokens"),
            "cached_input_tokens": n(range,"cached_input_tokens"),
            "cache_write_input_tokens": n(range,"cache_write_input_tokens")
        });
        if tokens.total() > 0 {
            turn.observe(None);
        }
    }
    let Some(at) = stamp(v).filter(|t| *t >= start && *t <= now) else {
        return Ok(());
    };
    for name in ["primary", "secondary"] {
        let opt = &payload["rate_limits"][name];
        if let (Some(used), Some(reset)) = (opt["used_percent"].as_f64(), opt["resets_at"].as_i64())
        {
            limit_profile(db, provider, &c.profile_id, name, used, reset, at)?
        }
    }
    if !range.is_object() {
        return Ok(());
    }
    let event = format!(
        "{}:{}:{}:{}",
        c.session,
        n(range, "input_tokens"),
        n(range, "output_tokens"),
        n(range, "cached_input_tokens")
    );
    let source = if c.source.is_empty() {
        "direct"
    } else {
        c.source.as_str()
    };
    record_log(
        db,
        &c.profile_id,
        Entry {
            provider,
            source,
            event: &event,
            session: &c.session,
            model: &c.model,
            at,
            tokens,
            turn: turn.number,
            from_log: true,
            cost: None,
        },
    )
}
pub(crate) fn claude(
    db: &Connection,
    v: &Value,
    provider: &str,
    (start, now): (i64, i64),
    c: &mut Cursor,
) -> Result<()> {
    let at = stamp(v).filter(|t| *t >= start && *t <= now);
    if v["type"] == "rate_limit_event" {
        let Some(at) = at else { return Ok(()) };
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
                limit_profile(db, provider, &c.profile_id, name, used * 100., reset, at)?;
            }
        }
    }
    let Some(sid) = v["sessionId"]
        .as_str()
        .filter(|id| !id.is_empty() && id.len() <= 250)
    else {
        return Ok(());
    };
    let m = &v["message"];
    if v["type"] == "user"
        && v["toolUseResult"].is_null()
        && !m["content"]
            .as_array()
            .is_some_and(|parts| parts.iter().any(|p| p["type"] == "tool_result"))
    {
        c.turns.entry(sid.into()).or_default().key = Some(c.offset.to_string());
    }
    if v["type"] != "assistant" {
        if let Some(at) = at {
            let kind = if v["type"] == "system" {
                &v["subtype"]
            } else {
                &v["type"]
            };
            signal(db, provider, sid, kind.as_str().unwrap_or_default(), at, c)?;
        }
        return Ok(());
    }
    let (Some(id), Some(name)) = (m["id"].as_str(), m["model"].as_str()) else {
        return Ok(());
    };
    let tokens = Tokens::claude(&m["usage"]);
    if tokens.total() == 0 || name == "<synthetic>" || id.is_empty() {
        return Ok(());
    }
    let turn = c.turns.entry(sid.into()).or_default();
    turn.observe(Some(id));
    let Some(at) = at else { return Ok(()) };
    let source = if c.source.is_empty() {
        "direct"
    } else {
        c.source.as_str()
    };
    record_log(
        db,
        &c.profile_id,
        Entry {
            provider,
            source,
            event: &format!("{sid}:{id}"),
            session: sid,
            model: name,
            at,
            tokens,
            turn: turn.number,
            from_log: true,
            cost: None,
        },
    )
}
#[derive(Default, Debug, PartialEq)]
pub(super) struct Scanned {
    pub checked: usize,
    pub files: usize,
    pub bytes: u64,
    pub skipped: usize,
}
fn scan_roots(
    db: &mut Connection,
    roots: Vec<(&'static dyn RunnerAdapter, PathBuf, &'static str, String)>,
    now: i64,
) -> Result<Scanned> {
    use std::os::unix::fs::MetadataExt;
    let since = period(now)?;
    let mut scanned = Scanned::default();
    for (adapter, base, source, profile_id) in roots {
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
            scanned.checked += 1;
            let key = format!(
                "{:x}",
                Sha256::digest(e.path().as_os_str().as_encoded_bytes())
            );
            let stamp = format!("{}:{}:{}:turns", meta.ino(), meta.len(), mtime.as_nanos());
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
            let mut from = prior
                .filter(|(old, _)| old.split(':').next() == stamp.split(':').next())
                .and_then(|(_, cursor)| serde_json::from_str::<Cursor>(&cursor).ok())
                .filter(|cursor| cursor.offset <= meta.len())
                .unwrap_or_default();
            from.source = source.to_owned();
            from.profile_id = profile_id.clone();
            let offset = from.offset;
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(err)?;
            let cursor = file(
                &tx,
                e.path(),
                adapter,
                (since, now),
                from,
                &mut scanned.skipped,
            )?;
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
    Ok(scanned)
}

fn prune(db: &mut Connection, since: i64) -> Result<()> {
    let expired:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM usage_events WHERE at<?1) OR EXISTS(SELECT 1 FROM usage_signals WHERE at<?1)",[since],|r|r.get(0)).map_err(err)?;
    if !expired {
        return Ok(());
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute("DELETE FROM usage_events WHERE at<?", [since])
        .map_err(err)?;
    tx.execute("DELETE FROM usage_signals WHERE at<?", [since])
        .map_err(err)?;
    tx.commit().map_err(err)
}

pub(super) fn scan_profiles(db: &mut Connection, root: &Path, now: i64) -> Result<Scanned> {
    let profiles = crate::onboarding::profiles::list_profiles(root)?;
    let mut roots = Vec::new();
    for profile in profiles {
        let adapter = profile.runner.adapter();
        for rel in adapter.profile_session_logs() {
            roots.push((adapter, profile.dir.join(rel), "app", profile.id.clone()));
        }
    }
    let since = period(now)?;
    let scanned = scan_roots(db, roots, now)?;
    prune(db, since)?;
    Ok(scanned)
}

pub(super) fn scan(db: &mut Connection, home: &Path, now: i64) -> Result<Scanned> {
    let since = period(now)?;
    let roots = RunnerId::ALL
        .into_iter()
        .flat_map(|id| {
            let adapter = id.adapter();
            adapter
                .session_logs()
                .iter()
                .map(move |dir| (adapter, home.join(dir), "direct", String::new()))
        })
        .collect();
    let scanned = scan_roots(db, roots, now)?;
    prune(db, since)?;
    Ok(scanned)
}
