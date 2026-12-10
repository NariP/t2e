use super::Result;
use crate::{onboarding::RunnerId, runner_rpc::Client};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    process::Command,
    time::Duration,
};

pub fn models(runner: RunnerId, mut cmd: Command) -> Result<Vec<Value>> {
    let timeout = Duration::from_secs(20);
    match runner {
        RunnerId::Claude => {
            let init = super::quota::claude_control(cmd, true)?;
            let values = init["models"]
                .as_array()
                .ok_or("Claude Code did not return a model catalogue.")?;
            Ok(values.iter().filter_map(|v| Some(json!({"id":v["value"].as_str()?,"name":v["displayName"].as_str().or(v["value"].as_str()),"description":v["description"].as_str().unwrap_or_default(),"efforts":v["supportedEffortLevels"].as_array().cloned().unwrap_or_default()}))).collect())
        }
        RunnerId::Codex => {
            let mut client = Client::codex(cmd, timeout)?;
            let mut result = vec![];
            let mut cursors = HashSet::new();
            let mut cursor = Value::Null;
            loop {
                let page = client.request(
                    "model/list",
                    json!({"limit":100,"includeHidden":false,"cursor":cursor}),
                    |_| Ok(()),
                )?;
                for model in page["data"]
                    .as_array()
                    .ok_or("Codex model list is missing")?
                {
                    let Some(id) = model["model"].as_str().or(model["id"].as_str()) else {
                        continue;
                    };
                    let efforts: Vec<_> = model["supportedReasoningEfforts"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|x| x["reasoningEffort"].as_str())
                        .collect();
                    result.push(json!({"id":id,"name":model["displayName"].as_str().unwrap_or(id),"description":model["description"].as_str().unwrap_or_default(),"efforts":efforts}));
                }
                let Some(next) = page["nextCursor"].as_str().filter(|s| !s.is_empty()) else {
                    break;
                };
                if !cursors.insert(next.to_owned()) || cursors.len() > 100 {
                    return Err("Invalid Codex catalogue pagination".into());
                }
                cursor = json!(next);
            }
            Ok(result)
        }
        RunnerId::Gemini => {
            let lines = crate::runner_rpc::status_text(cmd.arg("models"), false, timeout)?;
            let mut result: BTreeMap<String, (String, Vec<String>)> = BTreeMap::new();
            for line in lines.lines() {
                let Some((slug, name)) = line.split_once('\t') else {
                    continue;
                };
                let slug = slug.trim();
                let name = name.trim();
                if slug.is_empty() || slug.contains(char::is_whitespace) || name.is_empty() {
                    continue;
                }
                let (family, effort) = slug
                    .rsplit_once('-')
                    .filter(|(_, level)| {
                        matches!(*level, "low" | "medium" | "high" | "xhigh" | "max")
                    })
                    .map_or((slug, None), |(family, level)| (family, Some(level)));
                let row = result.entry(family.into()).or_insert_with(|| {
                    (
                        if effort.is_some() {
                            name.rsplit_once(" (").map_or(name, |(n, _)| n)
                        } else {
                            name
                        }
                        .into(),
                        vec![],
                    )
                });
                if let Some(level) = effort {
                    if !row.1.iter().any(|e| e == level) {
                        row.1.push(level.into());
                    }
                }
            }
            Ok(result.into_iter().map(|(id,(name,efforts))|json!({"id":id,"name":name,"description":"","efforts":efforts})).collect())
        }
    }
}
#[tauri::command]
pub async fn model_catalog(provider: RunnerId) -> Result<Vec<Value>> {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("개발 프로필에서는 개인 실행기 조회가 비활성화돼요.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        models(provider, Command::new(provider.executable()?))
    })
    .await
    .map_err(|e| e.to_string())?
}
