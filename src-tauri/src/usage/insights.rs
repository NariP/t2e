use super::{err, Result};
use crate::language::Language;
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub struct Config {
    pub top_n: usize,
    pub include_direct: bool,
    pub cache_threshold: f64,
    pub min_turns: u64,
    pub burst_write_tokens: u64,
    pub turn1_threshold: u64,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            top_n: 10,
            include_direct: true,
            cache_threshold: 0.65,
            min_turns: 3,
            burst_write_tokens: 1000,
            turn1_threshold: 40_000,
        }
    }
}

const QUERY: &str = "
    WITH samples AS (
        SELECT e.provider,e.session,d.turn,e.usd,d.input_tokens,d.output_tokens,
               d.cache_read_tokens,d.cache_write_tokens,
               dense_rank() OVER (PARTITION BY e.provider,e.session
                   ORDER BY d.from_log DESC, e.source='app' DESC) AS priority
        FROM usage_events e JOIN usage_details d ON d.event_id=e.id
        WHERE e.at BETWEEN ?1 AND ?2 AND (?3 OR e.source='app')
    ), observations AS (
        SELECT provider,session,turn,SUM(input_tokens) AS input,SUM(output_tokens) AS output,
               SUM(cache_read_tokens) AS reads,SUM(cache_write_tokens) AS writes,
               CASE WHEN COUNT(usd)=COUNT(*) THEN SUM(usd) END AS cost,
               0 AS compactions,0 AS retries,0 AS errors,0 AS corrections
        FROM samples WHERE priority=1 GROUP BY provider,session,turn
        UNION ALL
        SELECT provider,session,0,0,0,0,0,0.0,
               SUM(category='compaction'),SUM(category='retry'),
               SUM(category='error'),SUM(category='correction')
        FROM usage_signals WHERE at BETWEEN ?1 AND ?2 AND (?3 OR from_app) GROUP BY provider,session
    ), links AS (
        SELECT ts.runner,ts.remote,
               CASE WHEN s.kind='bot' THEN s.id ELSE bot.id END AS bot,
               CASE WHEN s.kind='project' THEN s.id END AS project
        FROM thread_sessions ts JOIN threads t ON t.id=ts.thread_id JOIN spaces s ON s.id=t.space_id
        LEFT JOIN tasks k ON k.child_thread_id=t.id LEFT JOIN threads parent ON parent.id=k.parent_thread_id
        LEFT JOIN spaces bot ON bot.id=parent.space_id AND bot.kind='bot'
        UNION ALL
        SELECT runner,remote_id,NULL,project_id AS project FROM external_logs
    ), owners AS (
        SELECT runner,remote,
               CASE WHEN COUNT(DISTINCT bot)=1 THEN MIN(bot) END AS bot,
               CASE WHEN COUNT(DISTINCT project)=1 THEN MIN(project) END AS project
        FROM links GROUP BY runner,remote
    )
    SELECT o.provider,o.session,o.turn,o.input,o.output,o.reads,o.writes,o.cost,
           o.compactions,o.retries,o.errors,o.corrections,owners.bot,owners.project FROM observations o
    LEFT JOIN owners ON owners.runner=o.provider AND owners.remote=o.session
    ORDER BY o.provider,o.session,o.turn";

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Metrics {
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
    turns: u64,
    compactions: u64,
    retries: u64,
    errors: u64,
    corrections: u64,
    estimated_usd: Option<f64>,
    #[serde(skip)]
    burst: bool,
}

fn ratio(part: u64, total: u64) -> Option<f64> {
    (total > 0).then(|| part as f64 / total as f64)
}

impl Metrics {
    fn footprint(&self) -> u64 {
        self.input_tokens
            .saturating_add(self.cache_read_tokens)
            .saturating_add(self.cache_write_tokens)
    }

    fn hit_rate(&self) -> Option<f64> {
        ratio(self.cache_read_tokens, self.footprint())
    }

    fn add(&mut self, other: &Self) {
        self.estimated_usd = match (self.turns, self.estimated_usd, other.estimated_usd) {
            (0, _, cost) => cost,
            (_, Some(sum), Some(cost)) => Some(sum + cost),
            _ => None,
        };
        self.input_tokens = self.input_tokens.saturating_add(other.input_tokens);
        self.output_tokens = self.output_tokens.saturating_add(other.output_tokens);
        self.cache_read_tokens = self
            .cache_read_tokens
            .saturating_add(other.cache_read_tokens);
        self.cache_write_tokens = self
            .cache_write_tokens
            .saturating_add(other.cache_write_tokens);
        self.turns += other.turns;
        self.compactions += other.compactions;
        self.retries += other.retries;
        self.errors += other.errors;
        self.corrections += other.corrections;
        self.burst |= other.burst;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recommendation {
    pub severity: &'static str,
    pub category: &'static str,
    pub target_id: String,
    pub message: &'static str,
}

#[derive(Default)]
struct Audit {
    total: Metrics,
    entities: BTreeMap<&'static str, BTreeMap<String, Metrics>>,
    cache_alerts: Vec<Value>,
    turn1_alerts: Vec<Value>,
    compaction_stats: Vec<Value>,
    recommendations: Vec<Recommendation>,
}

impl Audit {
    fn recommend(&mut self, target: &str, category: &'static str, message: &'static str) {
        self.recommendations.push(Recommendation {
            severity: "warning",
            category,
            target_id: target.to_owned(),
            message,
        });
    }

    fn diagnose(
        &mut self,
        entity: &str,
        target: &str,
        m: &Metrics,
        config: &Config,
        language: Language,
    ) {
        self.compaction_stats.push(json!({
            "entity":entity,"targetId":target,"turns":m.turns,
            "compactions":m.compactions,"perTurn":ratio(m.compactions,m.turns),
            "cacheHitRate":m.hit_rate(),"retries":m.retries,"errors":m.errors,"corrections":m.corrections
        }));
        let low = m.turns >= config.min_turns
            && m.hit_rate()
                .is_some_and(|rate| rate < config.cache_threshold);
        for (trigger, reason, message) in [
            (
                low,
                "lowHitRate",
                language.text(
                    "Keep repeated instructions at the start of the prompt and move what changes per request to the end.",
                    "반복하는 지침을 프롬프트 앞쪽에 고정하고 요청마다 바뀌는 내용을 뒤로 옮겨 보세요.",
                ),
            ),
            (
                m.burst,
                "writeBurst",
                language.text(
                    "The cache was rewritten several times in a row. Check dates, tool order and changing settings near the start.",
                    "연속으로 캐시를 다시 썼어요. 앞부분의 날짜, 도구 순서, 동적 설정을 확인하세요.",
                ),
            ),
        ] {
            if trigger {
                self.cache_alerts.push(json!({
                    "entity":entity,"targetId":target,"reason":reason,
                    "turns":m.turns,"cacheHitRate":m.hit_rate()
                }));
                self.recommend(target, reason, message);
            }
        }
        if entity == "sessionId" {
            if m.errors > 0 || m.retries > 0 {
                self.recommend(
                    target,
                    "reliability",
                    language.text(
                        "Check the input and tool permissions of the steps that hit errors and retries.",
                        "오류와 재시도가 발생한 단계의 입력과 도구 권한을 확인하세요.",
                    ),
                );
            }
            if m.corrections > 0 {
                self.recommend(
                    target,
                    "correction",
                    language.text(
                        "Add the conditions you kept correcting to the done criteria of the first request.",
                        "반복해서 수정한 조건을 첫 요청의 완료 기준에 추가하세요.",
                    ),
                );
            }
            if m.compactions > 1 {
                self.recommend(
                    target,
                    "compaction",
                    language.text(
                        "Summarize long tool output and carry only relevant material into the next turn.",
                        "긴 도구 출력을 요약하고 관련 자료만 다음 턴에 남겨 보세요.",
                    ),
                );
            }
        }
    }

    fn finish(mut self, start: i64, end: i64, config: &Config, language: Language) -> Value {
        let mut hotspots = json!({"runner":[],"sessionId":[],"projectId":[],"botId":[]});
        for (entity, group) in std::mem::take(&mut self.entities) {
            let mut rows = Vec::new();
            let mut total = 0u64;
            for (id, m) in group {
                self.diagnose(entity, &id, &m, config, language);
                if m.turns > 0 {
                    total = total.saturating_add(m.footprint());
                    rows.push((id, m));
                }
            }
            rows.sort_by_key(|(_, m)| std::cmp::Reverse(m.footprint()));
            hotspots[entity] = Value::Array(
                rows.into_iter()
                    .take(config.top_n)
                    .map(|(id, m)| {
                        let mut row = json!(m);
                        row["targetId"] = json!(id);
                        row["totalInputTokens"] = json!(m.footprint());
                        row["cacheHitRate"] = json!(m.hit_rate());
                        row["sharePct"] = json!(100. * ratio(m.footprint(), total).unwrap_or(0.));
                        row
                    })
                    .collect(),
            );
        }
        json!({
            "windowStart":start,"windowEnd":end,"hotspots":hotspots,
            "cacheHitRate":self.total.hit_rate(),"cacheAlerts":self.cache_alerts,
            "turn1Alerts":self.turn1_alerts,"compactionStats":self.compaction_stats,
            "recommendations":self.recommendations
        })
    }
}

pub fn analyze(
    db: &Connection,
    window_start: i64,
    window_end: i64,
    config: &Config,
) -> Result<Value> {
    if window_start > window_end
        || !(0.0..=1.0).contains(&config.cache_threshold)
        || config.burst_write_tokens == 0
    {
        return Err("Invalid insights window or cache thresholds".into());
    }
    let mut query = db.prepare(QUERY).map_err(err)?;
    let mut rows = query
        .query(params![window_start, window_end, config.include_direct])
        .map_err(err)?;
    let language = Language::for_database(db);
    let mut audit = Audit::default();
    let mut previous_write: Option<(String, String, u64)> = None;
    while let Some(row) = rows.next().map_err(err)? {
        let runner: String = row.get("provider").map_err(err)?;
        let session: String = row.get("session").map_err(err)?;
        let bot: Option<String> = row.get("bot").map_err(err)?;
        let project: Option<String> = row.get("project").map_err(err)?;
        let count = |name: &str| u64::try_from(row.get::<_, i64>(name).map_err(err)?).map_err(err);
        let turn: u64 = count("turn")?;
        let writes: u64 = count("writes")?;
        let large_write = writes >= config.burst_write_tokens;
        let burst = large_write
            && previous_write
                .as_ref()
                .is_some_and(|(provider, sid, number)| {
                    provider == &runner && sid == &session && number + 1 == turn
                });
        previous_write = large_write.then(|| (runner.clone(), session.clone(), turn));
        let metrics = Metrics {
            input_tokens: count("input")?,
            output_tokens: count("output")?,
            cache_read_tokens: count("reads")?,
            cache_write_tokens: writes,
            estimated_usd: row.get("cost").map_err(err)?,
            turns: u64::from(turn > 0),
            compactions: count("compactions")?,
            retries: count("retries")?,
            errors: count("errors")?,
            corrections: count("corrections")?,
            burst,
        };
        if turn == 1 && metrics.footprint() > config.turn1_threshold {
            audit.turn1_alerts.push(json!({
                "runner":runner,"sessionId":session,"botId":bot,"projectId":project,
                "inputTokens":metrics.input_tokens,"totalInputTokens":metrics.footprint()
            }));
            audit.recommend(
                bot.as_deref().unwrap_or(&session),
                "turn1Bloat",
                language.text(
                    "Trim the shared instructions in the first turn and load project memory and tool descriptions only when needed.",
                    "첫 턴의 공통 지침을 줄이고 프로젝트 기억과 도구 설명은 필요할 때 불러오세요.",
                ),
            );
        }
        audit.total.add(&metrics);
        for (kind, id) in [
            ("runner", Some(runner)),
            ("sessionId", Some(session)),
            ("botId", bot),
            ("projectId", project),
        ] {
            if let Some(id) = id {
                audit
                    .entities
                    .entry(kind)
                    .or_default()
                    .entry(id)
                    .or_default()
                    .add(&metrics);
            }
        }
    }
    Ok(audit.finish(window_start, window_end, config, language))
}
