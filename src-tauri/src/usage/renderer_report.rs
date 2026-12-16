use chrono::{DateTime, Duration, FixedOffset, Utc};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};
use walkdir::WalkDir;

pub use super::pricing::TokenBreakdown as Tokens;

impl Tokens {
    fn add(&mut self, other: &Self) {
        self.input += other.input;
        self.cache_read += other.cache_read;
        self.cache_write += other.cache_write;
        self.cache_write_hour += other.cache_write_hour;
        self.output += other.output;
    }
    fn total(&self) -> u64 {
        self.input + self.cache_read + self.cache_write + self.cache_write_hour + self.output
    }
    fn merge_max(&mut self, other: &Self) {
        self.input = self.input.max(other.input);
        self.cache_read = self.cache_read.max(other.cache_read);
        self.cache_write = self.cache_write.max(other.cache_write);
        self.cache_write_hour = self.cache_write_hour.max(other.cache_write_hour);
        self.output = self.output.max(other.output);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub date: String,
    pub provider: String,
    pub model: String,
    pub tokens: Tokens,
    pub requests: u64,
    pub sessions: usize,
    pub estimated_usd: Option<f64>,
    pub has_unpriced: bool,
    pub app_tokens: Tokens,
    pub app_requests: u64,
    pub app_usd: Option<f64>,
    #[serde(skip)]
    session_ids: HashSet<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileBreakdown {
    pub key: String,
    pub kind: String,
    pub provider: Option<String>,
    pub profile_id: Option<String>,
    pub label: String,
    pub org_id: Option<String>,
    pub tokens: Tokens,
    pub requests: u64,
    pub sessions: usize,
    pub estimated_usd: Option<f64>,
    pub has_unpriced: bool,
    #[serde(skip)]
    session_ids: HashSet<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub collected_at: String,
    pub start_date: String,
    pub today: String,
    pub rows: Vec<Row>,
    pub profiles: Vec<ProfileBreakdown>,
    pub files_scanned: usize,
    pub warnings: Vec<String>,
    pub claude_found: bool,
    pub codex_found: bool,
    pub pricing_date: String,
    pub insights: Value,
}
#[derive(Clone)]
enum Bucket {
    Profile {
        provider: String,
        id: String,
        label: String,
        org_id: Option<String>,
    },
    LegacyApp,
    Terminal,
}
struct Event {
    date: String,
    model: String,
    provider: String,
    session: String,
    tokens: Tokens,
    long_context: bool,
    from_app: bool,
    bucket: Bucket,
}
fn num(v: &Value, key: &str) -> u64 {
    v[key].as_u64().unwrap_or(0)
}
fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}
fn date(timestamp: &str) -> Option<String> {
    DateTime::parse_from_rfc3339(timestamp).ok().map(|d| {
        d.with_timezone(&FixedOffset::east_opt(9 * 3600).unwrap())
            .format("%Y-%m-%d")
            .to_string()
    })
}
fn paths(root: &Path, since: std::time::SystemTime) -> Vec<PathBuf> {
    WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file() && e.path().extension().is_some_and(|x| x == "jsonl"))
        .filter(|e| {
            e.metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .is_some_and(|t| t >= since)
        })
        .map(|e| e.into_path())
        .collect()
}
fn claude_tokens(u: &Value) -> Tokens {
    let hour = num(&u["cache_creation"], "ephemeral_1h_input_tokens");
    Tokens {
        input: num(u, "input_tokens"),
        output: num(u, "output_tokens"),
        cache_read: num(u, "cache_read_input_tokens"),
        cache_write: num(u, "cache_creation_input_tokens").saturating_sub(hour),
        cache_write_hour: hour,
    }
}
fn codex_delta(current: &Value, previous: &Value) -> Tokens {
    let diff = |key| num(current, key).saturating_sub(num(previous, key));
    let cached = diff("cached_input_tokens");
    let write = diff("cache_write_input_tokens");
    Tokens {
        input: diff("input_tokens").saturating_sub(cached + write),
        cache_read: cached,
        cache_write: write,
        cache_write_hour: 0,
        output: diff("output_tokens"),
    }
}
fn price(model: &str, t: &Tokens, long_context: bool) -> Option<f64> {
    super::pricing::calculate(model, t, long_context)
}

fn add_estimate(sum: &mut Option<f64>, has_unpriced: &mut bool, estimate: Option<f64>) {
    match estimate {
        Some(cost) => *sum.get_or_insert(0.) += cost,
        None => *has_unpriced = true,
    }
}

#[tauri::command(async)]
pub fn get_usage(root: tauri::State<crate::profile::ProfileRoot>) -> Result<Report, String> {
    let home = if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        root.0.join("runner-home")
    } else {
        PathBuf::from(std::env::var_os("HOME").ok_or("홈 폴더를 찾을 수 없습니다.")?)
    };
    report(&root.0, &home)
}
pub fn report(root: &Path, home: &Path) -> Result<Report, String> {
    let mut db = super::open(root)?;
    let now = Utc::now().with_timezone(&FixedOffset::east_opt(9 * 3600).unwrap());
    let since = (now - Duration::days(6))
        .date_naive()
        .and_time(chrono::NaiveTime::MIN)
        .and_local_timezone(*now.offset())
        .single()
        .ok_or("Invalid usage window")?;
    super::logs::scan_profiles(&mut db, root, now.timestamp())?;
    super::logs::scan(&mut db, home, now.timestamp())?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(super::err)?;
    super::backfill_null_usd(&tx)?;
    tx.commit().map_err(super::err)?;
    let insights =
        super::insights::analyze(&db, since.timestamp(), now.timestamp(), &Default::default())?;
    let mut stmt = db
        .prepare("SELECT DISTINCT session FROM usage_events WHERE source='app'")
        .map_err(super::err)?;
    let sessions = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(super::err)?
        .collect::<rusqlite::Result<HashSet<_>>>()
        .map_err(super::err)?;
    let profiles = crate::onboarding::profiles::list_profiles(root)?;
    collect_for(home, &sessions, &profiles, now, insights)
}
struct ScanParams<'a> {
    since: std::time::SystemTime,
    start: &'a str,
    today: &'a str,
    files: usize,
    failed_files: usize,
    skipped_lines: usize,
    events: BTreeMap<String, Event>,
    seen_codex: HashSet<String>,
}
fn scan_claude_dir(
    root: &Path,
    bucket_for: &dyn Fn(&str) -> (Bucket, bool),
    key_prefix: &str,
    scan: &mut ScanParams<'_>,
) {
    for path in paths(root, scan.since) {
        let Ok(file) = File::open(&path) else {
            scan.failed_files += 1;
            continue;
        };
        scan.files += 1;
        for line in BufReader::new(file).lines() {
            let Ok(line) = line else {
                scan.skipped_lines += 1;
                continue;
            };
            if !line.contains("\"usage\"")
                || (!line.contains("\"type\":\"assistant\"")
                    && !line.contains("\"type\": \"assistant\""))
            {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                scan.skipped_lines += 1;
                continue;
            };
            if text(&v, "type") != "assistant" {
                continue;
            }
            let message = &v["message"];
            let model = text(message, "model");
            if model.is_empty() || model == "<synthetic>" {
                continue;
            }
            let Some(day) = date(text(&v, "timestamp")) else {
                continue;
            };
            if day.as_str() < scan.start || day.as_str() > scan.today {
                continue;
            }
            let tokens = claude_tokens(&message["usage"]);
            if tokens.total() == 0 {
                continue;
            }
            let id = text(message, "id");
            if id.is_empty() {
                scan.skipped_lines += 1;
                continue;
            }
            let session = text(&v, "sessionId").to_string();
            let (bucket, from_app) = bucket_for(&session);
            let key = format!("{key_prefix}claude:{}:{}", text(&v, "requestId"), id);
            scan.events
                .entry(key)
                .and_modify(|e| e.tokens.merge_max(&tokens))
                .or_insert(Event {
                    date: day,
                    model: model.into(),
                    provider: "claude".into(),
                    session,
                    tokens,
                    long_context: false,
                    from_app,
                    bucket,
                });
        }
    }
}
fn scan_codex_dir(
    root: &Path,
    bucket_for: &dyn Fn(&str) -> (Bucket, bool),
    key_prefix: &str,
    scan: &mut ScanParams<'_>,
) {
    for path in paths(root, scan.since) {
        let Ok(file) = File::open(&path) else {
            scan.failed_files += 1;
            continue;
        };
        scan.files += 1;
        let mut model = String::from("unknown");
        let mut session = path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        let mut previous = Value::Null;
        for (index, line) in BufReader::new(file).lines().enumerate() {
            let Ok(line) = line else {
                scan.skipped_lines += 1;
                continue;
            };
            if !line.contains("\"token_count\"")
                && !line.contains("\"session_meta\"")
                && !line.contains("\"turn_context\"")
            {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                scan.skipped_lines += 1;
                continue;
            };
            let p = &v["payload"];
            match text(&v, "type") {
                "session_meta" => {
                    if !text(p, "id").is_empty() {
                        session = text(p, "id").into();
                    }
                }
                "turn_context" => {
                    if !text(p, "model").is_empty() {
                        model = text(p, "model").into();
                    }
                }
                "event_msg" if text(p, "type") == "token_count" => {
                    let current = &p["info"]["total_token_usage"];
                    if current.is_null() {
                        continue;
                    }
                    let tokens = codex_delta(current, &previous);
                    previous = current.clone();
                    if tokens.total() == 0 {
                        continue;
                    }
                    let Some(day) = date(text(&v, "timestamp")) else {
                        continue;
                    };
                    if day.as_str() < scan.start || day.as_str() > scan.today {
                        continue;
                    }
                    let fingerprint = format!(
                        "{}:{}:{}:{}",
                        session,
                        num(current, "input_tokens"),
                        num(current, "output_tokens"),
                        num(current, "cached_input_tokens")
                    );
                    if !scan.seen_codex.insert(fingerprint) {
                        continue;
                    }
                    let long_context = super::pricing::is_long_context(
                        &model,
                        num(&p["info"]["last_token_usage"], "input_tokens"),
                    );
                    let (bucket, from_app) = bucket_for(&session);
                    scan.events.insert(
                        format!("{key_prefix}codex:{session}:{index}"),
                        Event {
                            date: day,
                            model: model.clone(),
                            provider: "codex".into(),
                            session: session.clone(),
                            tokens,
                            long_context,
                            from_app,
                            bucket,
                        },
                    );
                }
                _ => {}
            }
        }
    }
}
fn collect_for(
    home: &Path,
    app_sessions: &HashSet<String>,
    runner_profiles: &[crate::onboarding::profiles::RunnerProfile],
    now: DateTime<FixedOffset>,
    insights: Value,
) -> Result<Report, String> {
    let claude_root = home.join(".claude/projects");
    let codex_root = home.join(".codex/sessions");
    let today = now.format("%Y-%m-%d").to_string();
    let start = (now - Duration::days(6)).format("%Y-%m-%d").to_string();
    let mut scan = ScanParams {
        since: std::time::SystemTime::now() - std::time::Duration::from_secs(8 * 86400),
        start: &start,
        today: &today,
        files: 0,
        failed_files: 0,
        skipped_lines: 0,
        events: BTreeMap::new(),
        seen_codex: HashSet::new(),
    };

    let mut claude_found = claude_root.exists();
    let mut codex_found = codex_root.exists();

    for profile in runner_profiles {
        let dirs = profile.runner.adapter().profile_session_logs();
        if dirs.is_empty() {
            continue;
        }
        let bucket = Bucket::Profile {
            provider: profile.runner.name().to_owned(),
            id: profile.id.clone(),
            label: profile.label.clone(),
            org_id: profile.org_id.clone(),
        };
        let prefix = format!("profile:{}:", profile.id);
        for (idx, rel) in dirs.iter().enumerate() {
            let dir = profile.dir.join(rel);
            if !dir.exists() {
                continue;
            }
            match profile.runner {
                crate::onboarding::RunnerId::Claude => {
                    if idx == 0 {
                        claude_found = true;
                    }
                    scan_claude_dir(&dir, &|_| (bucket.clone(), true), &prefix, &mut scan);
                }
                crate::onboarding::RunnerId::Codex => {
                    if idx == 0 {
                        codex_found = true;
                    }
                    scan_codex_dir(&dir, &|_| (bucket.clone(), true), &prefix, &mut scan);
                }
                crate::onboarding::RunnerId::Gemini => {}
            }
        }
    }

    let home_bucket = |session: &str| {
        if app_sessions.contains(session) {
            (Bucket::LegacyApp, true)
        } else {
            (Bucket::Terminal, false)
        }
    };
    scan_claude_dir(&claude_root, &home_bucket, "", &mut scan);
    for root in [&codex_root, &home.join(".codex/archived_sessions")] {
        scan_codex_dir(root, &home_bucket, "", &mut scan);
    }

    let files_scanned = scan.files;
    let failed_files = scan.failed_files;
    let skipped_lines = scan.skipped_lines;
    let events = scan.events;

    let mut rows: BTreeMap<(String, String, String), Row> = BTreeMap::new();
    let mut breakdowns: BTreeMap<String, ProfileBreakdown> = BTreeMap::new();
    for e in events.into_values() {
        let estimate = price(&e.model, &e.tokens, e.long_context);
        let row = rows
            .entry((e.date.clone(), e.provider.clone(), e.model.clone()))
            .or_insert(Row {
                date: e.date,
                provider: e.provider,
                model: e.model,
                tokens: Tokens::default(),
                requests: 0,
                sessions: 0,
                estimated_usd: None,
                has_unpriced: false,
                app_tokens: Tokens::default(),
                app_requests: 0,
                app_usd: None,
                session_ids: HashSet::new(),
            });
        if e.from_app {
            row.app_tokens.add(&e.tokens);
            row.app_requests += 1;
            if let Some(cost) = estimate {
                *row.app_usd.get_or_insert(0.) += cost;
            }
        }
        row.tokens.add(&e.tokens);
        row.requests += 1;
        row.session_ids.insert(e.session.clone());
        row.sessions = row.session_ids.len();
        add_estimate(&mut row.estimated_usd, &mut row.has_unpriced, estimate);

        let (bkey, kind, bprovider, pid, label, org_id) = match e.bucket {
            Bucket::Profile {
                provider,
                id,
                label,
                org_id,
            } => (
                format!("profile:{id}"),
                "profile".to_owned(),
                Some(provider),
                Some(id),
                label,
                org_id,
            ),
            Bucket::LegacyApp => (
                "legacy".to_owned(),
                "legacy".to_owned(),
                None,
                None,
                "티투이 앱 기록".to_owned(),
                None,
            ),
            Bucket::Terminal => (
                "terminal".to_owned(),
                "terminal".to_owned(),
                None,
                None,
                "터미널 직접 사용".to_owned(),
                None,
            ),
        };
        let entry = breakdowns.entry(bkey.clone()).or_insert(ProfileBreakdown {
            key: bkey,
            kind,
            provider: bprovider,
            profile_id: pid,
            label,
            org_id,
            tokens: Tokens::default(),
            requests: 0,
            sessions: 0,
            estimated_usd: None,
            has_unpriced: false,
            session_ids: HashSet::new(),
        });
        entry.tokens.add(&e.tokens);
        entry.requests += 1;
        entry.session_ids.insert(e.session);
        entry.sessions = entry.session_ids.len();
        add_estimate(&mut entry.estimated_usd, &mut entry.has_unpriced, estimate);
    }

    let mut profiles_list: Vec<ProfileBreakdown> = breakdowns.into_values().collect();
    profiles_list.sort_by(|a, b| {
        let rank = |k: &str| match k {
            "profile" => 0u8,
            "legacy" => 1,
            _ => 2,
        };
        rank(&a.kind)
            .cmp(&rank(&b.kind))
            .then_with(|| b.tokens.total().cmp(&a.tokens.total()))
            .then_with(|| a.key.cmp(&b.key))
    });

    let mut warnings = Vec::new();
    if failed_files > 0 {
        warnings.push(format!("{failed_files}개 로그를 읽지 못했습니다."));
    }
    if skipped_lines > 0 {
        warnings.push(format!(
            "기록 중이거나 형식이 다른 {skipped_lines}개 항목은 제외했습니다."
        ));
    }
    Ok(Report {
        collected_at: now.to_rfc3339(),
        start_date: start,
        today,
        rows: rows.into_values().collect(),
        profiles: profiles_list,
        files_scanned,
        warnings,
        claude_found,
        codex_found,
        pricing_date: super::pricing::checked_date().into(),
        insights,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn codex_excludes_cached_input_and_reasoning_double_count() {
        let a = json!({"input_tokens":1000,"cached_input_tokens":800,"output_tokens":100});
        let b = json!({"input_tokens":1500,"cached_input_tokens":1200,"output_tokens":150,"reasoning_output_tokens":30});
        assert_eq!(
            codex_delta(&b, &a),
            Tokens {
                input: 100,
                cache_read: 400,
                output: 50,
                ..Default::default()
            }
        );
        assert_eq!(codex_delta(&b, &b).total(), 0);
    }
    #[test]
    fn claude_separates_cache_durations() {
        let t = claude_tokens(
            &json!({"input_tokens":100,"output_tokens":20,"cache_read_input_tokens":300,"cache_creation_input_tokens":1000,"cache_creation":{"ephemeral_1h_input_tokens":600,"ephemeral_5m_input_tokens":400}}),
        );
        assert_eq!(t.cache_write, 400);
        assert_eq!(t.cache_write_hour, 600);
        assert_eq!(t.total(), 1420);
    }
    #[test]
    fn duplicate_claude_messages_update_instead_of_add() {
        let mut t = Tokens {
            input: 10,
            output: 2,
            ..Default::default()
        };
        t.merge_max(&Tokens {
            input: 10,
            output: 7,
            ..Default::default()
        });
        assert_eq!(t.input, 10);
        assert_eq!(t.output, 7);
    }
    #[test]
    fn unknown_price_is_missing_not_zero() {
        assert!(price("new-model", &Tokens::default(), false).is_none());
    }
    #[test]
    fn pricing_and_korean_midnight_are_correct() {
        let t = Tokens {
            input: 1_000_000,
            cache_read: 1_000_000,
            output: 1_000_000,
            ..Default::default()
        };
        assert_eq!(price("gpt-6-astra", &t, false), Some(97.));
        assert_eq!(price("gpt-6-astra", &t, true), Some(97.));
        assert_eq!(date("2026-10-26T15:01:00Z"), Some("2026-10-27".into()));
    }

    #[test]
    fn recorded_and_rendered_prices_match_across_models_and_thresholds() {
        for (model, [input, cache_read, cache_write, cache_write_hour, output], expected) in [
            (
                "claude-fable-5-2",
                [1000, 1000, 1000, 1000, 1000],
                Some(0.0742),
            ),
            ("claude-haiku-5-5", [99997, 1, 1, 1, 1], Some(0.010000535)),
            ("claude-haiku-5-5", [99998, 1, 1, 1, 1], Some(0.050003175)),
            ("claude-sonnet-5", [0, 1000, 0, 0, 0], Some(0.0002)),
            ("claude-sonnet-5-5", [0, 1000, 0, 0, 0], Some(0.0001)),
            ("gpt-6-astra", [271999, 0, 0, 0, 1], Some(2.72004)),
            ("gpt-6-astra", [271997, 1, 1, 1, 1], Some(5.440092)),
            ("gpt-6-astra", [272001, 0, 0, 0, 1], Some(5.440095)),
            (
                "gpt-6.3-astra",
                [1000, 1000, 1000, 1000, 1000],
                Some(0.0784),
            ),
            ("gpt-6-sol", [1000, 1000, 1000, 1000, 1000], Some(0.0197)),
            ("gpt-6-luna", [1000, 1000, 1000, 1000, 1000], Some(0.000985)),
            ("gpt-5.4", [272000, 0, 0, 0, 0], Some(0.68)),
            ("gpt-5.4", [272000, 1, 0, 0, 0], None),
            ("gpt-5.4", [1, 0, 1, 0, 0], None),
            ("gpt-5.4", [1, 0, 0, 1, 0], None),
            ("unlisted", [100, 0, 0, 0, 0], None),
        ] {
            let recorded = super::super::Tokens {
                input,
                cached: cache_read,
                write: cache_write,
                write_long: cache_write_hour,
                long_context: false,
                output,
            }
            .price(model);
            let rendered = price(
                model,
                &Tokens {
                    input,
                    cache_read,
                    cache_write,
                    cache_write_hour,
                    output,
                },
                false,
            );
            assert_eq!(recorded, rendered, "{model}");
            match expected {
                Some(usd) => assert!(
                    (recorded.unwrap() - usd).abs() < 1e-12,
                    "{model} {recorded:?}"
                ),
                None => assert_eq!(recorded, None, "{model}"),
            }
        }
        assert_eq!(
            price(
                "gpt-6-sol",
                &Tokens {
                    input: 1000,
                    output: 1000,
                    ..Default::default()
                },
                true
            ),
            Some(0.019)
        );
    }
}
