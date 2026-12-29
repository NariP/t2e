use super::{approval, error, Context, Result};
use crate::artifacts::manifest::{Content, SettingKind};
use crate::language::Language;
use crate::language::{packs, words};
use crate::onboarding::RunnerId;
use crate::profile::ProfileRoot;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

const TIERS: [&str; 6] = ["lead", "design", "review", "build", "light", "polish"];

const EFFORTS: [&str; 9] = [
    "", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
];
#[path = "settings_git.rs"]
mod git;
#[path = "settings_presets.rs"]
mod presets;

#[derive(Clone, Copy)]
enum Applied {
    Screen,
    AccountScope,
    RunnerProfile,
    Addon,
    NextScoring,
    NextCheck,
    NextRun,
    GuideAndMenu,
    PetWindow,
    RemoteAccess,
    NextLaunch,
    KeepAwake,
    StallWarning,
    NextReply,
    PresetRemoved,
}

impl Applied {
    fn said(self, language: Language) -> &'static str {
        match self {
            Self::Screen => language.text(
                "Applies to the app screen right away",
                "앱 화면에 바로 반영",
            ),
            Self::AccountScope => language.text(
                "Applies right away to the shared account's organizations and connector choices",
                "공용 계정 사용 조직과 커넥터 선택에 바로 반영",
            ),
            Self::RunnerProfile => language.text(
                "Applies right away to the chat composer and the AI · Profiles settings",
                "대화 입력창과 AI · 프로필 설정에 바로 반영",
            ),
            Self::Addon => language.text(
                "Applies right away to the installed add-on's settings",
                "설치된 애드온 설정에 바로 반영",
            ),
            Self::NextScoring => {
                language.text("Applies from the next scoring", "다음 점수 매기기부터 적용")
            }
            Self::NextCheck => language.text("Applies from the next check", "다음 확인부터 적용"),
            Self::NextRun => language.text("Applies from the next run", "다음 실행부터 적용"),
            Self::GuideAndMenu => language.text(
                "Applies right away to the connection guide and menu language",
                "연결 가이드와 메뉴 언어에 바로 반영",
            ),
            Self::PetWindow => language.text(
                "Applies right away to the T2E pet window on the desktop",
                "바탕화면의 티투이 펫 창에 바로 반영",
            ),
            Self::RemoteAccess => language.text(
                "Applies right away to remote access",
                "원격 연결 상태에 바로 반영",
            ),
            Self::NextLaunch => language.text(
                "Applies the next time the app opens",
                "다음에 앱을 열 때부터 적용",
            ),
            Self::KeepAwake => language.text(
                "Applies to keep awake within a minute",
                "1분 안에 잠자기 방지에 반영",
            ),
            Self::StallWarning => language.text(
                "Applies right away to stall warnings in run status",
                "실행 현황의 멈춤 경고에 바로 반영",
            ),
            Self::NextReply => language.text(
                "Applies from the next reply and newly assigned tasks",
                "다음 답과 새로 맡기는 일부터 반영",
            ),
            Self::PresetRemoved => language.text(
                "Bots that used this preset go back to the default preset",
                "이 프리셋을 쓰던 봇은 기본 프리셋으로 돌아감",
            ),
        }
    }
}

struct Item {
    key: String,
    label: String,
    choices: &'static str,
}
fn item(key: &str, label: String, choices: &'static str) -> Item {
    Item {
        key: key.into(),
        label,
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
            (Some(lo), None) => format!("{lo} or more"),
            (None, Some(hi)) => format!("{hi} or less"),
            (None, None) => "integer".into(),
        },
        SettingKind::String => "text".into(),
    }
}

fn installed_addon_fields(root: &std::path::Path) -> Result<Vec<AddonField>> {
    let listed = crate::artifacts::handle(root, json!({"op":"list","context":null}))?;
    let mut fields = Vec::new();
    let mut seen = BTreeSet::new();
    let language = Language::read(root);
    for item in listed.as_array().into_iter().flatten() {
        let Ok(manifest) = serde_json::from_value::<crate::artifacts::manifest::Manifest>(
            item["bundle"]["manifest"].clone(),
        ) else {
            continue;
        };
        let addon_name = manifest.display_name(language).trim().to_owned();
        let Content::Addon { settings, .. } = manifest.content else {
            continue;
        };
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

static RUNNER_CHOICES: std::sync::LazyLock<String> =
    std::sync::LazyLock::new(|| RunnerId::ALL.map(RunnerId::name).join(" | "));
static PREFERRED_CHOICES: std::sync::LazyLock<String> =
    std::sync::LazyLock::new(|| format!("{} | unset", *RUNNER_CHOICES));

fn catalog(
    language: Language,
    pet: bool,
    orgs_doc: &Value,
    addon_fields: &[AddonField],
    hidden_orgs: &BTreeSet<String>,
    bots: &[(String, String)],
) -> Vec<Item> {
    let text = |english: &str, korean: &str| language.text(english, korean).to_owned();
    let mut items = vec![
        item("ui.theme", text("Theme", "테마"), "light | dark"),
        item(
            "sidebar.collapsed",
            text("Collapse sidebar", "사이드바 접기"),
            "on | off",
        ),
        item("bot.motion", text("Bot motion", "봇 움직임"), "on | off"),
        item(
            "history.days",
            text("Days to keep run records", "실행 기록 보관 일수"),
            "0-3650 (0 = keep forever)",
        ),
        item(
            "review.first",
            text("First review runner", "첫 리뷰 실행기"),
            &RUNNER_CHOICES,
        ),
        item(
            "review.second",
            text("Cross-review runner", "교차 리뷰 실행기"),
            &RUNNER_CHOICES,
        ),
    ];
    for runner_id in RunnerId::ALL {
        let adapter = runner_id.adapter();
        let (id, name) = (adapter.name(), adapter.label());
        items.push(Item {
            key: format!("profile.{id}"),
            label: language.fill(
                "{name} active profile",
                "{name} 활성 프로필",
                &[("name", &name)],
            ),
            choices: "profile ID or alias",
        });
        items.push(Item {
            key: format!("model.{id}"),
            label: language.fill(
                "{name} default model",
                "{name} 기본 모델",
                &[("name", &name)],
            ),
            choices: "model ID | default",
        });
        items.push(Item {
            key: format!("effort.{id}"),
            label: language.fill(
                "{name} default effort",
                "{name} 기본 에포트",
                &[("name", &name)],
            ),
            choices: "default | none | minimal | low | medium | high | xhigh | max | ultra",
        });
    }
    for tier in TIERS {
        items.push(Item {
            key: format!("tier.{tier}.preferred"),
            label: language.fill(
                "{tier} tier preferred AI",
                "{tier} 등급 우선 AI",
                &[("tier", &tier)],
            ),
            choices: &PREFERRED_CHOICES,
        });
        for runner_id in RunnerId::ALL {
            let adapter = runner_id.adapter();
            let (id, name) = (adapter.name(), adapter.label());
            items.push(Item {
                key: format!("tier.{tier}.{id}.model"),
                label: language.fill(
                    "{tier} tier {name} model",
                    "{tier} 등급 {name} 모델",
                    &[("tier", &tier), ("name", &name)],
                ),
                choices: "model ID | default",
            });
            items.push(Item {
                key: format!("tier.{tier}.{id}.effort"),
                label: language.fill(
                    "{tier} tier {name} effort",
                    "{tier} 등급 {name} 에포트",
                    &[("tier", &tier), ("name", &name)],
                ),
                choices: "default | none | minimal | low | medium | high | xhigh | max | ultra",
            });
        }
    }
    items.push(item(
        "tier-preset",
        presets::label(&presets::Key::Names, bots, language),
        presets::HOW,
    ));
    for (id, _) in bots {
        items.push(Item {
            key: format!("bot.{id}.tier-preset"),
            label: presets::label(&presets::Key::Bot(id), bots, language),
            choices: "preset name | default",
        });
    }
    items.extend([
        item(
            "debug.stalls",
            text("Debug (measure stutter)", "디버그 (막힘 측정)"),
            "on | off",
        ),
        item(
            "privacy.enabled",
            text("Privacy mode", "가리기"),
            "on | off",
        ),
        item(
            "privacy.organizations",
            text("Organizations to hide", "가릴 조직"),
            "organization IDs (comma-separated) | none",
        ),
        item(
            "privacy.bots",
            text("Bots to hide", "가릴 봇"),
            "bot IDs (comma-separated) | none",
        ),
        item(
            "privacy.shared",
            text(
                "Also hide what hidden bots did in other projects",
                "가린 봇이 다른 프로젝트에서 한 일도 가리기",
            ),
            "on | off",
        ),
        item("language", text("Language", "언어"), ""),
        item(
            "remote.enabled",
            text("Remote access", "원격 연결"),
            "on | off",
        ),
        item(
            "remote.restore",
            text("Start remote access automatically", "원격 연결 자동 시작"),
            "on | off",
        ),
        item(
            "sleep.during-work",
            text("Keep awake while working", "작업 중 잠자기 방지"),
            "on | off",
        ),
        item(
            "sleep.window",
            text("Keep-awake hours", "잠자기 방지 시간"),
            "HH:MM-HH:MM | off",
        ),
        item(
            "jobs.stall-minutes",
            text("Stall warning (minutes)", "멈춤 경고 (분)"),
            "1-1440",
        ),
        item(
            "tasks.stale-hours",
            text(
                "Clear stalled assigned tasks (hours)",
                "멈춘 맡긴 일 정리 (시간)",
            ),
            "1-168",
        ),
        item(
            "learning.low-score",
            text(
                "Low chat reaction threshold (counts as a correction)",
                "대화 반응 낮음 기준 (고침으로 봄)",
            ),
            "0-99",
        ),
        item(
            "learning.high-score",
            text(
                "High chat reaction threshold (counts as what worked)",
                "대화 반응 높음 기준 (통한 방법으로 봄)",
            ),
            "1-100",
        ),
        item(
            "runs.heavy-slots",
            text("Heavy commands running at once", "무거운 명령 동시 실행 수"),
            "0-8 (0 = off)",
        ),
        item(
            "runs.heavy-commands",
            text("Heavy command rules", "무거운 명령 규칙"),
            "default | program subcommand-option… ; …",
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
            label: language.fill(
                "Organization name ({name})",
                "조직 이름 ({name})",
                &[("name", &name)],
            ),
            choices: "text (1-120 characters)",
        });
        items.push(Item {
            key: format!("org.{id}.color"),
            label: language.fill(
                "Organization color ({name})",
                "조직 색 ({name})",
                &[("name", &name)],
            ),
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
            label: language.fill(
                "Organizations using the account ({label})",
                "계정 사용 조직 ({label})",
                &[("label", &label)],
            ),
            choices: "organization IDs (comma-separated) | all | none",
        });
    }
    if pet {
        items.push(item(
            "addon.pet.window",
            text(
                "Desktop pet (show on desktop)",
                "데스크톱 펫 (바탕화면에서 보기)",
            ),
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
    let empty: Map<String, Value> = RunnerId::ALL
        .into_iter()
        .map(|id| (id.name().into(), json!("")))
        .collect();
    json!({
        "theme":"system","botMotion":true,"runHistoryDays":30,"firstReviewer":RunnerId::ALL[0],"tiers":{},
        "sidebarCollapsed":false,"models":empty,
        "efforts":empty,"debug":false,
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
    let input = raw.trim().to_lowercase();
    if words("setting_on").contains(&input.as_str()) {
        Ok(true)
    } else if words("setting_off").contains(&input.as_str()) {
        Ok(false)
    } else {
        Err("Use on or off.".into())
    }
}
fn default_text(value: &Value) -> String {
    match value.as_str().unwrap_or("") {
        "" => "default".into(),
        v => v.into(),
    }
}
fn preferred_text(value: &Value, language: Language) -> String {
    match value.as_str().and_then(|raw| raw.parse::<RunnerId>().ok()) {
        Some(runner) => runner.name().into(),
        None => language
            .text(
                "Not set (keeps the conversation's AI)",
                "지정 안 함 (대화의 AI 그대로)",
            )
            .into(),
    }
}
fn parse_runner(raw: &str) -> Result<RunnerId> {
    raw.parse::<RunnerId>()
        .map_err(|_| "Use claude, codex or gemini.".into())
}
fn set_preferred(runners: &mut Value, tier: &str, raw: &str) -> Result<()> {
    if raw == "unset" {
        if let Some(rows) = runners.as_object_mut() {
            rows.remove(tier);
        }
    } else {
        let runner = parse_runner(raw)?;
        if !runners.is_object() {
            *runners = json!({});
        }
        runners[tier] = json!(runner.name());
    }
    Ok(())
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
        .ok_or("Use the HH:MM-HH:MM format.")?;
    let (h, m): (u16, u16) = (
        h.parse().map_err(|_| "Check the hour.")?,
        m.parse().map_err(|_| "Check the minute.")?,
    );
    if h > 23 || m > 59 {
        return Err("Check the time.".into());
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

fn profile_key(key: &str) -> Option<RunnerId> {
    key.strip_prefix("profile.")?.parse().ok()
}

struct Store<'a, F, G>
where
    F: Fn() -> bool,
    G: FnMut(&std::path::Path, bool) -> Result<()>,
{
    ctx: &'a Context<'a>,
    language: Language,
    profile: ProfileRoot,
    preferences: Value,
    selected_language: String,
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
        let selected_language = packs::current_code(&profile);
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
            language: Language::read(ctx.root),
            profile,
            preferences,
            selected_language,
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
            return Ok(presets::get(
                &self.preferences,
                &preset,
                &self.bots,
                self.language,
            ));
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
                let first = p["firstReviewer"]
                    .as_str()
                    .and_then(|s| s.parse::<RunnerId>().ok())
                    .unwrap_or(RunnerId::ALL[0]);
                p["secondReviewer"]
                    .as_str()
                    .and_then(|s| s.parse::<RunnerId>().ok())
                    .filter(|second| *second != first)
                    .unwrap_or(first.definition().reviewer)
                    .name()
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
            "language" => self.selected_language.clone(),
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
                    ["tier", tier, "preferred"] => {
                        preferred_text(&p["tierRunners"][*tier], self.language)
                    }
                    ["tier", tier, runner, field] => {
                        default_text(&p["tiers"][*tier][*runner][*field])
                    }
                    _ => return Err(format!("Unknown setting: {key}")),
                }
            }
        })
    }
    fn set(&mut self, key: &str, raw: &str) -> Result<Applied> {
        let raw = raw.trim();
        if let Some(preset) = presets::parse(key) {
            if let presets::Key::Bot(id) = &preset {
                if !self.bots.iter().any(|(bot, _)| bot == id) {
                    return Err("Bot not found. Call bots to list the bot IDs.".into());
                }
            }
            self.dirty.insert("preferences");
            return presets::set(&mut self.preferences, &preset, raw, &EFFORTS);
        }
        if let Some((org_id, field)) = org_key(key) {
            if field == "name" {
                if raw.is_empty() || raw.chars().count() > 120 || raw.chars().any(char::is_control)
                {
                    return Err("Use an organization name of 1 to 120 characters.".into());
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
                    return Err("That organization name is already in use.".into());
                }
            } else {
                let lower = raw.to_ascii_lowercase();
                if lower.len() != 7
                    || !lower.starts_with('#')
                    || !lower[1..].bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err("Use a color in the #RRGGBB format.".into());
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
            return Ok(Applied::Screen);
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
            } else if !raw.is_empty()
                && !words("setting_none").contains(&raw.to_ascii_lowercase().as_str())
            {
                for entry in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                    if !valid_orgs.iter().any(|o| o == entry) {
                        return Err(format!("Unknown organization ID: {entry}"));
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
            return Ok(Applied::AccountScope);
        }
        if let Some(runner_id) = profile_key(key) {
            if raw.is_empty() {
                return Err("Give the profile ID or name to switch to.".into());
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
                            "No {} profile matches: {raw}",
                            runner_id.adapter().label()
                        ))
                    }
                    _ => return Err("Several profiles have this name. Use the profile ID.".into()),
                }
            };
            let is_hidden = chosen
                .org_id
                .as_deref()
                .is_some_and(|org| self.hidden_orgs.contains(org));
            if !chosen.is_active && is_hidden {
                return Err("A profile in a hidden organization can't be chosen.".into());
            }
            self.profile_selections
                .insert(key.to_owned(), chosen.id.clone());
            self.dirty.insert("runner_profiles");
            return Ok(Applied::RunnerProfile);
        }
        if key != "addon.pet.window" {
            if let Some(spec) = self.addon_fields.iter().find(|f| f.full_key == key) {
                let value = match spec.kind {
                    SettingKind::Boolean => json!(truth(raw)?),
                    SettingKind::Enum => {
                        let matched = spec
                            .choices
                            .iter()
                            .find(|c| c.as_str() == raw)
                            .ok_or_else(|| format!("Use one of: {}", spec.choices.join(", ")))?;
                        json!(matched)
                    }
                    SettingKind::Integer => {
                        let n: i64 = raw.parse().map_err(|_| "Use a whole number.".to_owned())?;
                        if spec.min.is_some_and(|m| n < m) || spec.max.is_some_and(|m| n > m) {
                            return Err("The number is outside the allowed range.".into());
                        }
                        json!(n)
                    }
                    SettingKind::String => {
                        if raw.len() > 512 || raw.chars().any(char::is_control) {
                            return Err("Use text of 512 characters or fewer.".into());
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
                return Ok(Applied::Addon);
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
                _ => return Err("Use light or dark.".into()),
            },
            "sidebar.collapsed" => p["sidebarCollapsed"] = json!(truth(raw)?),
            "bot.motion" => p["botMotion"] = json!(truth(raw)?),
            "history.days" => match raw.parse::<u16>() {
                Ok(days) if days <= 3650 => p["runHistoryDays"] = json!(days),
                _ => return Err("Use a number of days from 0 to 3650.".into()),
            },
            "review.first" => {
                let id = parse_runner(raw)?;
                p["firstReviewer"] = json!(raw);
                if p["secondReviewer"].as_str() == Some(raw) {
                    p["secondReviewer"] = json!(id.definition().first_reviewer);
                }
            }
            "review.second" => {
                let id = parse_runner(raw)?;
                let current_first = p["firstReviewer"]
                    .as_str()
                    .unwrap_or(RunnerId::ALL[0].name())
                    .to_owned();
                if current_first == raw {
                    p["firstReviewer"] = json!(id.definition().first_reviewer);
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
                    .ok_or("Use a score from 0 to 100.")?;
                let (low, high) = if key == "learning.low-score" {
                    (value, current.high)
                } else {
                    (current.low, value)
                };
                if low >= high {
                    return Err("The low threshold must be lower than the high threshold.".into());
                }
                p["learning"] = json!({"low":low,"high":high});
                return Ok(Applied::NextScoring);
            }
            "tasks.stale-hours" => {
                match raw.parse::<u8>() {
                    Ok(hours) if (1..=168).contains(&hours) => p["taskStaleHours"] = json!(hours),
                    _ => return Err("Use a number of hours from 1 to 168.".into()),
                }
                return Ok(Applied::NextCheck);
            }
            "runs.heavy-slots" => {
                match raw.parse::<u8>() {
                    Ok(slots) if slots <= 8 => p["heavySlots"] = json!(slots),
                    _ => return Err("Use a number from 0 to 8 (0 turns it off).".into()),
                }
                return Ok(Applied::NextRun);
            }
            "runs.heavy-commands" => {
                if words("setting_auto").contains(&raw) {
                    p["heavyCommands"] = Value::Null;
                } else {
                    let rules = crate::heavy_gate::parse_rules(raw)?;
                    p["heavyCommands"] = json!(rules
                        .iter()
                        .map(|rule| crate::heavy_gate::rules_text(std::slice::from_ref(rule)))
                        .collect::<Vec<_>>());
                }
                return Ok(Applied::NextRun);
            }
            "privacy.enabled" => p["privacy"]["enabled"] = json!(truth(raw)?),
            "privacy.shared" => p["privacy"]["shared"] = json!(truth(raw)?),
            "privacy.organizations" | "privacy.bots" => {
                let ids: Vec<String> = if raw.is_empty() || words("setting_none").contains(&raw) {
                    vec![]
                } else {
                    raw.split(',')
                        .map(|id| id.trim().to_owned())
                        .filter(|id| !id.is_empty())
                        .collect()
                };
                if ids.iter().any(|id| id.len() > 80) {
                    return Err("Check the IDs.".into());
                }
                p["privacy"][key.trim_start_matches("privacy.")] = json!(ids);
            }
            "language" => {
                let status = packs::chat_status(&self.profile)?;
                if status.name(raw).is_none() {
                    return Err(self.language.fill(
                        "Choose one of these languages: {choices}.",
                        "다음 언어 중 하나를 골라 주세요: {choices}.",
                        &[("choices", &status.choices())],
                    ));
                }
                self.selected_language = raw.into();
                return Ok(Applied::GuideAndMenu);
            }
            "addon.pet.window" => {
                self.pet = truth(raw)?;
                return Ok(Applied::PetWindow);
            }
            "remote.enabled" => {
                self.remote_live = Some(truth(raw)?);
                return Ok(Applied::RemoteAccess);
            }
            "remote.restore" => {
                let enabled = truth(raw)?;
                if enabled
                    && !crate::remote::restore_on_launch_with(self.ctx.db, None, connected)?
                    && !connected
                {
                    return Err("Turn on remote access before turning on automatic start.".into());
                }
                self.remote = Some(enabled);
                return Ok(Applied::NextLaunch);
            }
            "sleep.during-work" => {
                self.sleep.0 = truth(raw)?;
                return Ok(Applied::KeepAwake);
            }
            "sleep.window" => {
                self.sleep.1 = if words("sleep_off").contains(&raw) {
                    None
                } else {
                    let (start, end) = raw.split_once('-').ok_or("Use the HH:MM-HH:MM format.")?;
                    let window = (parse_clock(start)?, parse_clock(end)?);
                    if window.0 == window.1 {
                        return Err("Use different start and end times.".into());
                    }
                    Some(window)
                };
                return Ok(Applied::KeepAwake);
            }
            "jobs.stall-minutes" => {
                match raw.parse::<i64>() {
                    Ok(minutes) if (1..=1440).contains(&minutes) => self.stall = Some(minutes),
                    _ => return Err("Use a number of minutes from 1 to 1440.".into()),
                }
                return Ok(Applied::StallWarning);
            }
            _ => {
                let parts: Vec<&str> = key.split('.').collect();
                if let ["tier", tier, "preferred"] = parts.as_slice() {
                    if !TIERS.contains(tier) {
                        return Err(format!("Unknown setting: {key}"));
                    }
                    set_preferred(&mut p["tierRunners"], tier, raw)?;
                    return Ok(Applied::Screen);
                }
                let value = if words("setting_auto").contains(&raw) {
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
                    return Err(
                        "Use an effort of default, none, minimal, low, medium, high, xhigh, max or ultra."
                            .into(),
                    );
                }
                if field == "model"
                    && (value.len() > 128
                        || !value.chars().all(|c| {
                            c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '-')
                        }))
                {
                    return Err("Check the model ID.".into());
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
        Ok(Applied::Screen)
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
                "onboarding" => packs::chat_choose(&self.profile, &self.selected_language)?,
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
    for (key, value) in &changes {
        if key == "language"
            && (value.starts_with("create:") || value.starts_with("delete:") || value == "cancel")
        {
            if ctx.read_only {
                return Err("This conversation is read-only; it cannot change settings.".into());
            }
            if changes.len() != 1 {
                return Err("Submit each language pack action separately.".into());
            }
            return pack_action(ctx, args, value);
        }
    }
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
    if args["key"]
        .as_str()
        .is_some_and(|key| git::matches(&alias(key)))
        || changes.iter().any(|(key, _)| git::matches(key))
    {
        return git::call(&mut store, args, &changes);
    }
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
    let language = store.language;
    let mut items = catalog(
        language,
        installed,
        &store.organizations,
        &store.addon_fields,
        &hidden_orgs,
        &bots,
    );
    if let Some(key) = args["key"].as_str() {
        if let Some(preset @ presets::Key::Preferred { .. }) = presets::parse(key) {
            items.push(item(
                key,
                presets::label(&preset, &bots, language),
                "claude | codex | gemini | unset",
            ));
        }
    }
    let label = |key: &str| {
        let listed = items.iter().find(|i| i.key == key).map(|i| i.label.clone());
        listed
            .or_else(|| presets::parse(key).map(|preset| presets::label(&preset, &bots, language)))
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
        let mut show = String::from(language.text("Current settings", "현재 설정"));
        for i in items
            .iter()
            .filter(|i| only.as_deref().is_none_or(|k| k == i.key))
        {
            let value = store.get(&i.key)?;
            show.push_str(&format!("\n- {} ({}): {}", i.label, i.key, value));
            let choices = if i.key == "language" {
                let status = packs::chat_status(&store.profile)?;
                if let Some(name) = status.name(&value) {
                    show.push_str(&format!(" · {name}"));
                }
                let choices = status.choices();
                show.push_str(" · ");
                show.push_str(&language.fill(
                    "Choose from {choices}.",
                    "{choices} 중에서 고를 수 있어요.",
                    &[("choices", &choices)],
                ));
                choices
            } else {
                choices_for(&i.key, i.choices)
            };
            rows.push(json!({"key":i.key,"label":i.label,"value":value,"choices":choices}));
        }
        if only.is_none() {
            for (key, label) in [
                ("git.authors", language.text("Git authors", "Git 작성자")),
                (
                    "git.default",
                    language.text("Default Git author", "기본 Git 작성자"),
                ),
            ] {
                rows.push(json!({"key":key,"label":label,"choices":"settings {key: git.authors}"}));
                show.push_str(&format!("\n- {label} ({key})"));
            }
            let chrome = language.text(
                "Default Chrome profile for links",
                "Chrome 링크 기본 프로필",
            );
            rows.push(json!({"key":"chrome.links","label":chrome,"choices":"settings {key: chrome.links}"}));
            show.push_str(&format!("\n- {chrome} (chrome.links)"));
        }
        if rows.is_empty() {
            label(only.as_deref().unwrap_or(""))?;
        }
        let mut result = json!({"settings":rows,"show":show});
        if only.as_deref() == Some("language") || only.is_none() {
            let status = packs::chat_status(&store.profile)?;
            result["job"] = json!(status.job());
            result["packError"] = json!(status.error);
        }
        return Ok(result);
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
                    return Err("This chat can't change another organization's settings.".into());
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
                    return Err(
                        "Only accounts linked to this chat's organization can be changed.".into(),
                    );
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
        let scope = store.set(key, value).map_err(|e| format!("{key}: {e}"))?;
        applied.push(scope);
    }
    let needs_approval = changes.iter().any(|(key, _)| {
        key == "remote.enabled" || account_key(key).is_some() || profile_key(key).is_some()
    });
    let mut rows = vec![];
    let mut show = String::from(language.text("Changed settings", "바꾼 설정"));
    let mut preview = Vec::new();
    let mut seen = Map::new();
    for (((key, _), old), scope) in changes.iter().zip(before).zip(applied) {
        let value = store.get(key)?;
        let name = label(key)?;
        let scope = scope.said(language);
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
            title: language
                .text("Change T2E settings", "티투이 설정 변경")
                .into(),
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
fn pack_action(ctx: &Context, args: &Value, value: &str) -> Result<Value> {
    let root = ProfileRoot(ctx.root.into());
    let language = Language::read(ctx.root);
    let status = packs::chat_status(&root)?;
    let show = if value == "cancel" {
        if status.job().is_none_or(|job| !job.running) {
            return Err(language
                .text(
                    "No language pack is being created.",
                    "만드는 중인 언어팩이 없어요.",
                )
                .into());
        }
        packs::chat_cancel(&root)?;
        language
            .text("Cancellation requested.", "취소를 요청했어요.")
            .to_owned()
    } else {
        let (action, key) = value.split_once(':').ok_or("Specify a language.")?;
        let (title, details) = if action == "create" {
            (
                language.text("Create language pack", "언어팩 만들기"),
                language.fill(
                    "Create the {name} language pack? This counts toward your light AI usage limit.",
                    "{name} 언어팩을 만들면 가벼움 등급 AI 사용량이 차감돼요.",
                    &[("name", &key)],
                ),
            )
        } else {
            let name = status
                .name(key)
                .filter(|_| !matches!(key, "en" | "ko"))
                .ok_or("Choose an installed language pack.")?;
            (
                language.text("Delete language pack", "언어팩 지우기"),
                language.fill(
                    "Delete the {name} language pack ({code})?",
                    "{name} 언어팩({code})을 지울까요?",
                    &[("name", &name), ("code", &key)],
                ),
            )
        };
        let call = json!({"language":value}).to_string();
        if let Some(ask) = approval::granted(
            ctx,
            args,
            approval::Ask {
                tool: "settings",
                call: &call,
                title: title.into(),
                details,
                operation: "update",
            },
        )? {
            return Ok(ask);
        }
        if action == "create" {
            let name = packs::chat_create(&root, key)?;
            language.fill(
                "Started creating the {name} language pack.",
                "{name} 언어팩을 만들기 시작했어요.",
                &[("name", &name)],
            )
        } else {
            packs::chat_delete(&root, key)?;
            Language::read(ctx.root).fill(
                "Deleted the {code} language pack.",
                "{code} 언어팩을 지웠어요.",
                &[("code", &key)],
            )
        }
    };
    let current = packs::chat_status(&root)?;
    Ok(json!({"show":show,"values":{"language":current.active_code()},"job":current.job()}))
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
