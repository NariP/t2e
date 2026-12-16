pub mod catalog;
pub mod context;
pub mod insights;
pub(crate) mod logs;
mod pricing;
pub mod quota;
pub mod renderer_report;
#[cfg(test)]
mod tests;
use crate::{onboarding::RunnerId, profile::ProfileRoot};
use chrono::{Days, Local, TimeZone};
use logs::scan;
use rusqlite::{params, Connection, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;
use tauri::State;
use uuid::Uuid;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl ToString) -> String {
    e.to_string()
}
fn open(root: &Path) -> Result<Connection> {
    crate::workspace::model::database(root)
}
pub(crate) fn setup(connection: &mut Connection) -> Result<()> {
    let db = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS usage_events(provider TEXT NOT NULL,source TEXT NOT NULL,event TEXT NOT NULL,session TEXT NOT NULL,model TEXT NOT NULL,at INTEGER NOT NULL,tokens INTEGER NOT NULL,usd REAL,PRIMARY KEY(provider,source,event));CREATE INDEX IF NOT EXISTS usage_period ON usage_events(at);CREATE INDEX IF NOT EXISTS usage_session ON usage_events(provider,session,source);CREATE TABLE IF NOT EXISTS usage_limits(provider TEXT NOT NULL,profile_id TEXT NOT NULL DEFAULT '',bucket TEXT NOT NULL,used REAL NOT NULL,reset INTEGER NOT NULL,seen INTEGER NOT NULL,PRIMARY KEY(provider,profile_id,bucket));DROP TABLE IF EXISTS usage_files;CREATE TABLE IF NOT EXISTS usage_cursors(digest TEXT PRIMARY KEY,stamp TEXT NOT NULL,cursor TEXT NOT NULL);").map_err(err)?;
    let has_profile: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('usage_limits') WHERE name='profile_id')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !has_profile {
        db.execute_batch(
            "ALTER TABLE usage_limits RENAME TO usage_limits_legacy;
             CREATE TABLE usage_limits(provider TEXT NOT NULL,profile_id TEXT NOT NULL DEFAULT '',bucket TEXT NOT NULL,used REAL NOT NULL,reset INTEGER NOT NULL,seen INTEGER NOT NULL,PRIMARY KEY(provider,profile_id,bucket));
             INSERT INTO usage_limits(provider,profile_id,bucket,used,reset,seen) SELECT provider,'',bucket,used,reset,seen FROM usage_limits_legacy;
             DROP TABLE usage_limits_legacy;",
        )
        .map_err(err)?;
    }
    db.execute_batch(insights::SCHEMA).map_err(err)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS usage_log_meta(
        provider TEXT NOT NULL,source TEXT NOT NULL,event TEXT NOT NULL,
        profile TEXT NOT NULL,hour INTEGER NOT NULL,long_context INTEGER NOT NULL,
        PRIMARY KEY(provider,source,event),
        FOREIGN KEY(provider,source,event) REFERENCES usage_events(provider,source,event) ON DELETE CASCADE
    );").map_err(err)?;
    db.commit().map_err(err)?;
    Ok(())
}
#[derive(Default, Clone, Copy)]
struct Tokens {
    input: u64,
    cached: u64,
    write: u64,
    write_long: u64,
    long_context: bool,
    output: u64,
}
fn n(v: &Value, k: &str) -> u64 {
    v[k].as_u64().unwrap_or(0).min(i64::MAX as u64 / 8)
}
impl Tokens {
    fn total(self) -> u64 {
        self.input + self.cached + self.write + self.write_long + self.output
    }
    fn breakdown(self) -> pricing::TokenBreakdown {
        pricing::TokenBreakdown {
            input: self.input,
            output: self.output,
            cache_read: self.cached,
            cache_write: self.write,
            cache_write_hour: self.write_long,
        }
    }
    fn price(self, model: &str) -> Option<f64> {
        pricing::calculate(model, &self.breakdown(), self.long_context)
    }
    fn claude(v: &Value) -> Self {
        let hour = n(&v["cache_creation"], "ephemeral_1h_input_tokens");
        Self {
            input: n(v, "input_tokens"),
            output: n(v, "output_tokens"),
            cached: n(v, "cache_read_input_tokens"),
            write: n(v, "cache_creation_input_tokens").saturating_sub(hour),
            write_long: hour,
            long_context: false,
        }
    }
    fn codex(v: &Value, prev: &Value) -> Self {
        let diff = |key| n(v, key).saturating_sub(n(prev, key));
        let cached = diff("cached_input_tokens");
        let write = diff("cache_write_input_tokens");
        Self {
            input: diff("input_tokens").saturating_sub(cached + write),
            cached,
            write,
            write_long: 0,
            long_context: false,
            output: diff("output_tokens"),
        }
    }
}
pub(super) fn backfill_null_usd(db: &mut Connection) -> Result<()> {
    let mut query = db
        .prepare(
            "SELECT e.provider, e.source, e.event, e.model, d.input_tokens, d.output_tokens,
                d.cache_read_tokens, d.cache_write_tokens
         FROM usage_events e JOIN usage_details d USING(provider,source,event)
         WHERE e.usd IS NULL AND d.input_tokens >= 0 AND d.output_tokens >= 0
           AND d.cache_read_tokens >= 0 AND d.cache_write_tokens >= 0",
        )
        .map_err(err)?;
    let mut rows = query.query([]).map_err(err)?;
    let mut updates = Vec::new();
    while let Some(row) = rows.next().map_err(err)? {
        let tokens = pricing::TokenBreakdown {
            input: row.get::<_, i64>(4).map_err(err)? as u64,
            output: row.get::<_, i64>(5).map_err(err)? as u64,
            cache_read: row.get::<_, i64>(6).map_err(err)? as u64,
            cache_write: row.get::<_, i64>(7).map_err(err)? as u64,
            cache_write_hour: 0,
        };
        let model = row.get::<_, String>(3).map_err(err)?;
        if let Some(cost) = pricing::calculate(&model, &tokens, false) {
            updates.push((
                cost,
                row.get::<_, String>(0).map_err(err)?,
                row.get::<_, String>(1).map_err(err)?,
                row.get::<_, String>(2).map_err(err)?,
            ));
        }
    }
    drop(rows);
    drop(query);
    if updates.is_empty() {
        return Ok(());
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut update = tx.prepare(
        "UPDATE usage_events SET usd=? WHERE provider=? AND source=? AND event=? AND usd IS NULL"
    ).map_err(err)?;
    for (cost, provider, source, event) in updates {
        update
            .execute(params![cost, provider, source, event])
            .map_err(err)?;
    }
    drop(update);
    tx.commit().map_err(err)
}

struct Entry<'a> {
    provider: &'a str,
    source: &'a str,
    event: &'a str,
    session: &'a str,
    model: &'a str,
    at: i64,
    tokens: Tokens,
    turn: u64,
    from_log: bool,
    cost: Option<f64>,
}
fn record(db: &Connection, e: Entry) -> Result<()> {
    if e.tokens.total() == 0 {
        return Ok(());
    }
    let model = if !e.model.is_empty()
        && e.model.len() <= 150
        && e.model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.:/".contains(&b))
    {
        e.model
    } else {
        "unknown"
    };
    if e.session.len() > 250 || e.event.len() > 900 {
        return Ok(());
    }
    let usd = e
        .cost
        .filter(|x| x.is_finite() && *x >= 0.)
        .or_else(|| e.tokens.price(model));
    let changed = db
        .execute(
            "INSERT INTO usage_events VALUES(?,?,?,?,?,?,?,?)
             ON CONFLICT(provider,source,event) DO UPDATE SET tokens=excluded.tokens,usd=excluded.usd
             WHERE excluded.tokens>usage_events.tokens",
            params![
                e.provider,
                e.source,
                e.event,
                e.session,
                model,
                e.at,
                e.tokens.total() as i64,
                usd
            ],
        )
        .map_err(err)?;
    db.execute(
        "INSERT INTO usage_details(provider,source,event,turn,from_log,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens)
         SELECT provider,source,event,?4,?5,?6,?7,?8,?9 FROM usage_events
         WHERE provider=?1 AND source=?2 AND event=?3 AND tokens=?10
         ON CONFLICT(provider,source,event) DO UPDATE SET
            input_tokens=excluded.input_tokens,output_tokens=excluded.output_tokens,
            cache_read_tokens=excluded.cache_read_tokens,cache_write_tokens=excluded.cache_write_tokens
         WHERE ?11",
        params![
            e.provider,
            e.source,
            e.event,
            e.turn as i64,
            e.from_log,
            e.tokens.input as i64,
            e.tokens.output as i64,
            e.tokens.cached as i64,
            (e.tokens.write + e.tokens.write_long) as i64,
            e.tokens.total() as i64,
            changed > 0
        ],
    ).map_err(err)?;
    Ok(())
}
fn limit_profile(
    db: &Connection,
    provider: &str,
    profile_id: &str,
    bucket: &str,
    used: f64,
    reset: i64,
    seen: i64,
) -> Result<()> {
    if (0.0..=100.0).contains(&used) && reset > 0 && bucket.len() <= 64 {
        db.execute(
            "INSERT INTO usage_limits(provider,profile_id,bucket,used,reset,seen) VALUES(?,?,?,?,?,?) ON CONFLICT(provider,profile_id,bucket) DO UPDATE SET used=excluded.used,reset=excluded.reset,seen=excluded.seen WHERE excluded.seen>=usage_limits.seen",
            params![provider, profile_id, bucket, used, reset, seen],
        )
        .map_err(err)?;
    }
    Ok(())
}
pub(crate) fn record_app(
    db: &Connection,
    runner: RunnerId,
    model: &str,
    raw: &str,
    at: i64,
) -> Result<()> {
    let tx =
        rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    runner.adapter().record_receipt(&tx, model, raw, at)?;
    tx.commit().map_err(err)
}
pub(crate) fn claude_receipt(
    db: &Connection,
    provider: &str,
    model: &str,
    raw: &str,
    at: i64,
) -> Result<()> {
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return Ok(());
    };
    let fallback = Uuid::new_v4().to_string();
    let session = v["session_id"].as_str().unwrap_or(&fallback);
    if let Some(models) = v["modelUsage"].as_object().filter(|m| !m.is_empty()) {
        for (name, u) in models {
            let tokens = Tokens {
                input: n(u, "inputTokens"),
                cached: n(u, "cacheReadInputTokens"),
                write: n(u, "cacheCreationInputTokens"),
                write_long: 0,
                long_context: false,
                output: n(u, "outputTokens"),
            };
            let cost = u["costUSD"].as_f64().or_else(|| {
                (models.len() == 1)
                    .then(|| v["total_cost_usd"].as_f64())
                    .flatten()
            });
            record(
                db,
                Entry {
                    provider,
                    source: "app",
                    event: &format!("{session}:{name}"),
                    session,
                    model: name,
                    at,
                    tokens,
                    turn: 1,
                    from_log: false,
                    cost,
                },
            )?;
        }
    } else {
        record(
            db,
            Entry {
                provider,
                source: "app",
                event: session,
                session,
                model,
                at,
                turn: 1,
                from_log: false,
                tokens: Tokens::claude(&v["usage"]),
                cost: v["total_cost_usd"].as_f64(),
            },
        )?;
    }
    Ok(())
}
pub(crate) fn codex_receipt(
    db: &Connection,
    provider: &str,
    model: &str,
    raw: &str,
    at: i64,
) -> Result<()> {
    let mut session = Uuid::new_v4().to_string();
    let mut seq = 0;
    for line in raw.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        match v["type"].as_str() {
            Some("thread.started") => {
                if let Some(id) = v["thread_id"].as_str() {
                    session = id.into();
                }
            }
            Some("turn.completed") => {
                record(
                    db,
                    Entry {
                        provider,
                        source: "app",
                        event: &format!("{session}:{seq}"),
                        session: &session,
                        model,
                        at,
                        turn: seq + 1,
                        from_log: false,
                        tokens: Tokens::codex(&v["usage"], &Value::Null),
                        cost: None,
                    },
                )?;
                seq += 1;
            }
            _ => (),
        }
    }
    Ok(())
}
pub(crate) fn capture(root: &Path, runner: RunnerId, model: &str, raw: &str) -> Result<()> {
    let db = open(root)?;
    record_app(&db, runner, model, raw, chrono::Utc::now().timestamp())
}
fn period(now: i64) -> Result<i64> {
    let d = Local
        .timestamp_opt(now, 0)
        .single()
        .ok_or("Invalid clock")?
        .date_naive()
        .checked_sub_days(Days::new(6))
        .ok_or("Invalid date")?;
    Local
        .from_local_datetime(&d.and_time(chrono::NaiveTime::MIN))
        .earliest()
        .map(|d| d.timestamp())
        .ok_or("Invalid local date".into())
}
fn report(db: &Connection, now: i64) -> Result<Value> {
    report_for(db, now, true)
}

fn report_for(db: &Connection, now: i64, include_direct: bool) -> Result<Value> {
    let since = period(now)?;
    let mut q = db.prepare(
        "SELECT provider,model,source,SUM(tokens),CASE WHEN COUNT(usd)=COUNT(*) THEN SUM(usd) END
         FROM usage_events e WHERE at BETWEEN ?1 AND ?2 AND (source='app' OR
         (?3 AND NOT EXISTS(SELECT 1 FROM usage_events a WHERE a.source='app'
          AND a.provider=e.provider AND a.session=e.session)))
         GROUP BY provider,model,source ORDER BY provider,model,source"
    ).map_err(err)?;
    let rows = q
        .query_map(params![since, now, include_direct], |r| {
            Ok(json!({
                "provider": r.get::<_,String>(0)?,
                "model": r.get::<_,String>(1)?,
                "source": r.get::<_,String>(2)?,
                "tokens": r.get::<_,i64>(3)?,
                "usd": r.get::<_,Option<f64>>(4)?
            }))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut q = db
        .prepare(
            "SELECT provider,profile_id,bucket,used,reset,seen FROM usage_limits ORDER BY provider,profile_id,bucket",
        )
        .map_err(err)?;
    let limits=q.query_map([],|r|Ok(json!({"provider":r.get::<_,String>(0)?,"profileId":r.get::<_,String>(1)?,"bucket":r.get::<_,String>(2)?,"used":r.get::<_,f64>(3)?,"resetsAt":r.get::<_,i64>(4)?,"seen":r.get::<_,i64>(5)?}))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    let config = insights::Config {
        include_direct,
        ..Default::default()
    };
    let insights = insights::analyze(db, since, now, &config)?;
    Ok(json!({"since":since,"through":now,"rows":rows,"limits":limits,"insights":insights}))
}
pub fn read(root: &Path, logs: Option<&Path>, now: i64) -> Result<Value> {
    let mut db = open(root)?;
    logs::scan_profiles(&mut db, root, now)?;
    if let Some(home) = logs {
        scan(&mut db, home, now)?;
    }
    report_for(&db, now, logs.is_some())
}
#[tauri::command(async)]
pub fn usage_tokens(root: State<ProfileRoot>, include_direct: bool) -> Result<Value> {
    let home = if include_direct {
        if std::env::var_os("T2E_PROFILE_ROOT").is_some() || crate::dev::isolated() {
            return Err("Personal CLI usage is disabled in isolated profiles.".into());
        }
        Some(std::path::PathBuf::from(
            std::env::var_os("HOME").ok_or("Home folder unavailable")?,
        ))
    } else {
        None
    };
    read(&root.0, home.as_deref(), chrono::Utc::now().timestamp())
}
