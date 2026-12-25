use serde_json::json;
use std::io::Write;
use t2e::{artifacts, profile::ProfileRoot, storage::creative};
#[tauri::command]
pub fn creative_fixture_tick(root: tauri::State<ProfileRoot>, now: i64) -> Result<usize, String> {
    let log = root.0.join("generation-requests.jsonl");
    creative::tick_with(
        &root,
        now,
        |call| {
            artifacts::run_with_transport(&root, call, |http| {
                let mut file = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&log)
                    .map_err(|e| e.to_string())?;
                writeln!(file,"{}",json!({"method":http.method,"path":http.url.path(),"host":http.url.host_str(),"body":http.body,"account":http.account})).map_err(|e|e.to_string())?;
                match (http.url.host_str(), http.method, http.url.path()) {
                    (Some("api.mureka.ai"), "POST", "/v1/song/easy-generate") => {
                        Ok(json!({"id":1234}))
                    }
                    (Some("api.mureka.ai"), "GET", "/v1/song/query/1234") => Ok(
                        json!({"status":"succeeded","choices":[{"url":"https://fixture.example/audio.wav"}]}),
                    ),
                    (Some("api.minimax.io"), "POST", "/v1/image_generation") => Ok(
                        json!({"base_resp":{"status_code":0},"data":{"image_urls":["https://fixture.example/slide.png"]}}),
                    ),
                    (Some("api.minimax.io"), "POST", "/v2/video_generation") => {
                        Ok(json!({"task_id":"v1"}))
                    }
                    (Some("api.minimax.io"), "GET", "/v2/query/video_generation/v1") => Ok(
                        json!({"task":{"status":"success","content":{"url":"https://fixture.example/clip.mp4"}}}),
                    ),
                    (
                        Some("ark.cn-beijing.volces.com" | "ark.ap-southeast.bytepluses.com"),
                        "POST",
                        "/api/v3/contents/generations/tasks",
                    ) => Ok(json!({"id":"v2"})),
                    (
                        Some("ark.cn-beijing.volces.com" | "ark.ap-southeast.bytepluses.com"),
                        "GET",
                        "/api/v3/contents/generations/tasks/v2",
                    ) => Ok(
                        json!({"status":"succeeded","content":{"video_url":"https://fixture.example/clip.mp4"}}),
                    ),
                    _ => Err("Unexpected generation request".into()),
                }
            })
        },
        |url| {
            let data: &[u8] = match url.url.as_str() {
                "https://fixture.example/slide.png" => {
                    include_bytes!("../../../tests/creative/fixtures/slide.png")
                }
                "https://fixture.example/audio.wav" => {
                    include_bytes!("../../../tests/creative/fixtures/audio.wav")
                }
                "https://fixture.example/clip.mp4" => {
                    include_bytes!("../../../tests/creative/fixtures/clip.mp4")
                }
                _ => return Err("Unexpected result URL".into()),
            };
            let mut f = tempfile::tempfile().map_err(|e| e.to_string())?;
            f.write_all(data).map_err(|e| e.to_string())?;
            Ok(f)
        },
    )
}
#[tauri::command]
pub fn store_key(root: tauri::State<ProfileRoot>, id: String, value: String) -> Result<(), String> {
    super::organization_fixture::invoke(
        &root.0,
        &mut None,
        "store_key",
        &json!({"id":id,"value":value}),
    )?;
    Ok(())
}
#[tauri::command]
pub fn run_artifact_action(
    root: tauri::State<ProfileRoot>,
    call: serde_json::Value,
) -> Result<serde_json::Value, String> {
    artifacts::run_with_transport(&root, call, |http| {
        let settings = root
            .read("organizations")
            .map_err(|e| e.to_string())?
            .ok_or("Missing fixture binding")?;
        let id = t2e::organizations::connector::authorize_reference(
            &settings,
            &http.organization,
            &http.connector_id,
            &http.url,
            http.account.as_deref(),
            true,
        )?
        .ok_or("Missing account")?;
        let bytes = t2e::organizations::vault::read_secret(
            &root.0,
            &super::organization_fixture::TestKey,
            &id,
        )?;
        if http.url.host_str() == Some("generativelanguage.googleapis.com") {
            if http.method != "POST"
                || http.url.path() != "/v1beta/models/gemini-3.8-flash:generateContent"
                || bytes.as_slice() != b"synthetic-gemini-token"
            {
                return Err("Unexpected Gemini fixture call".into());
            }
            let body = http.body.as_ref().ok_or("Missing input")?;
            let text = body
                .pointer("/contents/0/parts/0/text")
                .and_then(serde_json::Value::as_str)
                .ok_or("Missing edit");
            let text = text?;
            let rules = body
                .pointer("/systemInstruction/parts/0/text")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            std::fs::write(
                root.0.join("polish-request.json"),
                json!({"method":http.method,"humanize":rules.contains("noun-heavy phrases"),"text":text})
                    .to_string(),
            )
            .map_err(|e| e.to_string())?;
            return Ok(
                json!({"candidates":[{"finishReason":if text=="fixture truncated"{"MAX_TOKENS"}else{"STOP"},"content":{"parts":[{"thought":true,"text":"internal fixture part"},{"text":"수요일 오후에 글을 살펴봅니다."}]}}],"usageMetadata":{"totalTokenCount":53}}),
            );
        }
        if http.method != "GET"
            || http.url.host_str() != Some("api.mureka.ai")
            || http.url.path() != "/v1/account/billing"
            || bytes.as_slice() != b"synthetic-read-token"
        {
            return Err("Unexpected fixture account or request".into());
        }
        std::fs::write(root.0.join("creative-health.json"),json!({"method":http.method,"host":http.url.host_str(),"path":http.url.path(),"credential":true}).to_string()).map_err(|e|e.to_string())?;
        Ok(json!({"balance":1234}))
    })
}
