use super::{
    execution::HttpAction,
    manifest::{identifier, Action, Operation},
};
use serde_json::{json, Value};
type Result<T> = std::result::Result<T, String>;
struct GenerateInput<'a> {
    id: &'a str,
    model: &'a str,
    prompt: &'a str,
    ratio: &'a str,
    body: &'a Value,
    refs: &'a [Value],
    content: Vec<Value>,
    subject: Vec<Value>,
}
impl GenerateInput<'_> {
    fn duration(&self, allowed: std::ops::RangeInclusive<i64>) -> Result<i64> {
        self.body["duration"]
            .as_i64()
            .filter(|n| allowed.contains(n))
            .ok_or_else(|| "Select 4–15 seconds".into())
    }
    fn resolution(&self, allowed: &[&str]) -> Result<String> {
        self.body["resolution"]
            .as_str()
            .filter(|s| allowed.contains(s))
            .map(str::to_owned)
            .ok_or_else(|| "Select a supported resolution".into())
    }
}
struct Vendor {
    origin: &'static str,
    paths: &'static [(&'static str, &'static str)],
    health_query: Option<(&'static str, &'static str)>,
    healthy: fn(&Value) -> bool,
    resolutions: &'static [&'static str],
    check_error: fn(&Value) -> Result<()>,
    build_request: fn(&GenerateInput<'_>, &Vendor) -> Result<Value>,
    extract_status: fn(&Value) -> Option<&str>,
    extract_urls: fn(&Value) -> Vec<String>,
    extract_task_id: fn(&Value) -> Option<String>,
}
const TASKS: &str = "/api/v3/contents/generations/tasks";
const SEEDANCE_PATHS: &[(&str, &str)] = &[("health", TASKS), ("video", TASKS), ("status", TASKS)];
fn standard_error(raw: &Value) -> Result<()> {
    if raw["error"].is_object() {
        return Err("The generation service rejected this request".into());
    }
    Ok(())
}
fn minimax_error(raw: &Value) -> Result<()> {
    if raw
        .pointer("/base_resp/status_code")
        .and_then(Value::as_i64)
        .is_some_and(|n| n != 0)
    {
        return Err("The generation service rejected this request".into());
    }
    standard_error(raw)
}
fn task_or_root_status(raw: &Value) -> Option<&str> {
    raw.pointer("/task/status")
        .or_else(|| raw.get("status"))
        .and_then(Value::as_str)
}
fn root_status(raw: &Value) -> Option<&str> {
    raw.get("status").and_then(Value::as_str)
}
fn value_id(v: &Value) -> Option<String> {
    v.as_str()
        .map(str::to_owned)
        .or_else(|| v.as_u64().map(|n| n.to_string()))
        .filter(|s| identifier(s))
}
fn minimax_task_id(raw: &Value) -> Option<String> {
    raw.get("task_id").and_then(value_id)
}
fn id_task_id(raw: &Value) -> Option<String> {
    raw.get("id").and_then(value_id)
}
fn minimax_urls(raw: &Value) -> Vec<String> {
    let mut list = Vec::new();
    if let Some(v) = raw.pointer("/data/image_urls").and_then(Value::as_array) {
        list.extend(v.iter().filter_map(Value::as_str).map(str::to_owned));
    }
    if let Some(v) = raw["choices"].as_array() {
        list.extend(
            v.iter()
                .filter_map(|v| v["url"].as_str())
                .map(str::to_owned),
        );
    }
    for p in ["/task/content/url", "/content/video_url"] {
        if let Some(v) = raw.pointer(p).and_then(Value::as_str) {
            list.push(v.to_owned());
        }
    }
    list
}
fn mureka_urls(raw: &Value) -> Vec<String> {
    raw["choices"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v["url"].as_str())
        .map(str::to_owned)
        .collect()
}
fn seedance_urls(raw: &Value) -> Vec<String> {
    ["/task/content/url", "/content/video_url", "/content/url"]
        .into_iter()
        .filter_map(|p| raw.pointer(p).and_then(Value::as_str).map(str::to_owned))
        .collect()
}
fn minimax_request(input: &GenerateInput<'_>, vendor: &Vendor) -> Result<Value> {
    match input.id {
        "image" if input.subject.len() <= 1 => Ok(json!({
            "model": input.model,
            "prompt": input.prompt,
            "aspect_ratio": input.ratio,
            "response_format": "url",
            "n": 1,
            "subject_reference": input.subject,
        })),
        "video" => Ok(json!({
            "model": input.model,
            "content": input.content,
            "duration": input.duration(4..=15)?,
            "resolution": input.resolution(vendor.resolutions)?,
            "ratio": input.ratio,
        })),
        _ => Err("Unsupported generation or reference selection".into()),
    }
}
fn mureka_request(input: &GenerateInput<'_>, _vendor: &Vendor) -> Result<Value> {
    if input.id == "music" && input.refs.is_empty() {
        Ok(json!({"model": input.model, "prompt": input.prompt, "n": 1}))
    } else {
        Err("Unsupported generation or reference selection".into())
    }
}
fn seedance_request(input: &GenerateInput<'_>, vendor: &Vendor) -> Result<Value> {
    if input.id == "video" {
        Ok(json!({
            "model": input.model,
            "content": input.content,
            "duration": input.duration(4..=15)?,
            "resolution": input.resolution(vendor.resolutions)?,
            "ratio": input.ratio,
        }))
    } else {
        Err("Unsupported generation or reference selection".into())
    }
}
const VENDORS: &[Vendor] = &[
    Vendor {
        origin: "https://api.minimax.io",
        paths: &[
            ("health", "/v1/models"),
            ("image", "/v1/image_generation"),
            ("video", "/v2/video_generation"),
            ("status", "/v2/query/video_generation"),
        ],
        health_query: None,
        healthy: |raw| raw["data"].is_array(),
        resolutions: &["768P", "2K"],
        check_error: minimax_error,
        build_request: minimax_request,
        extract_status: task_or_root_status,
        extract_urls: minimax_urls,
        extract_task_id: minimax_task_id,
    },
    Vendor {
        origin: "https://api.mureka.ai",
        paths: &[
            ("health", "/v1/account/billing"),
            ("music", "/v1/song/easy-generate"),
            ("status", "/v1/song/query"),
        ],
        health_query: None,
        healthy: |raw| raw["balance"].is_number(),
        resolutions: &[],
        check_error: standard_error,
        build_request: mureka_request,
        extract_status: root_status,
        extract_urls: mureka_urls,
        extract_task_id: id_task_id,
    },
    Vendor {
        origin: "https://ark.cn-beijing.volces.com",
        paths: SEEDANCE_PATHS,
        health_query: Some(("page_size", "1")),
        healthy: |raw| raw["items"].is_array(),
        resolutions: &["480p", "720p"],
        check_error: standard_error,
        build_request: seedance_request,
        extract_status: task_or_root_status,
        extract_urls: seedance_urls,
        extract_task_id: id_task_id,
    },
    Vendor {
        origin: "https://ark.ap-southeast.bytepluses.com",
        paths: SEEDANCE_PATHS,
        health_query: Some(("page_size", "1")),
        healthy: |raw| raw["items"].is_array(),
        resolutions: &["480p", "720p"],
        check_error: standard_error,
        build_request: seedance_request,
        extract_status: task_or_root_status,
        extract_urls: seedance_urls,
        extract_task_id: id_task_id,
    },
];
fn vendor(origin: &str) -> Option<&'static Vendor> {
    VENDORS.iter().find(|v| v.origin == origin)
}
pub(super) fn allowed(base: &str, a: &Action) -> bool {
    let Some(path) = vendor(base).and_then(|v| {
        v.paths
            .iter()
            .find(|(id, _)| *id == a.id)
            .map(|(_, path)| *path)
    }) else {
        return false;
    };
    a.path == path
        && a.operation
            == if matches!(a.id.as_str(), "health" | "status") {
                Operation::Read
            } else {
                Operation::Create
            }
}
fn normalized(vendor: &Vendor, raw: &Value) -> Result<Value> {
    (vendor.check_error)(raw)?;
    let state = (vendor.extract_status)(raw)
        .ok_or("The provider omitted its status")?
        .to_ascii_lowercase();
    match state.as_str() {
        "succeeded" | "success" | "completed" => {
            let urls = (vendor.extract_urls)(raw);
            if urls.is_empty() || urls.len() > 8 {
                return Err("The provider returned an invalid number of results".into());
            }
            Ok(json!({"state":"done","urls":urls}))
        }
        "failed" | "cancelled" | "canceled" | "expired" | "failure" => {
            Ok(json!({"state":"failed"}))
        }
        "created" | "pending" | "preparing" | "queued" | "running" | "processing" | "submitted"
        | "streaming" => Ok(json!({"state":"processing"})),
        _ => Err("The provider returned an unknown job status".into()),
    }
}
pub(super) fn run(
    mut plan: HttpAction,
    id: &str,
    mut send: impl FnMut(&HttpAction) -> Result<Value>,
) -> Result<Value> {
    let vendor =
        vendor(&plan.url.origin().ascii_serialization()).ok_or("Unknown generation service")?;
    if id == "health" {
        if plan.body.is_some() {
            return Err("A connection check takes no request body".into());
        }
        if let Some((key, value)) = vendor.health_query {
            plan.url.query_pairs_mut().append_pair(key, value);
        }
        let raw = send(&plan)?;
        (vendor.check_error)(&raw)?;
        return if (vendor.healthy)(&raw) {
            Ok(json!({"verified":true}))
        } else {
            Err("The service returned an unexpected account response".into())
        };
    }
    let body = plan.body.take().ok_or("Enter generation options")?;
    if id == "status" {
        let task = body["task"]
            .as_str()
            .filter(|v| identifier(v))
            .ok_or("Invalid generation task ID")?;
        plan.url
            .path_segments_mut()
            .map_err(|_| "Invalid endpoint")?
            .push(task);
        return normalized(vendor, &send(&plan)?);
    }
    let model = body["model"]
        .as_str()
        .filter(|v| identifier(v))
        .ok_or("Select a model")?;
    let prompt = body["prompt"]
        .as_str()
        .filter(|v| !v.trim().is_empty() && v.chars().count() <= 3000)
        .ok_or("Enter a prompt of 1–3000 characters")?;
    let refs = body["references"]
        .as_array()
        .ok_or("Invalid reference selection")?;
    if refs.len() > 3 {
        return Err("Select up to three references".into());
    }
    let ratio = body["ratio"]
        .as_str()
        .filter(|v| ["1:1", "16:9", "9:16", "4:3", "3:4"].contains(v))
        .ok_or("Select an aspect ratio")?;
    let mut content = vec![json!({"type":"text","text":prompt})];
    let mut subject = vec![];
    for reference in refs {
        let mime = reference["mime"].as_str().ok_or("Invalid media kind")?;
        let kind = match mime {
            "image/png" | "image/jpeg" | "image/webp" => "image",
            "video/mp4" => "video",
            "audio/mpeg" | "audio/wav" => "audio",
            _ => return Err("Unsupported reference media".into()),
        };
        let data = reference["data"]
            .as_str()
            .filter(|v| {
                !v.is_empty()
                    && v.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'/' | b'+' | b'='))
            })
            .ok_or("Invalid reference content")?;
        let url = format!("data:{mime};base64,{data}");
        let field = format!("{kind}_url");
        content.push(json!({"type":field,&field:{"url":url},"role":format!("reference_{kind}")}));
        if kind == "image" {
            subject.push(json!({"type":"character","image_file":url}));
        } else if id == "image" {
            return Err("Image generation accepts an image reference".into());
        }
    }
    let input = GenerateInput {
        id,
        model,
        prompt,
        ratio,
        body: &body,
        refs,
        content,
        subject,
    };
    plan.body = Some((vendor.build_request)(&input, vendor)?);
    let raw = send(&plan)?;
    (vendor.check_error)(&raw)?;
    if id == "image" {
        let urls = (vendor.extract_urls)(&raw);
        if urls.is_empty() || urls.len() > 8 {
            return Err("The provider omitted its image results".into());
        }
        return Ok(json!({"state":"done","urls":urls}));
    }
    let task = (vendor.extract_task_id)(&raw).ok_or("The provider omitted its task ID")?;
    Ok(json!({"task":task}))
}
