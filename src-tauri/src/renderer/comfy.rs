use super::{change, read, storage};
use crate::profile::ProfileRoot;
use reqwest::blocking::{Client, Response};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{io::Read, time::Duration};
use tauri::State;

type Result<T> = std::result::Result<T, String>;
const BASE: &str = "http://127.0.0.1:8188";
fn client() -> Result<Client> {
    if crate::dev::isolated() {
        return Err("Local generation is disabled in the isolated profile.".into());
    }
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())
}
fn response(r: Response) -> Result<Value> {
    let mut bytes = Vec::new();
    r.error_for_status()
        .map_err(|e| e.to_string())?
        .take(2_000_001)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > 2_000_000 {
        return Err("ComfyUI response exceeded the size limit.".into());
    }
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}
fn record(db: &Connection, key: &str, id: &str, org: &str) -> Result<Value> {
    read(db, key)?
        .as_array()
        .and_then(|rows| rows.iter().find(|v| v["id"] == id && v["org"] == org))
        .cloned()
        .ok_or("Choose a record from this organization.".into())
}
fn provider(db: &Connection, id: &str, org: &str) -> Result<()> {
    if record(db, "providers", id, org)?["service"] != "comfyui" {
        return Err("Choose the local ComfyUI connection.".into());
    }
    Ok(())
}
#[tauri::command(async)]
pub fn provider_check(root: State<ProfileRoot>, org: String, provider_id: String) -> Result<Value> {
    provider(&storage(&root)?, &provider_id, &org)?;
    let data = response(
        client()?
            .get(format!("{BASE}/system_stats"))
            .send()
            .map_err(|e| e.to_string())?,
    )?;
    let devices = data["devices"]
        .as_array()
        .ok_or("Expected a ComfyUI system response.")?;
    Ok(json!({"devices":devices.iter().filter_map(|v|v["name"].as_str()).collect::<Vec<_>>()}))
}
#[tauri::command(async)]
pub fn provider_submit(
    root: State<ProfileRoot>,
    org: String,
    provider_id: String,
    request_id: uuid::Uuid,
    workflow: Value,
    prompt: String,
) -> Result<Value> {
    let mut db = storage(&root)?;
    provider(&db, &provider_id, &org)?;
    let nodes = workflow
        .as_object()
        .ok_or("Choose a ComfyUI API workflow.")?;
    if nodes.is_empty()
        || nodes.len() > 512
        || workflow.to_string().len() > 1_048_576
        || prompt.len() > 12000
        || nodes
            .values()
            .any(|v| !v["class_type"].is_string() || !v["inputs"].is_object())
    {
        return Err("Invalid ComfyUI workflow.".into());
    }
    let id = request_id.to_string();
    if let Ok(old) = record(&db, "api-jobs", &id, &org) {
        return Ok(old);
    }
    let client = client()?;
    let pending = json!({"id":id,"org":org,"kind":"comfyui","providerId":provider_id,"prompt":prompt,"createdAt":chrono::Utc::now().to_rfc3339(),"status":"submitting"});
    change(&mut db, "api-jobs", &id, Some(pending.clone()), None)?;
    let sent = client
        .post(format!("{BASE}/prompt"))
        .json(&json!({"prompt":workflow,"client_id":id}))
        .send()
        .map_err(|e| e.to_string())
        .and_then(response);
    let mut row = pending.clone();
    match sent {
        Ok(v)
            if v["prompt_id"]
                .as_str()
                .is_some_and(|s| uuid::Uuid::parse_str(s).is_ok()) =>
        {
            row["status"] = json!("running");
            row["taskId"] = v["prompt_id"].clone();
        }
        result => {
            row["status"] = json!("unknown");
            row["error"] = json!(result
                .err()
                .unwrap_or_else(|| "Missing ComfyUI receipt.".into()));
        }
    }
    change(&mut db, "api-jobs", &id, Some(row.clone()), Some(pending))?;
    Ok(row)
}
#[tauri::command(async)]
pub fn provider_status(root: State<ProfileRoot>, org: String, job_id: String) -> Result<Value> {
    let mut db = storage(&root)?;
    let previous = record(&db, "api-jobs", &job_id, &org)?;
    if previous["kind"] != "comfyui" {
        return Err("이전 서비스의 생성 내역은 해당 서비스에서 확인해 주세요.".into());
    }
    if previous["status"] != "running" {
        return Ok(previous);
    }
    let task = uuid::Uuid::parse_str(previous["taskId"].as_str().ok_or("Missing receipt")?)
        .map_err(|e| e.to_string())?
        .to_string();
    let data = response(
        client()?
            .get(format!("{BASE}/history/{task}"))
            .send()
            .map_err(|e| e.to_string())?,
    )?;
    let result = &data[&task];
    if result.is_null() {
        return Ok(previous);
    }
    let mut row = previous.clone();
    if result["status"]["status_str"] == "error" {
        row["status"] = json!("failed");
    } else if result["status"]["completed"] == true {
        let mut urls = vec![];
        for output in result["outputs"]
            .as_object()
            .into_iter()
            .flat_map(|v| v.values())
        {
            for image in output["images"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|i| i["type"] == "output")
            {
                if let Some(file) = image["filename"].as_str() {
                    let mut url = url::Url::parse(BASE).map_err(|e| e.to_string())?;
                    url.set_path("/view");
                    url.query_pairs_mut()
                        .append_pair("type", "output")
                        .append_pair("filename", file)
                        .append_pair("subfolder", image["subfolder"].as_str().unwrap_or(""));
                    urls.push(url.to_string());
                }
            }
        }
        row["urls"] = json!(urls);
        row["status"] = json!("completed");
    } else {
        return Ok(previous);
    }
    change(
        &mut db,
        "api-jobs",
        &job_id,
        Some(row.clone()),
        Some(previous),
    )?;
    Ok(row)
}
