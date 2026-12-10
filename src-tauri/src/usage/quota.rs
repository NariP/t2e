use super::{err, limit, open, report, Result};
use crate::{onboarding::RunnerId, profile::ProfileRoot, runner_rpc::Client};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{path::Path, process::Command, time::Duration};
fn save(db: &Connection, provider: &str, name: &str, window: &Value, at: i64) -> Result<usize> {
    let (Some(used), Some(reset)) = (window["usedPercent"].as_f64(), window["resetsAt"].as_i64())
    else {
        return Ok(0);
    };
    if !(0.0..=100.).contains(&used) || reset <= 0 || name.len() > 64 {
        return Ok(0);
    }
    limit(db, provider, name, used, reset, at)?;
    Ok(1)
}
fn codex(db: &Connection, data: &Value, at: i64) -> Result<usize> {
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
                    &format!("{id}/{window}"),
                    &snapshot[window],
                    at,
                )?;
            }
        }
    } else {
        for window in ["primary", "secondary"] {
            total += save(db, "codex", window, &data["rateLimits"][window], at)?;
        }
    }
    Ok(total)
}
fn claude_quota(db: &Connection, raw: &Value, at: i64) -> Result<usize> {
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
pub(super) fn claude_control(mut cmd: Command, initialize_only: bool) -> Result<Value> {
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
fn gemini(db: &Connection, raw: &str, at: i64) -> Result<usize> {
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
            &format!("{group}/{window}"),
            &json!({"usedPercent":100.-remaining,"resetsAt":reset.timestamp()}),
            at,
        )?;
    }
    Ok(total)
}
pub fn refresh(root: &Path, runner: RunnerId, mut cmd: Command, at: i64) -> Result<Value> {
    let (provider, output) = match runner {
        RunnerId::Codex => {
            let mut c = Client::codex(cmd, Duration::from_secs(20))?;
            (
                "codex",
                c.request("account/rateLimits/read", json!({}), |_| Ok(()))?,
            )
        }
        RunnerId::Claude => ("claude", claude_control(cmd, false)?),
        RunnerId::Gemini => (
            "gemini",
            Value::String(crate::runner_rpc::status_text(
                cmd.arg("usage"),
                false,
                Duration::from_secs(20),
            )?),
        ),
    };
    let mut db = open(root)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute(
        "DELETE FROM usage_limits WHERE provider=? AND seen<=?",
        rusqlite::params![provider, at],
    )
    .map_err(err)?;
    let count = match runner {
        RunnerId::Codex => codex(&tx, &output, at)?,
        RunnerId::Claude => claude_quota(&tx, &output, at)?,
        RunnerId::Gemini => gemini(&tx, output.as_str().unwrap_or(""), at)?,
    };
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
        .filter(|r| r["provider"] == provider)
    {
        let name = row["bucket"].as_str().ok_or("Missing usage window")?;
        let (group, slot, duration) = match runner {
            RunnerId::Codex => {
                let (group, slot) = name.rsplit_once('/').unwrap_or((provider, name));
                let snapshots = &output["rateLimitsByLimitId"];
                let snapshot = snapshots.get(group).unwrap_or(&output["rateLimits"]);
                (group, slot, snapshot[slot]["windowDurationMins"].as_i64())
            }
            RunnerId::Claude => (
                if matches!(name, "five_hour" | "seven_day") {
                    provider
                } else {
                    name
                },
                if name == "seven_day" {
                    "secondary"
                } else {
                    "primary"
                },
                if name == "five_hour" {
                    Some(300)
                } else if name.starts_with("seven_day") {
                    Some(10080)
                } else {
                    None
                },
            ),
            RunnerId::Gemini => {
                let (group, frequency) = name
                    .rsplit_once('/')
                    .ok_or("Missing Gemini usage frequency")?;
                (
                    group,
                    if frequency == "weekly" {
                        "secondary"
                    } else {
                        "primary"
                    },
                    Some(if frequency == "weekly" { 10080 } else { 300 }),
                )
            }
        };
        groups
            .entry(group)
            .or_insert_with(|| json!({"limitName":group}))[slot] = json!({"usedPercent":row["used"],"resetsAt":row["resetsAt"],"windowDurationMins":duration});
    }
    result["subscription"] = json!({"rateLimitsByLimitId":groups});
    Ok(result)
}
#[tauri::command]
pub async fn usage_refresh_quota(
    root: tauri::State<'_, ProfileRoot>,
    runner: RunnerId,
) -> Result<Value> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() || crate::dev::isolated() {
        return Err("Personal quota lookup is disabled in isolated profiles.".into());
    }
    let path = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        refresh(
            &path,
            runner,
            Command::new(runner.executable()?),
            chrono::Utc::now().timestamp(),
        )
    })
    .await
    .map_err(err)?
}
