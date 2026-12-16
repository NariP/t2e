use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::OnceLock};

#[derive(Clone, Default, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenBreakdown {
    pub input: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub cache_write_hour: u64,
    pub output: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Table {
    checked_date: String,
    models: HashMap<String, Model>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    #[serde(flatten)]
    rates: Rates,
    long_context: Option<LongContext>,
    tier_above: Option<Tier>,
    max_input: Option<u64>,
    #[serde(default)]
    reject_cache_write: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rates {
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write: f64,
    cache_write_hour: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LongContext {
    threshold: u64,
    input_multiplier: f64,
    output_multiplier: f64,
}

#[derive(Deserialize)]
struct Tier {
    threshold: u64,
    #[serde(flatten)]
    rates: Rates,
}

fn table() -> &'static Table {
    static TABLE: OnceLock<Table> = OnceLock::new();
    TABLE.get_or_init(|| {
        serde_json::from_str(include_str!("pricing.json")).expect("invalid pricing table")
    })
}

pub(crate) fn checked_date() -> &'static str {
    &table().checked_date
}

pub(super) fn is_long_context(model: &str, input: u64) -> bool {
    table()
        .models
        .get(model)
        .and_then(|m| m.long_context.as_ref())
        .is_some_and(|rule| input >= rule.threshold)
}

pub(crate) fn calculate(model: &str, tokens: &TokenBreakdown, long_context: bool) -> Option<f64> {
    let entry = table().models.get(model)?;
    let total_input = tokens
        .input
        .saturating_add(tokens.cache_read)
        .saturating_add(tokens.cache_write)
        .saturating_add(tokens.cache_write_hour);
    if entry.max_input.is_some_and(|limit| total_input > limit)
        || (entry.reject_cache_write && (tokens.cache_write > 0 || tokens.cache_write_hour > 0))
    {
        return None;
    }
    let rates = entry
        .tier_above
        .as_ref()
        .filter(|tier| total_input > tier.threshold)
        .map_or(&entry.rates, |tier| &tier.rates);
    let (input_factor, output_factor) = entry
        .long_context
        .as_ref()
        .filter(|rule| long_context || total_input >= rule.threshold)
        .map_or((1., 1.), |rule| {
            (rule.input_multiplier, rule.output_multiplier)
        });
    let input = tokens.input as f64 * rates.input
        + tokens.cache_read as f64 * rates.cache_read
        + tokens.cache_write as f64 * rates.cache_write
        + tokens.cache_write_hour as f64 * rates.cache_write_hour;
    Some((input * input_factor + tokens.output as f64 * rates.output * output_factor) / 1_000_000.)
}
