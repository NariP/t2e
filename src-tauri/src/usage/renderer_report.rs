use super::pricing::TokenBreakdown as Tokens;
pub use crate::language::Language;
use chrono::{DateTime, Days};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
};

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
    recorded: Option<f64>,
    long_context: bool,
    from_app: bool,
    bucket: Bucket,
}
fn day_in<Z: chrono::TimeZone>(timestamp: i64, zone: &Z) -> Option<String> {
    let at = DateTime::from_timestamp(timestamp, 0)?.with_timezone(zone);
    Some(at.date_naive().to_string())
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
        PathBuf::from(std::env::var_os("HOME").ok_or_else(|| {
            Language::read(&root.0).text(
                "The home folder can't be found.",
                "홈 폴더를 찾을 수 없습니다.",
            )
        })?)
    };
    report(&root.0, &home)
}
pub fn report(root: &Path, home: &Path) -> Result<Report, String> {
    report_at(root, home, chrono::Utc::now())
}
pub(super) fn report_at(
    root: &Path,
    home: &Path,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<Report, String> {
    let mut db = super::open(root)?;
    let language = Language::read(root);
    let zone = crate::clock::user_zone(root);
    let now = now.with_timezone(&zone);
    let first_day = now
        .date_naive()
        .checked_sub_days(Days::new(6))
        .ok_or("Invalid usage day")?;
    let since = crate::clock::stamp(first_day, chrono::NaiveTime::MIN, zone)?;
    let app = super::logs::scan_profiles(&mut db, root, now.timestamp())?;
    let direct = super::logs::scan(&mut db, home, now.timestamp())?;
    super::backfill_null_usd(&mut db)?;
    let insights = super::insights::analyze(&db, since, now.timestamp(), &Default::default())?;
    let mut stmt = db
        .prepare("SELECT DISTINCT session FROM usage_events WHERE source='app'")
        .map_err(super::err)?;
    let sessions = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(super::err)?
        .collect::<rusqlite::Result<HashSet<_>>>()
        .map_err(super::err)?;
    let profiles = crate::onboarding::profiles::list_profiles(root)?;
    let files_scanned = app.checked + direct.checked;
    let skipped_lines = app.skipped + direct.skipped;
    let today = now.format("%Y-%m-%d").to_string();
    let start = first_day.to_string();
    let mut claude_found = home.join(".claude/projects").exists();
    let mut codex_found = home.join(".codex/sessions").exists();
    let mut buckets = BTreeMap::new();
    for profile in &profiles {
        let dirs = profile.runner.adapter().profile_session_logs();
        if dirs.iter().any(|rel| profile.dir.join(rel).exists()) {
            match profile.runner {
                crate::onboarding::RunnerId::Claude => claude_found = true,
                crate::onboarding::RunnerId::Codex => codex_found = true,
                crate::onboarding::RunnerId::Gemini => {}
            }
        }
        buckets.insert(
            profile.id.clone(),
            Bucket::Profile {
                provider: profile.runner.name().to_owned(),
                id: profile.id.clone(),
                label: profile.label.clone(),
                org_id: profile.org_id.clone(),
            },
        );
    }
    let mut stmt = db
        .prepare(
            "SELECT e.provider,e.source,e.event,e.session,e.model,e.at,
        d.input_tokens,d.output_tokens,d.cache_read_tokens,d.cache_write_tokens,
        m.profile,coalesce(m.hour,0),coalesce(m.long_context,0),CASE WHEN m.event_id IS NULL THEN e.usd END
        FROM usage_events e JOIN usage_details d ON d.event_id=e.id
        LEFT JOIN usage_log_meta m ON m.event_id=e.id
        WHERE (d.from_log=1 OR m.event_id IS NOT NULL) AND e.at BETWEEN ? AND ? ORDER BY e.source,e.at",
        )
        .map_err(super::err)?;
    let mut logs = stmt.query([since, now.timestamp()]).map_err(super::err)?;
    let mut legacy = None;
    let mut events = BTreeMap::new();
    while let Some(row) = logs.next().map_err(super::err)? {
        let get = |i| row.get::<_, String>(i).map_err(super::err);
        let count = |i| {
            row.get::<_, i64>(i)
                .map(|n| n.max(0) as u64)
                .map_err(super::err)
        };
        let provider = get(0)?;
        let session = get(3)?;
        let profile = match row.get::<_, Option<String>>(10).map_err(super::err)? {
            Some(profile) => profile,
            None if get(1)? == "app" => {
                if legacy.is_none() {
                    let mut stmt = db
                        .prepare(
                            "SELECT t.key, min(json_extract(c.cursor,'$.profile_id'))
                    FROM usage_cursors c, json_each(c.cursor,'$.turns') t
                    WHERE json_valid(c.cursor) AND json_extract(c.cursor,'$.profile_id')<>''
                    GROUP BY t.key HAVING count(DISTINCT json_extract(c.cursor,'$.profile_id'))=1",
                        )
                        .map_err(super::err)?;
                    legacy = Some(
                        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                            .map_err(super::err)?
                            .collect::<rusqlite::Result<BTreeMap<String, String>>>()
                            .map_err(super::err)?,
                    );
                }
                legacy
                    .as_ref()
                    .and_then(|map| map.get(&session))
                    .cloned()
                    .unwrap_or_default()
            }
            None => String::new(),
        };
        let bucket = if !profile.is_empty() {
            let Some(bucket) = buckets.get(&profile) else {
                continue;
            };
            bucket.clone()
        } else if get(1)? == "app" || sessions.contains(&session) {
            Bucket::LegacyApp
        } else {
            Bucket::Terminal
        };
        let hour = count(11)?;
        let tokens = Tokens {
            input: count(6)?,
            output: count(7)?,
            cache_read: count(8)?,
            cache_write: count(9)?.saturating_sub(hour),
            cache_write_hour: hour,
        };
        let scope = if provider == "codex" {
            String::new()
        } else {
            profile
        };
        let key = (scope, provider.clone(), get(2)?);
        events
            .entry(key)
            .and_modify(|e: &mut Event| e.tokens.merge_max(&tokens))
            .or_insert(Event {
                provider,
                model: get(4)?,
                session,
                tokens,
                long_context: count(12)? != 0,
                recorded: row.get(13).map_err(super::err)?,
                date: day_in(row.get(5).map_err(super::err)?, &zone).ok_or("Invalid log date")?,
                from_app: !matches!(bucket, Bucket::Terminal),
                bucket,
            });
    }

    let mut rows: BTreeMap<(String, String, String), Row> = BTreeMap::new();
    let mut breakdowns: BTreeMap<String, ProfileBreakdown> = BTreeMap::new();
    for e in events.into_values() {
        let estimate = e
            .recorded
            .or_else(|| price(&e.model, &e.tokens, e.long_context));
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
                language
                    .text("T2E app records", "티투이 앱 기록")
                    .to_owned(),
                None,
            ),
            Bucket::Terminal => (
                "terminal".to_owned(),
                "terminal".to_owned(),
                None,
                None,
                language
                    .text("Terminal use outside T2E", "터미널 직접 사용")
                    .to_owned(),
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
    if skipped_lines > 0 {
        warnings.push(language.text(
            format!("Entries left out because they are still being written or in another format: {skipped_lines}."),
            format!("기록 중이거나 형식이 다른 {skipped_lines}개 항목은 제외했습니다."),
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
            super::super::Tokens::codex(&b, &a).breakdown(),
            Tokens {
                input: 100,
                cache_read: 400,
                output: 50,
                ..Default::default()
            }
        );
        assert_eq!(super::super::Tokens::codex(&b, &b).total(), 0);
    }
    #[test]
    fn claude_separates_cache_durations() {
        let t = super::super::Tokens::claude(
            &json!({"input_tokens":100,"output_tokens":20,"cache_read_input_tokens":300,"cache_creation_input_tokens":1000,"cache_creation":{"ephemeral_1h_input_tokens":600,"ephemeral_5m_input_tokens":400}}),
        ).breakdown();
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
    fn prices_are_correct_and_days_follow_the_given_time_zone() {
        let t = Tokens {
            input: 1_000_000,
            cache_read: 1_000_000,
            output: 1_000_000,
            ..Default::default()
        };
        assert_eq!(price("gpt-6-astra", &t, false), Some(97.));
        assert_eq!(price("gpt-6-astra", &t, true), Some(97.));
        let at = DateTime::parse_from_rfc3339("2026-10-26T15:01:00Z").unwrap();
        for (hours, day) in [(9, "2026-10-27"), (0, "2026-10-26"), (-8, "2026-10-26")] {
            let zone = chrono::FixedOffset::east_opt(hours * 3600).unwrap();
            assert_eq!(day_in(at.timestamp(), &zone).as_deref(), Some(day));
        }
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
