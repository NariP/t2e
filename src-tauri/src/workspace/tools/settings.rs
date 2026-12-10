use super::{error, Context, Result};
use crate::profile::ProfileRoot;
use serde_json::{json, Map, Value};

const RUNNERS: [(&str, &str); 3] = [
    ("claude", "Claude"),
    ("codex", "Codex"),
    ("gemini", "Gemini"),
];
const TIERS: [&str; 5] = ["lead", "design", "review", "build", "light"];
const EFFORTS: [&str; 9] = [
    "", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
];
const SCREEN: &str = "앱 화면에 바로 반영";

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
fn catalog(pet: bool) -> Vec<Item> {
    let mut items = vec![
        item("ui.theme", "테마", "light | dark"),
        item("sidebar.collapsed", "사이드바 접기", "on | off"),
        item("bot.motion", "봇 움직임", "on | off"),
        item(
            "history.days",
            "실행 기록 보관 일수",
            "0-3650 (0 = 계속 보관)",
        ),
        item("review.first", "첫 리뷰 실행기", "claude | codex"),
        item("review.second", "교차 리뷰 실행기", "claude | codex"),
    ];
    for (id, name) in RUNNERS {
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
        for (id, name) in RUNNERS {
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
        item("remote.restore", "원격 연결 자동 시작", "on | off"),
        item("sleep.during-work", "작업 중 잠자기 방지", "on | off"),
        item("sleep.window", "잠자기 방지 시간", "HH:MM-HH:MM | off"),
        item("jobs.stall-minutes", "멈춤 경고 (분)", "1-1440"),
    ]);
    if pet {
        items.push(item(
            "addon.pet.window",
            "티투이 펫 창 (데스크톱 펫 애드온)",
            "on | off",
        ));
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
        _ => match key.strip_prefix("my-agent.") {
            Some(rest) => rest.into(),
            None => key.to_lowercase(),
        },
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

struct Store<'a> {
    ctx: &'a Context<'a>,
    profile: ProfileRoot,
    preferences: Value,
    onboarding: Value,
    pet: bool,
    sleep: (bool, Option<(u16, u16)>),
    remote: Option<bool>,
    stall: Option<i64>,
    dirty: std::collections::BTreeSet<&'static str>,
}
impl<'a> Store<'a> {
    fn open(ctx: &'a Context<'a>) -> Result<Self> {
        let profile = ProfileRoot(ctx.root.to_path_buf());
        let preferences = merged(profile.read("preferences").map_err(error)?)?;
        let onboarding = profile
            .read("onboarding")
            .map_err(error)?
            .unwrap_or(json!({}));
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
            pet,
            sleep,
            remote: None,
            stall: None,
            dirty: Default::default(),
        })
    }
    fn get(&self, key: &str) -> Result<String> {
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
            "review.second" => if p["firstReviewer"] == "codex" {
                "claude"
            } else {
                "codex"
            }
            .into(),
            "debug.stalls" => on(p["debug"] == true),
            "privacy.enabled" => on(p["privacy"]["enabled"] == true),
            "privacy.organizations" => list_text(&p["privacy"]["organizations"]),
            "privacy.bots" => list_text(&p["privacy"]["bots"]),
            "privacy.shared" => on(p["privacy"]["shared"] != false),
            "language" => match self.onboarding["language"].as_str() {
                Some("ko") => "ko".into(),
                _ => "en".into(),
            },
            "addon.pet.window" => on(self.pet),
            "remote.restore" => on(match self.remote {
                Some(value) => value,
                None => crate::remote::restore_on_launch(self.ctx.db, None)?,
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
        let store = match key {
            "language" => "onboarding",
            "addon.pet.window" => "pet",
            "remote.restore" => "remote",
            "sleep.during-work" | "sleep.window" => "sleep",
            "jobs.stall-minutes" => "stall",
            _ => "preferences",
        };
        self.dirty.insert(store);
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
            "review.first" | "review.second" => {
                let first = match (key, raw) {
                    ("review.first", "claude" | "codex") => raw,
                    ("review.second", "claude") => "codex",
                    ("review.second", "codex") => "claude",
                    _ => return Err("claude 또는 codex로 알려 주세요.".into()),
                };
                p["firstReviewer"] = json!(first);
            }
            "debug.stalls" => p["debug"] = json!(truth(raw)?),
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
            "remote.restore" => {
                let enabled = truth(raw)?;
                if enabled && !crate::remote::restore_on_launch(self.ctx.db, None)? {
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
    fn save(&self) -> Result<()> {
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
                "pet" => crate::desktop_pet::save_window_preference(&self.profile, self.pet)?,
                "sleep" => {
                    crate::storage::sleep_preference(self.ctx.root, Some(self.sleep))?;
                }
                "remote" => {
                    crate::remote::restore_on_launch(self.ctx.db, self.remote)?;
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
pub(super) fn call(ctx: &Context, args: &Value) -> Result<Value> {
    let installed = crate::desktop_pet::require(&ProfileRoot(ctx.root.to_path_buf())).is_ok();
    let items = catalog(installed);
    let label = |key: &str| {
        items
            .iter()
            .find(|i| i.key == key)
            .map(|i| i.label.clone())
            .ok_or_else(|| {
                format!("Unknown setting: {key}. Call settings with {{}} to list every key.")
            })
    };
    let mut store = Store::open(ctx)?;
    let changes = requested(args);
    if changes.is_empty() {
        let only = args["key"].as_str().map(alias);
        let mut rows = vec![];
        let mut show = String::from("현재 설정");
        for i in items
            .iter()
            .filter(|i| only.as_deref().is_none_or(|k| k == i.key))
        {
            let value = store.get(&i.key)?;
            show.push_str(&format!("\n- {} ({}): {}", i.label, i.key, value));
            rows.push(json!({"key":i.key,"label":i.label,"value":value,"choices":i.choices}));
        }
        if rows.is_empty() {
            label(only.as_deref().unwrap_or(""))?;
        }
        return Ok(json!({"settings":rows,"show":show}));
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
    store.save()?;
    let mut rows = vec![];
    let mut show = String::from("바꾼 설정");
    let mut seen = Map::new();
    for (((key, _), old), scope) in changes.iter().zip(before).zip(applied) {
        let value = store.get(key)?;
        let name = label(key)?;
        show.push_str(&format!("\n- {name} ({key}): {old} → {value} · {scope}"));
        seen.insert(key.clone(), json!(value));
        rows.push(json!({"key":key,"label":name,"before":old,"value":value,"applied":scope}));
    }
    Ok(json!({"changed":rows,"values":seen,"show":show}))
}
#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
