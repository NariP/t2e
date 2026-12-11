use chrono::{DateTime, Duration, FixedOffset, Utc};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::File,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};
use walkdir::WalkDir;

#[derive(Clone, Default, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tokens {
    pub input: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub cache_write_hour: u64,
    pub output: u64,
}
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
    pub app_tokens: Tokens,
    pub app_requests: u64,
    pub app_usd: Option<f64>,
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
    pub files_scanned: usize,
    pub warnings: Vec<String>,
    pub claude_found: bool,
    pub codex_found: bool,
    pub pricing_date: String,
}
struct Event {
    date: String,
    model: String,
    provider: String,
    session: String,
    tokens: Tokens,
    long_context: bool,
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
    let (i, o, r, w, h) = match model {
        "gpt-6-astra" => (10., 50., 1., 12.5, 12.5),
        "claude-opus-5-5" => (4., 20., 0.2, 5., 8.),
        "claude-fable-5-1" | "claude-mythos-5-1" => (10., 50., 0.25, 12.5, 20.),
        "claude-sonnet-5-5" => (2., 10., 0.1, 2.5, 4.),
        "claude-opus-5" | "claude-opus-4-8" | "claude-opus-4-7" | "claude-opus-4-6"
        | "claude-opus-4-5" => (5., 25., 0.5, 6.25, 10.),
        "claude-sonnet-4-6" | "claude-sonnet-4-5" => (3., 15., 0.3, 3.75, 6.),
        "claude-haiku-4-5" | "claude-haiku-4-5-20251001" => (1., 5., 0.1, 1.25, 2.),
        _ => return None,
    };
    let (input_factor, output_factor) = if model == "gpt-6-astra" && long_context {
        (2., 1.5)
    } else {
        (1., 1.)
    };
    Some(
        ((t.input as f64 * i
            + t.cache_read as f64 * r
            + t.cache_write as f64 * w
            + t.cache_write_hour as f64 * h)
            * input_factor
            + t.output as f64 * o * output_factor)
            / 1_000_000.,
    )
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
    let db = super::open(root)?;
    let mut stmt = db
        .prepare("SELECT DISTINCT session FROM usage_events WHERE source='app'")
        .map_err(super::err)?;
    let sessions = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(super::err)?
        .collect::<rusqlite::Result<HashSet<_>>>()
        .map_err(super::err)?;
    collect_for(home, &sessions)
}
fn collect_for(home: &Path, app_sessions: &HashSet<String>) -> Result<Report, String> {
    let claude_root = home.join(".claude/projects");
    let codex_root = home.join(".codex/sessions");
    let now = Utc::now().with_timezone(&FixedOffset::east_opt(9 * 3600).unwrap());
    let today = now.format("%Y-%m-%d").to_string();
    let start = (now - Duration::days(6)).format("%Y-%m-%d").to_string();
    let since = std::time::SystemTime::now() - std::time::Duration::from_secs(8 * 86400);
    let mut events: HashMap<String, Event> = HashMap::new();
    let mut files = 0;
    let mut failed_files = 0;
    let mut skipped_lines = 0;
    for path in paths(&claude_root, since) {
        let Ok(file) = File::open(&path) else {
            failed_files += 1;
            continue;
        };
        files += 1;
        for line in BufReader::new(file).lines() {
            let Ok(line) = line else {
                skipped_lines += 1;
                continue;
            };
            if !line.contains("\"usage\"")
                || (!line.contains("\"type\":\"assistant\"")
                    && !line.contains("\"type\": \"assistant\""))
            {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                skipped_lines += 1;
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
            if day < start || day > today {
                continue;
            }
            let tokens = claude_tokens(&message["usage"]);
            if tokens.total() == 0 {
                continue;
            }
            let id = text(message, "id");
            if id.is_empty() {
                skipped_lines += 1;
                continue;
            }
            let key = format!("claude:{}:{}", text(&v, "requestId"), id);
            let session = text(&v, "sessionId").to_string();
            events
                .entry(key)
                .and_modify(|e| e.tokens.merge_max(&tokens))
                .or_insert(Event {
                    date: day,
                    model: model.into(),
                    provider: "claude".into(),
                    session,
                    tokens,
                    long_context: false,
                });
        }
    }
    let mut seen_codex = HashSet::new();
    for root in [&codex_root, &home.join(".codex/archived_sessions")] {
        for path in paths(root, since) {
            let Ok(file) = File::open(&path) else {
                failed_files += 1;
                continue;
            };
            files += 1;
            let mut model = String::from("unknown");
            let mut session = path
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            let mut previous = Value::Null;
            for (index, line) in BufReader::new(file).lines().enumerate() {
                let Ok(line) = line else {
                    skipped_lines += 1;
                    continue;
                };
                if !line.contains("\"token_count\"")
                    && !line.contains("\"session_meta\"")
                    && !line.contains("\"turn_context\"")
                {
                    continue;
                }
                let Ok(v) = serde_json::from_str::<Value>(&line) else {
                    skipped_lines += 1;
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
                        if day < start || day > today {
                            continue;
                        }
                        let fingerprint = format!(
                            "{}:{}:{}:{}",
                            session,
                            num(current, "input_tokens"),
                            num(current, "output_tokens"),
                            num(current, "cached_input_tokens")
                        );
                        if !seen_codex.insert(fingerprint) {
                            continue;
                        }
                        let long_context =
                            num(&p["info"]["last_token_usage"], "input_tokens") > 272_000;
                        events.insert(
                            format!("codex:{session}:{index}"),
                            Event {
                                date: day,
                                model: model.clone(),
                                provider: "codex".into(),
                                session: session.clone(),
                                tokens,
                                long_context,
                            },
                        );
                    }
                    _ => {}
                }
            }
        }
    }
    let mut rows: BTreeMap<(String, String, String), Row> = BTreeMap::new();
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
                estimated_usd: estimate.map(|_| 0.),
                app_tokens: Tokens::default(),
                app_requests: 0,
                app_usd: estimate.map(|_| 0.),
                session_ids: HashSet::new(),
            });
        if app_sessions.contains(&e.session) {
            row.app_tokens.add(&e.tokens);
            row.app_requests += 1;
            if let (Some(sum), Some(cost)) = (&mut row.app_usd, estimate) {
                *sum += cost;
            }
        }
        row.tokens.add(&e.tokens);
        row.requests += 1;
        row.session_ids.insert(e.session);
        row.sessions = row.session_ids.len();
        if let (Some(sum), Some(cost)) = (&mut row.estimated_usd, estimate) {
            *sum += cost;
        }
    }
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
        files_scanned: files,
        warnings,
        claude_found: claude_root.exists(),
        codex_found: codex_root.exists(),
        pricing_date: "2026-10-27".into(),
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
        assert_eq!(price("gpt-6-astra", &t, false), Some(61.));
        assert_eq!(price("gpt-6-astra", &t, true), Some(97.));
        assert_eq!(date("2026-10-26T15:01:00Z"), Some("2026-10-27".into()));
    }
}
