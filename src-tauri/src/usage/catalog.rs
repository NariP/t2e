use super::Result;
use crate::{onboarding::RunnerId, runner_rpc::Client};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    process::Command,
    time::Duration,
};

const TIMEOUT: Duration = Duration::from_secs(20);
pub fn models(runner: RunnerId, cmd: Command) -> Result<Vec<Value>> {
    runner.adapter().models(cmd)
}
pub(crate) fn claude(cmd: Command) -> Result<Vec<Value>> {
    let init = super::quota::claude_control(cmd, true)?;
    let values = init["models"]
        .as_array()
        .ok_or("Claude Code did not return a model catalogue.")?;
    Ok(values.iter().filter_map(|v| Some(json!({"id":v["value"].as_str()?,"name":v["displayName"].as_str().or(v["value"].as_str()),"description":v["description"].as_str().unwrap_or_default(),"efforts":v["supportedEffortLevels"].as_array().cloned().unwrap_or_default()}))).collect())
}
pub(crate) fn codex(cmd: Command) -> Result<Vec<Value>> {
    let mut client = Client::codex(cmd, TIMEOUT)?;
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
pub(crate) fn gemini(mut cmd: Command) -> Result<Vec<Value>> {
    let lines = crate::runner_rpc::status_text(cmd.arg("models"), false, TIMEOUT)?;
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
            .filter(|(_, level)| matches!(*level, "low" | "medium" | "high" | "xhigh" | "max"))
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
    Ok(result
        .into_iter()
        .map(
            |(id, (name, efforts))| json!({"id":id,"name":name,"description":"","efforts":efforts}),
        )
        .collect())
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct RunnerModel {
    id: String,
    name: String,
    description: String,
    efforts: Vec<Value>,
}

#[tauri::command]
pub async fn model_catalog(
    root: tauri::State<'_, crate::profile::ProfileRoot>,
    provider: RunnerId,
) -> Result<Vec<RunnerModel>> {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err(crate::language::Language::read(&root.0)
            .text(
                "Looking up personal runners is turned off in a development profile.",
                "개발 프로필에서는 개인 실행기 조회가 비활성화돼요.",
            )
            .into());
    }
    let root_path = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let profile = crate::onboarding::profiles::active_profile(&root_path, provider)?;
        let real_home = crate::onboarding::profiles::personal_home();
        let auth = provider.adapter().auth();
        auth.prepare_profile_dir(&profile.dir, real_home.as_deref())?;
        let mut cmd = Command::new(provider.executable()?);
        auth.apply_profile_env(&mut cmd, &profile.dir, real_home.as_deref());
        models(provider, cmd)?
            .into_iter()
            .map(|v| serde_json::from_value(v).map_err(crate::err))
            .collect()
    })
    .await
    .map_err(|e| e.to_string())?
}
