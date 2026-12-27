use crate::onboarding::RunnerId;
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
#[cfg(test)]
#[path = "tiers_tests.rs"]
mod tests;
const ALIASES: [&str; 4] = ["default", "opus", "sonnet", "haiku"];
const KEEP: Duration = Duration::from_secs(6 * 3600);
const RETRY: Duration = Duration::from_secs(300);
type Cached = Option<(Instant, Vec<(String, String)>)>;
static CATALOG: Mutex<Cached> = Mutex::new(None);
fn families(runner: RunnerId) -> bool {
    runner.adapter().model_family_prefix().is_some()
}
pub(super) fn resolve(
    models: &[(String, String)],
    runner: RunnerId,
    family: &str,
) -> Option<String> {
    let family = family.trim().to_lowercase();
    if family.is_empty() {
        return None;
    }
    let Some(maker) = runner.adapter().model_family_prefix() else {
        return Some(family);
    };
    if ALIASES.contains(&family.as_str()) {
        return Some(family);
    }
    if models.iter().any(|(id, _)| *id == family) {
        return Some(family);
    }
    let prefix = format!("{maker}-{family}-");
    let named = format!("{family} ");
    models
        .iter()
        .find(|(id, name)| id.starts_with(&prefix) || name.to_lowercase().starts_with(&named))
        .map(|(id, _)| id.clone())
}
pub(super) fn pick(
    models: &[(String, String)],
    runner: RunnerId,
    family: &str,
    fallback: Option<&str>,
) -> Option<String> {
    resolve(models, runner, family).or_else(|| fallback.and_then(|f| resolve(models, runner, f)))
}
pub(super) fn needs_catalog(runner: RunnerId, family: &str, fallback: Option<&str>) -> bool {
    let needs = |f: &str| {
        let f = f.trim().to_lowercase();
        !f.is_empty() && !ALIASES.contains(&f.as_str())
    };
    families(runner) && (needs(family) || fallback.is_some_and(needs))
}
pub(super) fn catalog(runner: RunnerId) -> Vec<(String, String)> {
    if cfg!(test) || !families(runner) {
        return vec![];
    }
    if let Ok(guard) = CATALOG.lock() {
        if let Some((at, list)) = guard.as_ref() {
            if at.elapsed() < if list.is_empty() { RETRY } else { KEEP } {
                return list.clone();
            }
        }
    }
    let list: Vec<(String, String)> = runner
        .executable()
        .ok()
        .and_then(|program| {
            crate::usage::catalog::models(runner, std::process::Command::new(program)).ok()
        })
        .unwrap_or_default()
        .iter()
        .filter_map(|m| {
            Some((
                m["id"].as_str()?.to_owned(),
                m["name"].as_str().unwrap_or("").to_owned(),
            ))
        })
        .collect();
    if let Ok(mut guard) = CATALOG.lock() {
        *guard = Some((Instant::now(), list.clone()));
    }
    list
}
pub(crate) fn table(preferences: &serde_json::Value, preset: Option<&str>) -> serde_json::Value {
    let presets = preferences["tierPresets"].as_array();
    let named = preset.and_then(|id| presets?.iter().find(|saved| saved["id"] == id));
    match named {
        Some(saved) => {
            serde_json::json!({"tiers":saved["tiers"],"tierRunners":saved["tierRunners"]})
        }
        None => preferences.clone(),
    }
}
pub(crate) fn assigned(preferences: &serde_json::Value, bot: &str) -> Option<String> {
    let id = preferences["botTierPresets"][bot].as_str()?;
    let presets = preferences["tierPresets"].as_array()?;
    presets
        .iter()
        .any(|saved| saved["id"] == id)
        .then(|| id.to_owned())
}

pub(crate) fn defaults() -> serde_json::Value {
    let mut table = serde_json::json!({});
    for id in RunnerId::ALL {
        for (tier, cell) in id.definition().tiers.as_object().unwrap() {
            table[tier][id.name()] = cell.clone();
        }
    }
    table
}
