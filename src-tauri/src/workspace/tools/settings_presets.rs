use serde_json::{json, Value};

type Result<T> = std::result::Result<T, String>;
const TIERS: [&str; 5] = ["lead", "design", "review", "build", "light"];
const RUNNERS: [&str; 3] = ["claude", "codex", "gemini"];
const DEFAULT: &str = "default";
const DEFAULT_NAME: &str = "기본";
pub(super) const APPLIED: &str = "다음 답과 새로 맡기는 일부터 반영";
pub(super) const HOW: &str = "tier-preset.<이름>.<lead|design|review|build|light>.<claude|codex|gemini>.<model|effort> 로 칸 변경 (없는 이름은 기본을 복사해 새로 만듦) | tier-preset.<이름> 에 delete";

pub(super) enum Key<'a> {
    Names,
    Bot(&'a str),
    Whole(&'a str),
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
        [name, tier, runner, field]
            if !name.trim().is_empty()
                && TIERS.contains(tier)
                && RUNNERS.contains(runner)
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
    name.is_empty() || name.eq_ignore_ascii_case(DEFAULT) || name == DEFAULT_NAME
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
fn name_of(p: &Value, bot: &str) -> String {
    let id = p["botTierPresets"][bot].as_str().unwrap_or(DEFAULT);
    saved(p)
        .iter()
        .find(|preset| preset["id"] == id)
        .and_then(|preset| preset["name"].as_str())
        .unwrap_or(DEFAULT_NAME)
        .to_owned()
}
fn text(value: &Value) -> String {
    match value.as_str().unwrap_or("") {
        "" => DEFAULT.into(),
        v => v.into(),
    }
}

pub(super) fn label(key: &Key, bots: &[(String, String)]) -> String {
    match key {
        Key::Names => "등급표 프리셋".into(),
        Key::Bot(id) => {
            let name = bots.iter().find(|(bot, _)| bot == id).map(|(_, name)| name);
            format!("{} 봇 등급표 프리셋", name.map_or(*id, String::as_str))
        }
        Key::Whole(name) => format!("등급표 프리셋 ({})", name.trim()),
        Key::Cell {
            name,
            tier,
            runner,
            field,
        } => format!("{} 프리셋 {tier} 등급 {runner} {field}", name.trim()),
    }
}

pub(super) fn get(p: &Value, key: &Key, bots: &[(String, String)]) -> String {
    match key {
        Key::Names => std::iter::once(DEFAULT_NAME)
            .chain(saved(p).iter().filter_map(|preset| preset["name"].as_str()))
            .collect::<Vec<_>>()
            .join(", "),
        Key::Bot(id) => name_of(p, id),
        Key::Whole(name) => {
            let Some(preset) = find(p, name) else {
                return "없음".into();
            };
            let users: Vec<&str> = bots
                .iter()
                .filter(|(bot, _)| p["botTierPresets"][bot.as_str()] == preset["id"])
                .map(|(_, name)| name.as_str())
                .collect();
            match users.is_empty() {
                true => "쓰는 봇 없음".into(),
                false => users.join(", "),
            }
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

fn assign(p: &mut Value, bot: &str, raw: &str) -> Result<&'static str> {
    if !p["botTierPresets"].is_object() {
        p["botTierPresets"] = json!({});
    }
    let chosen = match is_default(raw) {
        true => None,
        false => Some(
            find(p, raw)
                .map(|preset| preset["id"].clone())
                .ok_or_else(|| {
                    format!("프리셋 이름을 확인해 주세요: {}", get(p, &Key::Names, &[]))
                })?,
        ),
    };
    let assigned = p["botTierPresets"]
        .as_object_mut()
        .ok_or("설정을 확인해 주세요.")?;
    match chosen {
        Some(id) => assigned.insert(bot.to_owned(), id),
        None => assigned.remove(bot),
    };
    Ok(APPLIED)
}

fn remove(p: &mut Value, name: &str, raw: &str) -> Result<&'static str> {
    if !matches!(raw, "delete" | "삭제") {
        return Err("프리셋을 지우려면 delete 를 넣어 주세요. 칸은 tier-preset.<이름>.<등급>.<AI>.<model|effort> 로 바꿔요.".into());
    }
    let id = find(p, name)
        .map(|preset| preset["id"].clone())
        .ok_or("프리셋을 찾을 수 없어요.")?;
    if let Some(presets) = p["tierPresets"].as_array_mut() {
        presets.retain(|preset| preset["id"] != id);
    }
    if let Some(assigned) = p["botTierPresets"].as_object_mut() {
        assigned.retain(|_, preset| *preset != id);
    }
    Ok("이 프리셋을 쓰던 봇은 기본 프리셋으로 돌아감")
}

fn ensure(p: &mut Value, name: &str) -> Result<usize> {
    let name = name.trim();
    if is_default(name) {
        return Err("기본 프리셋의 칸은 tier.<등급>.<AI>.<model|effort> 로 바꿔요.".into());
    }
    if let Some(found) = find(p, name).map(|preset| preset["id"].clone()) {
        let at = saved(p).iter().position(|preset| preset["id"] == found);
        return at.ok_or_else(|| "프리셋을 찾을 수 없어요.".into());
    }
    if name.chars().count() > 40 {
        return Err("프리셋 이름은 40자 이하로 알려 주세요.".into());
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
        .ok_or("설정을 확인해 주세요.")?;
    presets.push(copy);
    Ok(presets.len() - 1)
}

pub(super) fn set(p: &mut Value, key: &Key, raw: &str, efforts: &[&str]) -> Result<&'static str> {
    match key {
        Key::Names => Err(HOW.into()),
        Key::Bot(id) => assign(p, id, raw),
        Key::Whole(name) => remove(p, name, raw),
        Key::Cell {
            name,
            tier,
            runner,
            field,
        } => {
            let value = match raw {
                "default" | "자동" | "기본값" => "",
                other => other,
            };
            if *field == "effort" && !efforts.contains(&value) {
                return Err("에포트 값을 확인해 주세요.".into());
            }
            let is_model_id = value.len() <= 128
                && value
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '-'));
            if *field == "model" && !is_model_id {
                return Err("모델 ID를 확인해 주세요.".into());
            }
            let at = ensure(p, name)?;
            let cell = &mut p["tierPresets"][at]["tiers"][*tier][*runner];
            if !cell.is_object() {
                *cell = json!({"model":"","effort":""});
            }
            cell[*field] = json!(value);
            Ok(APPLIED)
        }
    }
}
