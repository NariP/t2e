use super::{err, limit_profile, open, report, Result};
use crate::{onboarding::RunnerId, profile::ProfileRoot, runner_rpc::Client};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{path::Path, process::Command, time::Duration};
fn save(
    db: &Connection,
    provider: &str,
    profile_id: &str,
    name: &str,
    window: &Value,
    at: i64,
) -> Result<usize> {
    let (Some(used), Some(reset)) = (window["usedPercent"].as_f64(), window["resetsAt"].as_i64())
    else {
        return Ok(0);
    };
    if !(0.0..=100.).contains(&used) || reset <= 0 || name.len() > 64 {
        return Ok(0);
    }
    limit_profile(db, provider, profile_id, name, used, reset, at)?;
    Ok(1)
}
pub(crate) fn codex(db: &Connection, profile_id: &str, data: &Value, at: i64) -> Result<usize> {
    let mut total = 0;
    let groups = data["rateLimitsByLimitId"].as_object();
    if let Some(items) = groups.filter(|items| !items.is_empty()) {
        for (id, snapshot) in items {
            if id.len() > 48
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
            {
                continue;
            }
            for window in ["primary", "secondary"] {
                total += save(
                    db,
                    "codex",
                    profile_id,
                    &format!("{id}/{window}"),
                    &snapshot[window],
                    at,
                )?;
            }
        }
    } else {
        for window in ["primary", "secondary"] {
            total += save(
                db,
                "codex",
                profile_id,
                window,
                &data["rateLimits"][window],
                at,
            )?;
        }
    }
    Ok(total)
}
pub(crate) fn claude_quota(
    db: &Connection,
    profile_id: &str,
    raw: &Value,
    at: i64,
) -> Result<usize> {
    if raw["rate_limits_available"] != true {
        return Ok(0);
    }
    let window = |label: &str, w: &Value| -> Result<usize> {
        let Some(at_reset) = w["resets_at"]
            .as_str()
            .and_then(|v| chrono::DateTime::parse_from_rfc3339(v).ok())
        else {
            return Ok(0);
        };
        save(
            db,
            "claude",
            profile_id,
            label,
            &json!({"usedPercent":w["utilization"],"resetsAt":at_reset.timestamp()}),
            at,
        )
    };
    let mut total = 0;
    for name in [
        "five_hour",
        "seven_day",
        "seven_day_opus",
        "seven_day_sonnet",
        "seven_day_oauth_apps",
    ] {
        total += window(name, &raw["rate_limits"][name])?;
    }
    if let Some(models) = raw["rate_limits"]["model_scoped"].as_array() {
        for model in models {
            if let Some(name) = model["display_name"].as_str().filter(|s| {
                !s.is_empty()
                    && s.len() <= 40
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b" ._-".contains(&b))
            }) {
                total += window(name, model)?;
            }
        }
    }
    Ok(total)
}
pub(crate) fn claude_control(mut cmd: Command, initialize_only: bool) -> Result<Value> {
    cmd.args([
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--tools",
        "",
        "--setting-sources",
        "",
        "--settings",
        r#"{"disableAllHooks":true}"#,
    ]);
    let mut ctl = Client::start(cmd, Duration::from_secs(20))?;
    let mut request = |req: Value| -> Result<Value> {
        let id = uuid::Uuid::new_v4().to_string();
        ctl.write(&json!({"type":"control_request","request_id":id,"request":req}))?;
        loop {
            let v = ctl.event()?;
            if v["type"] == "control_request" {
                return Err(
                    "Claude requested an interactive action while reading subscription usage."
                        .into(),
                );
            }
            if v["type"] == "control_response" && v["response"]["request_id"] == id {
                if v["response"]["subtype"] != "success" {
                    return Err(
                        "This Claude Code version did not provide subscription usage.".into(),
                    );
                }
                return Ok(v["response"]["response"].clone());
            }
        }
    };
    let info = request(json!({"subtype":"initialize","hooks":{},"sdkMcpServers":[]}))?;
    if initialize_only {
        return Ok(info);
    }
    request(json!({"subtype":"get_usage","skip_behaviors":true}))
}
pub(crate) fn gemini(db: &Connection, profile_id: &str, raw: &str, at: i64) -> Result<usize> {
    let mut total = 0;
    for row in raw.lines() {
        let cells: Vec<_> = row.split('\t').map(str::trim).collect();
        if cells.len() != 4 {
            continue;
        }
        let group = cells[0];
        if group.is_empty()
            || group.len() > 42
            || !group
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b" ._-".contains(&b))
        {
            continue;
        }
        let label = cells[1].to_lowercase();
        let window = if label.contains("week") {
            "weekly"
        } else if label.contains("five hour") || label.contains("5h") || label.contains("5 h") {
            "five-hour"
        } else {
            continue;
        };
        let Some(remaining) = cells[2]
            .strip_suffix('%')
            .and_then(|n| n.parse::<f64>().ok())
        else {
            continue;
        };
        let Ok(reset) = chrono::DateTime::parse_from_rfc3339(cells[3]) else {
            continue;
        };
        total += save(
            db,
            "gemini",
            profile_id,
            &format!("{group}/{window}"),
            &json!({"usedPercent":100.-remaining,"resetsAt":reset.timestamp()}),
            at,
        )?;
    }
    Ok(total)
}
pub fn refresh(root: &Path, runner: RunnerId, mut cmd: Command, at: i64) -> Result<Value> {
    let adapter = runner.adapter();
    let provider = adapter.name();
    let profile = crate::onboarding::profiles::active_profile(root, runner)?;
    let real_home = crate::onboarding::profiles::personal_home();
    let auth = adapter.auth();
    auth.prepare_profile_dir(&profile.dir, real_home.as_deref())?;
    auth.apply_profile_env(&mut cmd, &profile.dir, real_home.as_deref());
    let output = adapter.read_quota(cmd)?;
    let mut db = open(root)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute(
        "DELETE FROM usage_limits WHERE provider=? AND profile_id=? AND seen<=?",
        rusqlite::params![provider, profile.id, at],
    )
    .map_err(err)?;
    let count = adapter.save_quota(&tx, &profile.id, &output, at)?;
    if count == 0 {
        return Err("No subscription window and reset time were returned.".into());
    }
    tx.commit().map_err(err)?;
    let mut result = report(&db, at)?;
    let mut groups = serde_json::Map::new();
    for row in result["limits"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["provider"] == provider && r["profileId"] == profile.id)
    {
        let name = row["bucket"].as_str().ok_or("Missing usage window")?;
        let (group, slot, duration) = adapter.quota_window(name, &output)?;
        groups
            .entry(group)
            .or_insert_with(|| json!({"limitName":group}))[slot] = json!({"usedPercent":row["used"],"resetsAt":row["resetsAt"],"windowDurationMins":duration});
    }
    result["subscription"] = json!({
        "profileId": profile.id,
        "profileLabel": profile.label,
        "accountHint": profile.account_hint,
        "rateLimitsByLimitId": groups
    });
    Ok(result)
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct UsageTotal {
    provider: String,
    model: String,
    source: String,
    tokens: i64,
    usd: Option<f64>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UsageLimit {
    provider: String,
    profile_id: String,
    bucket: String,
    used: f64,
    resets_at: i64,
    seen: i64,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UsageWindow {
    used_percent: f64,
    resets_at: i64,
    window_duration_mins: Option<i64>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct UsageGroup {
    limit_name: String,
    #[serde(flatten)]
    windows: std::collections::BTreeMap<String, UsageWindow>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SubscriptionQuota {
    profile_id: String,
    profile_label: String,
    account_hint: String,
    rate_limits_by_limit_id: std::collections::BTreeMap<String, UsageGroup>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct UsageQuota {
    since: i64,
    through: i64,
    rows: Vec<UsageTotal>,
    limits: Vec<UsageLimit>,
    insights: Value,
    subscription: SubscriptionQuota,
}

#[tauri::command]
pub async fn usage_refresh_quota(
    root: tauri::State<'_, ProfileRoot>,
    runner: RunnerId,
) -> Result<UsageQuota> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() || crate::dev::isolated() {
        return Err("Personal quota lookup is disabled in isolated profiles.".into());
    }
    let path = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || {
        refresh(
            &path,
            runner,
            Command::new(runner.executable()?),
            crate::clock::moment().timestamp(),
        )
    })
    .await
    .map_err(err)??;
    serde_json::from_value(value).map_err(err)
}
