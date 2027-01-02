use super::Applied;
use crate::language::words;
use crate::language::Language;
use serde_json::{json, Value};

type Result<T> = std::result::Result<T, String>;
const TIERS: [&str; 5] = ["lead", "design", "review", "build", "light"];
const DEFAULT: &str = "default";
const KOREAN_DEFAULT_NAME: &str = "기본";
pub(super) const HOW: &str = "set a cell with tier-preset.<name>.<lead|design|review|build|light>.<claude|codex|gemini>.<model|effort> or a row's preferred AI with tier-preset.<name>.<tier>.preferred (an unknown name copies the default preset into a new one) | delete on tier-preset.<name>";

fn default_name(language: Language) -> &'static str {
    language.text("Default", "기본")
}

pub(super) enum Key<'a> {
    Names,
    Bot(&'a str),
    Whole(&'a str),
    Preferred {
        name: &'a str,
        tier: &'a str,
    },
    Cell {
        name: &'a str,
        tier: &'a str,
        runner: &'a str,
        field: &'a str,
    },
}

pub(super) fn parse(key: &str) -> Option<Key<'_>> {
    if key == "tier-preset" {
        return Some(Key::Names);
    }
    if let Some(id) = key
        .strip_prefix("bot.")
        .and_then(|rest| rest.strip_suffix(".tier-preset"))
    {
        return (!id.is_empty()).then_some(Key::Bot(id));
    }
    let parts: Vec<&str> = key.strip_prefix("tier-preset.")?.split('.').collect();
    match parts.as_slice() {
        [name] if !name.trim().is_empty() => Some(Key::Whole(name)),
        [name, tier, "preferred"] if !name.trim().is_empty() && TIERS.contains(tier) => {
            Some(Key::Preferred { name, tier })
        }
        [name, tier, runner, field]
            if !name.trim().is_empty()
                && TIERS.contains(tier)
                && runner.parse::<crate::onboarding::RunnerId>().is_ok()
                && matches!(*field, "model" | "effort") =>
        {
            Some(Key::Cell {
                name,
                tier,
                runner,
                field,
            })
        }
        _ => None,
    }
}

fn saved(p: &Value) -> &[Value] {
    p["tierPresets"].as_array().map_or(&[], Vec::as_slice)
}
fn is_default(name: &str) -> bool {
    let name = name.trim();
    name.is_empty() || name.eq_ignore_ascii_case(DEFAULT) || name == KOREAN_DEFAULT_NAME
}
fn find<'a>(p: &'a Value, name: &str) -> Option<&'a Value> {
    let name = name.trim();
    saved(p).iter().find(|preset| {
        preset["id"] == name
            || preset["name"]
                .as_str()
                .is_some_and(|saved| saved.eq_ignore_ascii_case(name))
    })
}
fn name_of(p: &Value, bot: &str, language: Language) -> String {
    let id = p["botTierPresets"][bot].as_str().unwrap_or(DEFAULT);
    saved(p)
        .iter()
        .find(|preset| preset["id"] == id)
        .and_then(|preset| preset["name"].as_str())
        .unwrap_or(default_name(language))
        .to_owned()
}
fn text(value: &Value) -> String {
    match value.as_str().unwrap_or("") {
        "" => DEFAULT.into(),
        v => v.into(),
    }
}

pub(super) fn label(key: &Key, bots: &[(String, String)], language: Language) -> String {
    match key {
        Key::Names => language.text("Tier table preset", "등급표 프리셋").into(),
        Key::Bot(id) => {
            let name = bots.iter().find(|(bot, _)| bot == id).map(|(_, name)| name);
            let name = name.map_or(*id, String::as_str);
            language.fill(
                "{name} bot tier table preset",
                "{name} 봇 등급표 프리셋",
                &[("name", &name)],
            )
        }
        Key::Whole(name) => {
            let name = name.trim();
            language.fill(
                "Tier table preset ({name})",
                "등급표 프리셋 ({name})",
                &[("name", &name)],
            )
        }
        Key::Preferred { name, tier } => {
            let name = name.trim();
            language.fill(
                "{name} preset {tier} tier preferred AI",
                "{name} 프리셋 {tier} 등급 우선 AI",
                &[("name", &name), ("tier", &tier)],
            )
        }
        Key::Cell {
            name,
            tier,
            runner,
            field,
        } => {
            let name = name.trim();
            language.fill(
                "{name} preset {tier} tier {runner} {field}",
                "{name} 프리셋 {tier} 등급 {runner} {field}",
                &[
                    ("name", &name),
                    ("tier", &tier),
                    ("runner", &runner),
                    ("field", &field),
                ],
            )
        }
    }
}

pub(super) fn get(p: &Value, key: &Key, bots: &[(String, String)], language: Language) -> String {
    match key {
        Key::Names => std::iter::once(default_name(language))
            .chain(saved(p).iter().filter_map(|preset| preset["name"].as_str()))
            .collect::<Vec<_>>()
            .join(", "),
        Key::Bot(id) => name_of(p, id, language),
        Key::Whole(name) => {
            let Some(preset) = find(p, name) else {
                return language.text("none", "없음").into();
            };
            let users: Vec<&str> = bots
                .iter()
                .filter(|(bot, _)| p["botTierPresets"][bot.as_str()] == preset["id"])
                .map(|(_, name)| name.as_str())
                .collect();
            match users.is_empty() {
                true => language.text("No bots use it", "쓰는 봇 없음").into(),
                false => users.join(", "),
            }
        }
        Key::Preferred { name, tier } => {
            let runners = match find(p, name) {
                Some(preset) => &preset["tierRunners"],
                None => &p["tierRunners"],
            };
            super::preferred_text(&runners[*tier], language)
        }
        Key::Cell {
            name,
            tier,
            runner,
            field,
        } => {
            let table = match find(p, name) {
                Some(preset) => &preset["tiers"],
                None => &p["tiers"],
            };
            text(&table[*tier][*runner][*field])
        }
    }
}

fn assign(p: &mut Value, bot: &str, raw: &str) -> Result<Applied> {
    if !p["botTierPresets"].is_object() {
        p["botTierPresets"] = json!({});
    }
    let chosen = match is_default(raw) {
        true => None,
        false => Some(
            find(p, raw)
                .map(|preset| preset["id"].clone())
                .ok_or_else(|| {
                    format!(
                        "Unknown preset. Use one of: {}",
                        get(p, &Key::Names, &[], Language::English)
                    )
                })?,
        ),
    };
    let assigned = p["botTierPresets"]
        .as_object_mut()
        .ok_or("Saved preferences are not readable.")?;
    match chosen {
        Some(id) => assigned.insert(bot.to_owned(), id),
        None => assigned.remove(bot),
    };
    Ok(Applied::NextReply)
}

fn remove(p: &mut Value, name: &str, raw: &str) -> Result<Applied> {
    if !words("preset_delete").contains(&raw) {
        return Err("To delete the preset, set it to delete. Change a cell with tier-preset.<name>.<tier>.<runner>.<model|effort>.".into());
    }
    let id = find(p, name)
        .map(|preset| preset["id"].clone())
        .ok_or("Preset not found.")?;
    if let Some(presets) = p["tierPresets"].as_array_mut() {
        presets.retain(|preset| preset["id"] != id);
    }
    if let Some(assigned) = p["botTierPresets"].as_object_mut() {
        assigned.retain(|_, preset| *preset != id);
    }
    Ok(Applied::PresetRemoved)
}

fn ensure(p: &mut Value, name: &str) -> Result<usize> {
    let name = name.trim();
    if is_default(name) {
        return Err(
            "Change the default preset with tier.<tier>.<runner>.<model|effort> or tier.<tier>.preferred.".into(),
        );
    }
    if let Some(found) = find(p, name).map(|preset| preset["id"].clone()) {
        let at = saved(p).iter().position(|preset| preset["id"] == found);
        return at.ok_or_else(|| "Preset not found.".into());
    }
    if name.chars().count() > 40 {
        return Err("Use a preset name of 40 characters or fewer.".into());
    }
    let copy = json!({
        "id": uuid::Uuid::new_v4().to_string(),
        "name": name,
        "tiers": if p["tiers"].is_object() { p["tiers"].clone() } else { json!({}) },
        "tierRunners": if p["tierRunners"].is_object() { p["tierRunners"].clone() } else { json!({}) },
    });
    if !p["tierPresets"].is_array() {
        p["tierPresets"] = json!([]);
    }
    let presets = p["tierPresets"]
        .as_array_mut()
        .ok_or("Saved preferences are not readable.")?;
    presets.push(copy);
    Ok(presets.len() - 1)
}

pub(super) fn set(p: &mut Value, key: &Key, raw: &str, efforts: &[&str]) -> Result<Applied> {
    match key {
        Key::Names => Err(HOW.into()),
        Key::Bot(id) => assign(p, id, raw),
        Key::Whole(name) => remove(p, name, raw),
        Key::Preferred { name, tier } => {
            let at = ensure(p, name)?;
            super::set_preferred(&mut p["tierPresets"][at]["tierRunners"], tier, raw)?;
            Ok(Applied::NextReply)
        }
        Key::Cell {
            name,
            tier,
            runner,
            field,
        } => {
            let value = if words("setting_auto").contains(&raw) {
                ""
            } else {
                raw
            };
            if *field == "effort" && !efforts.contains(&value) {
                return Err(
                    "Use an effort of default, none, minimal, low, medium, high, xhigh, max or ultra."
                        .into(),
                );
            }
            let is_model_id = value.len() <= 128
                && value
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '-'));
            if *field == "model" && !is_model_id {
                return Err("Check the model ID.".into());
            }
            let at = ensure(p, name)?;
            let cell = &mut p["tierPresets"][at]["tiers"][*tier][*runner];
            if !cell.is_object() {
                *cell = json!({"model":"","effort":""});
            }
            cell[*field] = json!(value);
            Ok(Applied::NextReply)
        }
    }
}
