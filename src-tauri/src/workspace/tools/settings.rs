use super::{approval, error, Context, Result};
use crate::artifacts::manifest::{Content, SettingKind};
use crate::profile::ProfileRoot;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

const TIERS: [&str; 5] = ["lead", "design", "review", "build", "light"];
const EFFORTS: [&str; 9] = [
    "", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
];
const SCREEN: &str = "앱 화면에 바로 반영";
#[path = "settings_presets.rs"]
mod presets;

struct Item {
    key: String,
    label: String,
    choices: &'static str,
}
fn item(key: &str, label: &str, choices: &'static str) -> Item {
    Item {
        key: key.into(),
        label: label.into(),
        choices,
    }
}
struct AddonField {
    full_key: String,
    package_id: String,
    setting_key: String,
    label: String,
    kind: SettingKind,
    choices: Vec<String>,
    min: Option<i64>,
    max: Option<i64>,
    default: Value,
}

fn addon_choices(
    kind: &SettingKind,
    choices: &[String],
    min: Option<i64>,
    max: Option<i64>,
) -> String {
    match kind {
        SettingKind::Boolean => "on | off".into(),
        SettingKind::Enum => choices.join(" | "),
        SettingKind::Integer => match (min, max) {
            (Some(lo), Some(hi)) => format!("{lo}-{hi}"),
            (Some(lo), None) => format!("{lo} 이상"),
            (None, Some(hi)) => format!("{hi} 이하"),
            (None, None) => "정수".into(),
        },
        SettingKind::String => "텍스트".into(),
    }
}

fn installed_addon_fields(root: &std::path::Path) -> Result<Vec<AddonField>> {
    let listed = crate::artifacts::handle(root, json!({"op":"list","context":null}))?;
    let mut fields = Vec::new();
    let mut seen = BTreeSet::new();
    for item in listed.as_array().into_iter().flatten() {
        let Ok(manifest) = serde_json::from_value::<crate::artifacts::manifest::Manifest>(
            item["bundle"]["manifest"].clone(),
        ) else {
            continue;
        };
        let Content::Addon { settings, .. } = manifest.content else {
            continue;
        };
        let addon_name = manifest.name.trim().to_owned();
        let package_id = manifest.package_id;
        for spec in settings {
            let full_key = format!("addon.{package_id}.{}", spec.key);
            if !seen.insert(full_key.clone()) {
                continue;
            }
            fields.push(AddonField {
                full_key,
                package_id: package_id.clone(),
                setting_key: spec.key,
                label: format!("{addon_name} · {}", spec.label),
                kind: spec.kind,
                choices: spec.choices,
                min: spec.min,
                max: spec.max,
                default: spec.default,
            });
        }
    }
    Ok(fields)
}

fn catalog(
    pet: bool,
    orgs_doc: &Value,
    addon_fields: &[AddonField],
    hidden_orgs: &BTreeSet<String>,
    bots: &[(String, String)],
) -> Vec<Item> {
    let mut items = vec![
        item("ui.theme", "테마", "light | dark"),
        item("sidebar.collapsed", "사이드바 접기", "on | off"),
        item("bot.motion", "봇 움직임", "on | off"),
        item(
            "history.days",
            "실행 기록 보관 일수",
            "0-3650 (0 = 계속 보관)",
        ),
        item("review.first", "첫 리뷰 실행기", "claude | codex | gemini"),
        item(
            "review.second",
            "교차 리뷰 실행기",
            "claude | codex | gemini",
        ),
    ];
    for runner_id in crate::onboarding::RunnerId::ALL {
        let adapter = runner_id.adapter();
        let (id, name) = (adapter.name(), adapter.label());
        items.push(Item {
            key: format!("profile.{id}"),
            label: format!("{name} 활성 프로필"),
            choices: "프로필 ID 또는 별칭",
        });
        items.push(Item {
            key: format!("model.{id}"),
            label: format!("{name} 기본 모델"),
            choices: "모델 ID | default",
        });
        items.push(Item {
            key: format!("effort.{id}"),
            label: format!("{name} 기본 에포트"),
            choices: "default | none | minimal | low | medium | high | xhigh | max | ultra",
        });
    }
    for tier in TIERS {
        for runner_id in crate::onboarding::RunnerId::ALL {
            let adapter = runner_id.adapter();
            let (id, name) = (adapter.name(), adapter.label());
            items.push(Item {
                key: format!("tier.{tier}.{id}.model"),
                label: format!("{tier} 등급 {name} 모델"),
                choices: "모델 ID | default",
            });
            items.push(Item {
                key: format!("tier.{tier}.{id}.effort"),
                label: format!("{tier} 등급 {name} 에포트"),
                choices: "default | none | minimal | low | medium | high | xhigh | max | ultra",
            });
        }
    }
    items.push(item("tier-preset", "등급표 프리셋", presets::HOW));
    for (id, name) in bots {
        items.push(Item {
            key: format!("bot.{id}.tier-preset"),
            label: format!("{name} 봇 등급표 프리셋"),
            choices: "프리셋 이름 | default",
        });
    }
    items.extend([
        item("debug.stalls", "디버그 (막힘 측정)", "on | off"),
        item("privacy.enabled", "가리기", "on | off"),
        item(
            "privacy.organizations",
            "가릴 조직",
            "조직 ID 목록 (쉼표) | none",
        ),
        item("privacy.bots", "가릴 봇", "봇 ID 목록 (쉼표) | none"),
        item(
            "privacy.shared",
            "가린 봇이 다른 프로젝트에서 한 일도 가리기",
            "on | off",
        ),
        item("language", "언어", "en | ko"),
        item("remote.enabled", "원격 연결", "on | off"),
        item("remote.restore", "원격 연결 자동 시작", "on | off"),
        item("sleep.during-work", "작업 중 잠자기 방지", "on | off"),
        item("sleep.window", "잠자기 방지 시간", "HH:MM-HH:MM | off"),
        item("jobs.stall-minutes", "멈춤 경고 (분)", "1-1440"),
        item("tasks.stale-hours", "멈춘 맡긴 일 정리 (시간)", "1-168"),
        item(
            "learning.low-score",
            "대화 반응 낮음 기준 (고침으로 봄)",
            "0-99",
        ),
        item(
            "learning.high-score",
            "대화 반응 높음 기준 (통한 방법으로 봄)",
            "1-100",
        ),
        item(
            "runs.heavy-slots",
            "무거운 명령 동시 실행 수",
            "0-8 (0 = 끄기)",
        ),
        item(
            "runs.heavy-commands",
            "무거운 명령 규칙",
            "default | 프로그램 하위명령·옵션… ; …",
        ),
    ]);
    for org in orgs_doc["organizations"].as_array().into_iter().flatten() {
        let Some(id) = org["id"].as_str() else {
            continue;
        };
        if hidden_orgs.contains(id) {
            continue;
        }
        let name = org["name"].as_str().unwrap_or(id);
        items.push(Item {
            key: format!("org.{id}.name"),
            label: format!("조직 이름 ({name})"),
            choices: "텍스트 (1-120자)",
        });
        items.push(Item {
            key: format!("org.{id}.color"),
            label: format!("조직 색 ({name})"),
            choices: "#RRGGBB",
        });
    }
    for account in orgs_doc["accounts"].as_array().into_iter().flatten() {
        if account["archived"] == true {
            continue;
        }
        let Some(id) = account["id"].as_str() else {
            continue;
        };
        if !hidden_orgs.is_empty() {
            if let Some(scope) = account["scope"].as_array() {
                if !scope.is_empty()
                    && scope
                        .iter()
                        .all(|o| o.as_str().is_some_and(|s| hidden_orgs.contains(s)))
                {
                    continue;
                }
            }
        }
        let label = account["label"].as_str().unwrap_or(id);
        items.push(Item {
            key: format!("account.{id}.organizations"),
            label: format!("계정 사용 조직 ({label})"),
            choices: "조직 ID 목록 (쉼표) | all | none",
        });
    }
    if pet {
        items.push(item(
            "addon.pet.window",
            "데스크톱 펫 (바탕화면에서 보기)",
            "on | off",
        ));
    }
    for field in addon_fields {
        items.push(Item {
            key: field.full_key.clone(),
            label: field.label.clone(),
            choices: "",
        });
    }
    items
}
fn alias(key: &str) -> String {
    let key = key.trim();
    match key {
        "my-agent.theme" => "ui.theme".into(),
        "my-agent.sidebar-collapsed" => "sidebar.collapsed".into(),
        "t2e.review.first" => "review.first".into(),
        "t2e.review.second" => "review.second".into(),
        "t2e.run-records.days" => "history.days".into(),
        "t2e.bot-motion" => "bot.motion".into(),
        "t2e.debug" => "debug.stalls".into(),
        _ => {
            let keeps_case = ["org.", "account.", "addon.", "tier-preset."];
            if keeps_case.iter().any(|prefix| key.starts_with(prefix)) {
                key.into()
            } else {
                match key.strip_prefix("my-agent.") {
                    Some(rest) => rest.into(),
                    None => key.to_lowercase(),
                }
            }
        }
    }
}

fn defaults() -> Value {
    json!({
        "theme":"system","botMotion":true,"runHistoryDays":30,"firstReviewer":"claude","tiers":{},
        "sidebarCollapsed":false,"models":{"claude":"","codex":"","gemini":""},
        "efforts":{"claude":"","codex":"","gemini":""},"debug":false,
        "privacy":{"enabled":false,"organizations":[],"bots":[],"shared":true}
    })
}
fn merged(stored: Option<Value>) -> Result<Value> {
    let mut value = defaults();
    let Some(stored) = stored else {
        return Ok(value);
    };
    let Value::Object(fields) = stored else {
        return Err("Saved preferences are not readable.".into());
    };
    for (name, field) in fields {
        if name == "privacy" {
            if let Value::Object(privacy) = field {
                for (k, v) in privacy {
                    value["privacy"][k] = v;
                }
            }
        } else if matches!(name.as_str(), "models" | "efforts") {
            if let Value::Object(map) = field {
                for (k, v) in map {
                    value[&name][k] = v;
                }
            }
        } else {
            value[name] = field;
        }
    }
    Ok(value)
}
fn on(value: bool) -> String {
    if value { "on" } else { "off" }.into()
}
fn truth(raw: &str) -> Result<bool> {
    match raw.trim().to_lowercase().as_str() {
        "on" | "true" | "yes" | "켜기" | "켜" | "켬" | "켜짐" => Ok(true),
        "off" | "false" | "no" | "끄기" | "꺼" | "끔" | "꺼짐" => Ok(false),
        _ => Err("on 또는 off로 알려 주세요.".into()),
    }
}
fn default_text(value: &Value) -> String {
    match value.as_str().unwrap_or("") {
        "" => "default".into(),
        v => v.into(),
    }
}
fn list_text(value: &Value) -> String {
    let rows: Vec<&str> = value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    if rows.is_empty() {
        "none".into()
    } else {
        rows.join(", ")
    }
}
fn clock(minute: u16) -> String {
    format!("{:02}:{:02}", minute / 60, minute % 60)
}
fn parse_clock(raw: &str) -> Result<u16> {
    let (h, m) = raw
        .trim()
        .split_once(':')
        .ok_or("HH:MM-HH:MM 형식으로 알려 주세요.")?;
    let (h, m): (u16, u16) = (
        h.parse().map_err(|_| "시간을 확인해 주세요.")?,
        m.parse().map_err(|_| "분을 확인해 주세요.")?,
    );
    if h > 23 || m > 59 {
        return Err("시간을 확인해 주세요.".into());
    }
    Ok(h * 60 + m)
}

fn default_organizations() -> Value {
    json!({
        "organizations": [{"id": "personal", "name": "Personal", "color": "#487b69"}],
        "accounts": [],
        "defaults": [],
        "current": null
    })
}

fn load_organizations(profile: &ProfileRoot) -> Result<Value> {
    let mut doc = profile
        .read("organizations")
        .map_err(error)?
        .unwrap_or_else(default_organizations);
    if !doc.is_object() {
        return Err("Saved organizations directory is not readable.".into());
    }
    if !doc["organizations"].is_array() {
        doc["organizations"] = json!([{"id": "personal", "name": "Personal", "color": "#487b69"}]);
    }
    if !doc["accounts"].is_array() {
        doc["accounts"] = json!([]);
    }
    if !doc["defaults"].is_array() {
        doc["defaults"] = json!([]);
    }
    Ok(doc)
}

fn visible_bots(
    db: &rusqlite::Connection,
    hidden_orgs: &BTreeSet<String>,
) -> Result<Vec<(String, String)>> {
    let mut query = db
        .prepare("SELECT id,name,org FROM spaces WHERE kind='bot' AND connected=1 ORDER BY name,id")
        .map_err(error)?;
    let rows = query
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    Ok(rows
        .into_iter()
        .filter(|(_, _, org)| !hidden_orgs.contains(org))
        .map(|(id, name, _)| (id, name))
        .collect())
}

fn org_key(key: &str) -> Option<(&str, &str)> {
    let rest = key.strip_prefix("org.")?;
    let (id, field) = rest.rsplit_once('.')?;
    (!id.is_empty() && matches!(field, "name" | "color")).then_some((id, field))
}

fn account_key(key: &str) -> Option<&str> {
    let rest = key.strip_prefix("account.")?;
    let id = rest.strip_suffix(".organizations")?;
    (!id.is_empty()).then_some(id)
}

fn profile_key(key: &str) -> Option<crate::onboarding::RunnerId> {
    match key.strip_prefix("profile.")? {
        "claude" => Some(crate::onboarding::RunnerId::Claude),
        "codex" => Some(crate::onboarding::RunnerId::Codex),
        "gemini" => Some(crate::onboarding::RunnerId::Gemini),
        _ => None,
    }
}

struct Store<'a, F, G>
where
    F: Fn() -> bool,
    G: FnMut(&std::path::Path, bool) -> Result<()>,
{
    ctx: &'a Context<'a>,
    profile: ProfileRoot,
    preferences: Value,
    onboarding: Value,
    organizations: Value,
    addon_settings: Value,
    addon_fields: Vec<AddonField>,
    runner_profiles: Vec<crate::onboarding::profiles::RunnerProfile>,
    hidden_orgs: BTreeSet<String>,
    bots: Vec<(String, String)>,
    profile_selections: std::collections::BTreeMap<String, String>,
    pet: bool,
    sleep: (bool, Option<(u16, u16)>),
    remote: Option<bool>,
    remote_live: Option<bool>,
    remote_status: F,
    remote_set: G,
    stall: Option<i64>,
    dirty: BTreeSet<&'static str>,
}
impl<'a, F, G> Store<'a, F, G>
where
    F: Fn() -> bool,
    G: FnMut(&std::path::Path, bool) -> Result<()>,
{
    fn open(ctx: &'a Context<'a>, remote_status: F, remote_set: G) -> Result<Self> {
        let profile = ProfileRoot(ctx.root.to_path_buf());
        let preferences = merged(profile.read("preferences").map_err(error)?)?;
        let hidden_orgs: BTreeSet<String> = if preferences["privacy"]["enabled"] == true {
            preferences["privacy"]["organizations"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        } else {
            BTreeSet::new()
        };
        let onboarding = profile
            .read("onboarding")
            .map_err(error)?
            .unwrap_or(json!({}));
        let organizations = load_organizations(&profile)?;
        let addon_settings = profile
            .read("addon-settings")
            .map_err(error)?
            .unwrap_or_else(|| json!({}));
        let addon_fields = installed_addon_fields(ctx.root)?;
        let runner_profiles = crate::onboarding::profiles::list_profiles(ctx.root)?;
        let pet = profile
            .read("desktop-pet")
            .map_err(error)?
            .is_some_and(|v| v["enabled"] == true);
        let sleep = crate::storage::sleep_preference(ctx.root, None)?;
        Ok(Self {
            ctx,
            profile,
            preferences,
            onboarding,
            organizations,
            addon_settings,
            addon_fields,
            runner_profiles,
            bots: visible_bots(ctx.db, &hidden_orgs)?,
            hidden_orgs,
            profile_selections: Default::default(),
            pet,
            sleep,
            remote: None,
            remote_live: None,
            remote_status,
            remote_set,
            stall: None,
            dirty: Default::default(),
        })
    }
    fn remote_connected(&self) -> bool {
        self.remote_live.unwrap_or_else(|| (self.remote_status)())
    }
    fn get(&self, key: &str) -> Result<String> {
        if let Some(preset) = presets::parse(key) {
            return Ok(presets::get(&self.preferences, &preset, &self.bots));
        }
        if let Some((org_id, field)) = org_key(key) {
            let org = self.organizations["organizations"]
                .as_array()
                .and_then(|rows| rows.iter().find(|r| r["id"] == org_id))
                .ok_or_else(|| format!("Unknown setting: {key}"))?;
            return Ok(match field {
                "name" => org["name"].as_str().unwrap_or(org_id).to_owned(),
                _ => org["color"].as_str().unwrap_or("#487b69").to_owned(),
            });
        }
        if let Some(acc_id) = account_key(key) {
            let acc = self.organizations["accounts"]
                .as_array()
                .and_then(|rows| {
                    rows.iter()
                        .find(|r| r["id"] == acc_id && r["archived"] != true)
                })
                .ok_or_else(|| format!("Unknown setting: {key}"))?;
            return Ok(list_text(&acc["scope"]));
        }
        if let Some(runner_id) = profile_key(key) {
            if let Some(selected) = self.profile_selections.get(key) {
                return Ok(selected.clone());
            }
            let active = self
                .runner_profiles
                .iter()
                .find(|p| p.runner == runner_id && p.is_active)
                .map(|p| p.id.clone())
                .unwrap_or_default();
            return Ok(active);
        }
        if key != "addon.pet.window" {
            if let Some(field) = self.addon_fields.iter().find(|f| f.full_key == key) {
                let stored = &self.addon_settings[&field.package_id][&field.setting_key];
                let val = if stored.is_null() {
                    &field.default
                } else {
                    stored
                };
                return Ok(match field.kind {
                    SettingKind::Boolean => on(val.as_bool().unwrap_or(false)),
                    SettingKind::Integer => val
                        .as_i64()
                        .map_or_else(|| field.default.to_string(), |n| n.to_string()),
                    SettingKind::Enum | SettingKind::String => {
                        val.as_str().unwrap_or("").to_owned()
                    }
                });
            }
        }
        let p = &self.preferences;
        Ok(match key {
            "ui.theme" => if p["theme"] == "dark" {
                "dark"
            } else {
                "light"
            }
            .into(),
            "sidebar.collapsed" => on(p["sidebarCollapsed"] == true),
            "bot.motion" => on(p["botMotion"] != false),
            "history.days" => p["runHistoryDays"].to_string(),
            "review.first" => default_text(&p["firstReviewer"]),
            "review.second" => {
                let first = p["firstReviewer"].as_str().unwrap_or("claude");
                match p["secondReviewer"].as_str() {
                    Some(second @ ("claude" | "codex" | "gemini")) if second != first => second,
                    _ if first == "codex" => "claude",
                    _ => "codex",
                }
                .into()
            }
            "debug.stalls" => on(p["debug"] == true),
            "tasks.stale-hours" => crate::workspace::model::stale_tasks::hours(p).to_string(),
            "learning.low-score" => crate::today::feedback::Thresholds::from_preferences(p)
                .low
                .to_string(),
            "learning.high-score" => crate::today::feedback::Thresholds::from_preferences(p)
                .high
                .to_string(),
            "runs.heavy-slots" => crate::heavy_gate::Rules::with_preferences(p)
                .slots
                .to_string(),
            "runs.heavy-commands" => {
                crate::heavy_gate::rules_text(&crate::heavy_gate::Rules::with_preferences(p).rules)
            }
            "privacy.enabled" => on(p["privacy"]["enabled"] == true),
            "privacy.organizations" => list_text(&p["privacy"]["organizations"]),
            "privacy.bots" => list_text(&p["privacy"]["bots"]),
            "privacy.shared" => on(p["privacy"]["shared"] != false),
            "language" => match self.onboarding["language"].as_str() {
                Some("ko") => "ko".into(),
                _ => "en".into(),
            },
            "addon.pet.window" => on(self.pet),
            "remote.enabled" => on(self.remote_connected()),
            "remote.restore" => on(match self.remote {
                Some(value) => value,
                None => crate::remote::restore_on_launch_with(
                    self.ctx.db,
                    None,
                    self.remote_connected(),
                )?,
            }),
            "sleep.during-work" => on(self.sleep.0),
            "sleep.window" => match self.sleep.1 {
                Some((start, end)) => format!("{}-{}", clock(start), clock(end)),
                None => "off".into(),
            },
            "jobs.stall-minutes" => match self.stall {
                Some(minutes) => minutes,
                None => crate::jobs::stall_policy(self.ctx.db, None)?,
            }
            .to_string(),
            _ => {
                let parts: Vec<&str> = key.split('.').collect();
                match parts.as_slice() {
                    ["model", runner] => default_text(&p["models"][*runner]),
                    ["effort", runner] => default_text(&p["efforts"][*runner]),
                    ["tier", tier, runner, field] => {
                        default_text(&p["tiers"][*tier][*runner][*field])
                    }
                    _ => return Err(format!("Unknown setting: {key}")),
                }
            }
        })
    }
    fn set(&mut self, key: &str, raw: &str) -> Result<&'static str> {
        let raw = raw.trim();
        if let Some(preset) = presets::parse(key) {
            if let presets::Key::Bot(id) = &preset {
                if !self.bots.iter().any(|(bot, _)| bot == id) {
                    return Err("봇을 찾을 수 없어요.".into());
                }
            }
            self.dirty.insert("preferences");
            return presets::set(&mut self.preferences, &preset, raw, &EFFORTS);
        }
        if let Some((org_id, field)) = org_key(key) {
            if field == "name" {
                if raw.is_empty() || raw.chars().count() > 120 || raw.chars().any(char::is_control)
                {
                    return Err("조직 이름은 1자 이상 120자 이하로 알려 주세요.".into());
                }
                let duplicate = self.organizations["organizations"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|r| {
                        r["id"] != org_id
                            && r["name"]
                                .as_str()
                                .is_some_and(|n| n.trim().eq_ignore_ascii_case(raw))
                    });
                if duplicate {
                    return Err("이미 사용 중인 조직 이름이에요.".into());
                }
            } else {
                let lower = raw.to_ascii_lowercase();
                if lower.len() != 7
                    || !lower.starts_with('#')
                    || !lower[1..].bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err("색상은 #RRGGBB 형식으로 알려 주세요.".into());
                }
            }
            let row = self.organizations["organizations"]
                .as_array_mut()
                .and_then(|rows| rows.iter_mut().find(|r| r["id"] == org_id))
                .ok_or_else(|| format!("Unknown setting: {key}"))?;
            row[field] = json!(if field == "color" {
                raw.to_ascii_lowercase()
            } else {
                raw.to_owned()
            });
            self.dirty.insert("organizations");
            return Ok(SCREEN);
        }
        if let Some(acc_id) = account_key(key) {
            let valid_orgs: Vec<String> = self.organizations["organizations"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|o| o["id"].as_str().map(str::to_owned))
                .collect();
            let mut next_scope: Vec<String> = Vec::new();
            if raw.eq_ignore_ascii_case("all") {
                next_scope = valid_orgs.clone();
            } else if !matches!(raw.to_ascii_lowercase().as_str(), "none" | "없음" | "") {
                for entry in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                    if !valid_orgs.iter().any(|o| o == entry) {
                        return Err(format!("알 수 없는 조직 ID예요: {entry}"));
                    }
                    if !next_scope.iter().any(|o| o == entry) {
                        next_scope.push(entry.to_owned());
                    }
                }
            }
            let service = {
                let acc = self.organizations["accounts"]
                    .as_array_mut()
                    .and_then(|rows| {
                        rows.iter_mut()
                            .find(|r| r["id"] == acc_id && r["archived"] != true)
                    })
                    .ok_or_else(|| format!("Unknown setting: {key}"))?;
                acc["scope"] = json!(next_scope);
                acc["service"].as_str().unwrap_or("").to_owned()
            };
            if let Some(defaults) = self.organizations["defaults"].as_array_mut() {
                defaults.retain(|item| {
                    item["account"] != acc_id
                        || (item["service"] == service
                            && item["org"]
                                .as_str()
                                .is_some_and(|org| next_scope.iter().any(|s| s == org)))
                });
            }
            self.dirty.insert("organizations");
            return Ok("공용 계정 사용 조직과 커넥터 선택에 바로 반영");
        }
        if let Some(runner_id) = profile_key(key) {
            if raw.is_empty() {
                return Err("전환할 프로필 ID나 이름을 알려 주세요.".into());
            }
            if crate::onboarding::profiles::is_busy(runner_id) {
                return Err(crate::onboarding::profiles::Refusal::Busy
                    .said(crate::language::Language::read(self.ctx.root)));
            }
            let candidates: Vec<_> = self
                .runner_profiles
                .iter()
                .filter(|p| p.runner == runner_id)
                .collect();
            let chosen = if let Some(by_id) = candidates.iter().find(|p| p.id == raw) {
                *by_id
            } else {
                let by_label: Vec<_> = candidates
                    .into_iter()
                    .filter(|p| p.label.trim().eq_ignore_ascii_case(raw))
                    .collect();
                match by_label.as_slice() {
                    [only] => *only,
                    [] => {
                        return Err(format!(
                            "일치하는 {} 프로필이 없어요: {raw}",
                            runner_id.adapter().label()
                        ))
                    }
                    _ => {
                        return Err(
                            "같은 이름의 프로필이 여럿 있어요. 프로필 ID로 알려 주세요.".into()
                        )
                    }
                }
            };
            let is_hidden = chosen
                .org_id
                .as_deref()
                .is_some_and(|org| self.hidden_orgs.contains(org));
            if !chosen.is_active && is_hidden {
                return Err("가린 조직의 프로필은 선택할 수 없어요.".into());
            }
            self.profile_selections
                .insert(key.to_owned(), chosen.id.clone());
            self.dirty.insert("runner_profiles");
            return Ok("대화 입력창과 AI · 프로필 설정에 바로 반영");
        }
        if key != "addon.pet.window" {
            if let Some(spec) = self.addon_fields.iter().find(|f| f.full_key == key) {
                let value = match spec.kind {
                    SettingKind::Boolean => json!(truth(raw)?),
                    SettingKind::Enum => {
                        let matched =
                            spec.choices
                                .iter()
                                .find(|c| c.as_str() == raw)
                                .ok_or_else(|| {
                                    format!(
                                        "다음 중 하나로 알려 주세요: {}",
                                        spec.choices.join(", ")
                                    )
                                })?;
                        json!(matched)
                    }
                    SettingKind::Integer => {
                        let n: i64 = raw.parse().map_err(|_| "정수로 알려 주세요.".to_owned())?;
                        if spec.min.is_some_and(|m| n < m) || spec.max.is_some_and(|m| n > m) {
                            return Err("허용 범위를 벗어난 숫자예요.".into());
                        }
                        json!(n)
                    }
                    SettingKind::String => {
                        if raw.len() > 512 || raw.chars().any(char::is_control) {
                            return Err("텍스트는 512자 이하로 알려 주세요.".into());
                        }
                        json!(raw)
                    }
                };
                if !self.addon_settings.is_object() {
                    self.addon_settings = json!({});
                }
                if !self.addon_settings[&spec.package_id].is_object() {
                    self.addon_settings[&spec.package_id] = json!({});
                }
                self.addon_settings[&spec.package_id][&spec.setting_key] = value;
                self.dirty.insert("addon-settings");
                return Ok("설치된 애드온 설정에 바로 반영");
            }
        }
        let store = match key {
            "language" => "onboarding",
            "addon.pet.window" => "pet",
            "remote.enabled" => "remote_live",
            "remote.restore" => "remote",
            "sleep.during-work" | "sleep.window" => "sleep",
            "jobs.stall-minutes" => "stall",
            _ => "preferences",
        };
        self.dirty.insert(store);
        let connected = self.remote_connected();
        let p = &mut self.preferences;
        match key {
            "ui.theme" => match raw {
                "light" | "dark" => p["theme"] = json!(raw),
                _ => return Err("light 또는 dark로 알려 주세요.".into()),
            },
            "sidebar.collapsed" => p["sidebarCollapsed"] = json!(truth(raw)?),
            "bot.motion" => p["botMotion"] = json!(truth(raw)?),
            "history.days" => match raw.parse::<u16>() {
                Ok(days) if days <= 3650 => p["runHistoryDays"] = json!(days),
                _ => return Err("0에서 3650 사이의 일수로 알려 주세요.".into()),
            },
            "review.first" => {
                if !matches!(raw, "claude" | "codex" | "gemini") {
                    return Err("claude, codex 또는 gemini로 알려 주세요.".into());
                }
                p["firstReviewer"] = json!(raw);
                if p["secondReviewer"].as_str() == Some(raw) {
                    p["secondReviewer"] = json!(if raw == "claude" { "codex" } else { "claude" });
                }
            }
            "review.second" => {
                if !matches!(raw, "claude" | "codex" | "gemini") {
                    return Err("claude, codex 또는 gemini로 알려 주세요.".into());
                }
                let current_first = p["firstReviewer"].as_str().unwrap_or("claude").to_owned();
                if current_first == raw {
                    p["firstReviewer"] = json!(if raw == "claude" { "codex" } else { "claude" });
                }
                p["secondReviewer"] = json!(raw);
            }
            "debug.stalls" => p["debug"] = json!(truth(raw)?),
            "learning.low-score" | "learning.high-score" => {
                let current = crate::today::feedback::Thresholds::from_preferences(p);
                let value = raw
                    .parse::<i64>()
                    .ok()
                    .filter(|n| (0..=100).contains(n))
                    .ok_or("0에서 100 사이의 점수로 알려 주세요.")?;
                let (low, high) = if key == "learning.low-score" {
                    (value, current.high)
                } else {
                    (current.low, value)
                };
                if low >= high {
                    return Err("낮음 기준은 높음 기준보다 작아야 해요.".into());
                }
                p["learning"] = json!({"low":low,"high":high});
                return Ok("다음 점수 매기기부터 적용");
            }
            "tasks.stale-hours" => {
                match raw.parse::<u8>() {
                    Ok(hours) if (1..=168).contains(&hours) => p["taskStaleHours"] = json!(hours),
                    _ => return Err("1에서 168 사이의 시간으로 알려 주세요.".into()),
                }
                return Ok("다음 확인부터 적용");
            }
            "runs.heavy-slots" => {
                match raw.parse::<u8>() {
                    Ok(slots) if slots <= 8 => p["heavySlots"] = json!(slots),
                    _ => return Err("0에서 8 사이의 수로 알려 주세요 (0 = 끄기).".into()),
                }
                return Ok("다음 실행부터 적용");
            }
            "runs.heavy-commands" => {
                if matches!(raw, "default" | "자동" | "기본값") {
                    p["heavyCommands"] = Value::Null;
                } else {
                    let rules = crate::heavy_gate::parse_rules(raw)?;
                    p["heavyCommands"] = json!(rules
                        .iter()
                        .map(|rule| crate::heavy_gate::rules_text(std::slice::from_ref(rule)))
                        .collect::<Vec<_>>());
                }
                return Ok("다음 실행부터 적용");
            }
            "privacy.enabled" => p["privacy"]["enabled"] = json!(truth(raw)?),
            "privacy.shared" => p["privacy"]["shared"] = json!(truth(raw)?),
            "privacy.organizations" | "privacy.bots" => {
                let ids: Vec<String> = if matches!(raw, "none" | "없음" | "") {
                    vec![]
                } else {
                    raw.split(',')
                        .map(|id| id.trim().to_owned())
                        .filter(|id| !id.is_empty())
                        .collect()
                };
                if ids.iter().any(|id| id.len() > 80) {
                    return Err("ID를 확인해 주세요.".into());
                }
                p["privacy"][key.trim_start_matches("privacy.")] = json!(ids);
            }
            "language" => match raw {
                "en" | "ko" => {
                    self.onboarding["language"] = json!(raw);
                    return Ok("연결 가이드와 메뉴 언어에 바로 반영");
                }
                _ => return Err("en 또는 ko로 알려 주세요.".into()),
            },
            "addon.pet.window" => {
                self.pet = truth(raw)?;
                return Ok("바탕화면의 티투이 펫 창에 바로 반영");
            }
            "remote.enabled" => {
                self.remote_live = Some(truth(raw)?);
                return Ok("원격 연결 상태에 바로 반영");
            }
            "remote.restore" => {
                let enabled = truth(raw)?;
                if enabled
                    && !crate::remote::restore_on_launch_with(self.ctx.db, None, connected)?
                    && !connected
                {
                    return Err("원격 연결을 먼저 켠 뒤에 자동 시작을 켤 수 있어요.".into());
                }
                self.remote = Some(enabled);
                return Ok("다음에 앱을 열 때부터 적용");
            }
            "sleep.during-work" => {
                self.sleep.0 = truth(raw)?;
                return Ok("1분 안에 잠자기 방지에 반영");
            }
            "sleep.window" => {
                self.sleep.1 = if matches!(raw, "off" | "끄기" | "없음") {
                    None
                } else {
                    let (start, end) = raw
                        .split_once('-')
                        .ok_or("HH:MM-HH:MM 형식으로 알려 주세요.")?;
                    let window = (parse_clock(start)?, parse_clock(end)?);
                    if window.0 == window.1 {
                        return Err("시작과 끝 시간을 다르게 알려 주세요.".into());
                    }
                    Some(window)
                };
                return Ok("1분 안에 잠자기 방지에 반영");
            }
            "jobs.stall-minutes" => {
                match raw.parse::<i64>() {
                    Ok(minutes) if (1..=1440).contains(&minutes) => self.stall = Some(minutes),
                    _ => return Err("1에서 1440 사이의 분으로 알려 주세요.".into()),
                }
                return Ok("실행 현황의 멈춤 경고에 바로 반영");
            }
            _ => {
                let parts: Vec<&str> = key.split('.').collect();
                let value = if matches!(raw, "default" | "자동" | "기본값") {
                    ""
                } else {
                    raw
                };
                let field = match parts.as_slice() {
                    ["model", _] | ["tier", _, _, "model"] => "model",
                    ["effort", _] | ["tier", _, _, "effort"] => "effort",
                    _ => return Err(format!("Unknown setting: {key}")),
                };
                if field == "effort" && !EFFORTS.contains(&value) {
                    return Err("에포트 값을 확인해 주세요.".into());
                }
                if field == "model"
                    && (value.len() > 128
                        || !value.chars().all(|c| {
                            c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '-')
                        }))
                {
                    return Err("모델 ID를 확인해 주세요.".into());
                }
                match parts.as_slice() {
                    ["model", runner] => p["models"][*runner] = json!(value),
                    ["effort", runner] => p["efforts"][*runner] = json!(value),
                    ["tier", tier, runner, _] => {
                        let cell = &mut p["tiers"][*tier][*runner];
                        if !cell.is_object() {
                            *cell = json!({"model":"","effort":""});
                        }
                        cell[field] = json!(value);
                    }
                    _ => unreachable!(),
                }
            }
        }
        Ok(SCREEN)
    }
    fn save(&mut self) -> Result<()> {
        if self.dirty.contains("remote_live") {
            if let Some(enabled) = self.remote_live {
                (self.remote_set)(self.ctx.root, enabled)?;
            }
        }
        let connected = self.remote_connected();
        for store in &self.dirty {
            match *store {
                "preferences" => self
                    .profile
                    .write("preferences", &self.preferences)
                    .map_err(error)?,
                "onboarding" => self
                    .profile
                    .write("onboarding", &self.onboarding)
                    .map_err(error)?,
                "organizations" => self
                    .profile
                    .write("organizations", &self.organizations)
                    .map_err(error)?,
                "addon-settings" => self
                    .profile
                    .write("addon-settings", &self.addon_settings)
                    .map_err(error)?,
                "pet" => crate::desktop_pet::save_window_preference(&self.profile, self.pet)?,
                "sleep" => {
                    crate::storage::sleep_preference(self.ctx.root, Some(self.sleep))?;
                }
                "remote" => {
                    crate::remote::restore_on_launch_with(self.ctx.db, self.remote, connected)?;
                }
                "remote_live" => (),
                "runner_profiles" => {
                    for (key, target_id) in &self.profile_selections {
                        if let Some(runner_id) = profile_key(key) {
                            crate::onboarding::profiles::activate_profile(
                                self.ctx.root,
                                runner_id,
                                target_id,
                            )?;
                        }
                    }
                }
                _ => {
                    crate::jobs::stall_policy(self.ctx.db, self.stall)?;
                }
            }
        }
        Ok(())
    }
}

fn requested(args: &Value) -> Vec<(String, String)> {
    let rows = match args {
        Value::Array(rows) => rows.clone(),
        _ => args["changes"].as_array().cloned().unwrap_or_default(),
    };
    rows.iter()
        .map(|row| {
            let value = match &row["value"] {
                Value::String(s) => s.clone(),
                Value::Bool(b) => on(*b),
                Value::Null => String::new(),
                other => other.to_string(),
            };
            (alias(row["key"].as_str().unwrap_or("")), value)
        })
        .collect()
}
pub(super) fn call_with_remote(
    ctx: &Context,
    args: &Value,
    remote_status: impl Fn() -> bool,
    remote_set: impl FnMut(&std::path::Path, bool) -> Result<()>,
) -> Result<Value> {
    let changes = requested(args);
    if args["key"] == "chrome.links" || changes.iter().any(|(key, _)| key == "chrome.links") {
        if !changes.is_empty() && ctx.read_only {
            return Err("This conversation is read-only; it cannot change settings.".into());
        }
        let change = match changes.as_slice() {
            [] => None,
            [(key, value)] if key == "chrome.links" => Some(
                serde_json::from_str(value)
                    .map_err(|_| "Choose scope, org and profileId from chrome.links.")?,
            ),
            _ => return Err("Change chrome.links separately.".into()),
        };
        let scope = super::scope(ctx.db, ctx.thread)?;
        return crate::chrome::links::settings(ctx.root, &scope.org, change);
    }
    let installed = crate::desktop_pet::require(&ProfileRoot(ctx.root.to_path_buf())).is_ok();
    let mut store = Store::open(ctx, remote_status, remote_set)?;
    let hidden_orgs: BTreeSet<String> = if store.preferences["privacy"]["enabled"] == true {
        store.preferences["privacy"]["organizations"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect()
    } else {
        BTreeSet::new()
    };
    let bots = store.bots.clone();
    let items = catalog(
        installed,
        &store.organizations,
        &store.addon_fields,
        &hidden_orgs,
        &bots,
    );
    let label = |key: &str| {
        let listed = items.iter().find(|i| i.key == key).map(|i| i.label.clone());
        listed
            .or_else(|| presets::parse(key).map(|preset| presets::label(&preset, &bots)))
            .ok_or_else(|| {
                format!("Unknown setting: {key}. Call settings with {{}} to list every key.")
            })
    };
    let choices_for = |key: &str, fallback: &str| -> String {
        store
            .addon_fields
            .iter()
            .find(|f| f.full_key == key)
            .map(|f| addon_choices(&f.kind, &f.choices, f.min, f.max))
            .unwrap_or_else(|| fallback.to_owned())
    };
    if changes.is_empty() {
        let only = args["key"].as_str().map(alias);
        let mut rows = vec![];
        let mut show = String::from("현재 설정");
        for i in items
            .iter()
            .filter(|i| only.as_deref().is_none_or(|k| k == i.key))
        {
            let value = store.get(&i.key)?;
            let choices = choices_for(&i.key, i.choices);
            show.push_str(&format!("\n- {} ({}): {}", i.label, i.key, value));
            rows.push(json!({"key":i.key,"label":i.label,"value":value,"choices":choices}));
        }
        if only.is_none() {
            rows.push(json!({"key":"chrome.links","label":"Chrome 링크 기본 프로필","choices":"settings {key: chrome.links}"}));
            show.push_str("\n- Chrome 링크 기본 프로필 (chrome.links)");
        }
        if rows.is_empty() {
            label(only.as_deref().unwrap_or(""))?;
        }
        return Ok(json!({"settings":rows,"show":show}));
    }
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot change settings.".into());
    }
    let scope_org = super::scope(ctx.db, ctx.thread)
        .map(|s| s.org)
        .unwrap_or_default();
    if !scope_org.is_empty() {
        for (key, _) in &changes {
            if let Some((org_id, _)) = org_key(key) {
                if org_id != scope_org {
                    return Err("이 대화에서는 다른 조직의 설정을 바꿀 수 없어요.".into());
                }
            }
            if let Some(acc_id) = account_key(key) {
                let in_scope = store.organizations["accounts"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|r| r["id"] == acc_id && r["archived"] != true)
                    .is_some_and(|r| {
                        r["scope"]
                            .as_array()
                            .is_some_and(|s| s.iter().any(|o| o == scope_org.as_str()))
                    });
                if !in_scope {
                    return Err("이 대화의 조직에 연결된 계정만 바꿀 수 있어요.".into());
                }
            }
        }
    }
    let before: Vec<String> = changes
        .iter()
        .map(|(key, _)| label(key).and_then(|_| store.get(key)))
        .collect::<Result<_>>()?;
    let mut applied = vec![];
    for (key, value) in &changes {
        let scope = store
            .set(key, value)
            .map_err(|e| format!("{}: {e}", label(key).unwrap_or_default()))?;
        applied.push(scope);
    }
    let needs_approval = changes.iter().any(|(key, _)| {
        key == "remote.enabled" || account_key(key).is_some() || profile_key(key).is_some()
    });
    let mut rows = vec![];
    let mut show = String::from("바꾼 설정");
    let mut preview = Vec::new();
    let mut seen = Map::new();
    for (((key, _), old), scope) in changes.iter().zip(before).zip(applied) {
        let value = store.get(key)?;
        let name = label(key)?;
        show.push_str(&format!("\n- {name} ({key}): {old} → {value} · {scope}"));
        preview.push(format!("{name} ({key}): {old} → {value}"));
        seen.insert(key.clone(), json!(value));
        rows.push(json!({"key":key,"label":name,"before":old,"value":value,"applied":scope}));
    }
    if needs_approval {
        let call_key = json!({"changes": changes}).to_string();
        let request = approval::Ask {
            tool: "settings",
            call: &call_key,
            title: "티투이 설정 변경".into(),
            details: preview.join("\n"),
            operation: "update",
        };
        if let Some(ask) = approval::granted(ctx, args, request)? {
            return Ok(ask);
        }
    }
    store.save()?;
    Ok(json!({"changed":rows,"values":seen,"show":show}))
}
pub(super) fn call(ctx: &Context, args: &Value) -> Result<Value> {
    call_with_remote(
        ctx,
        args,
        crate::remote::is_enabled,
        crate::remote::set_enabled,
    )
}
#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
