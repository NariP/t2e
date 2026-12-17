use super::{
    engine::{self, Adapter, Engine, Make, REFERENCES},
    execution::HttpAction,
    manifest::identifier,
    workflow,
};
use serde_json::{json, Map, Value};
type Result<T> = std::result::Result<T, String>;

const UNSUPPORTED: &str = "Unsupported generation or reference selection";
const FIELDS: [&str; 6] = ["model", "prompt", "ratio", "duration", "resolution", "seed"];
const REFERENCE_FIELDS: [&str; 3] = ["url", "kind", "mime"];

fn holes(text: &str) -> Vec<&str> {
    text.split("{{")
        .skip(1)
        .filter_map(|part| part.split_once("}}").map(|(name, _)| name))
        .collect()
}
fn check_fields(value: &Value, fields: &[&str], depth: usize) -> bool {
    let fits = |text: &str, whole: bool| {
        let found = holes(text);
        found.iter().all(|name| fields.contains(name))
            && (whole && found.len() == 1 && text == format!("{{{{{}}}}}", found[0])
                || found.iter().all(|name| *name == "kind"))
    };
    depth < 24
        && match value {
            Value::String(text) => fits(text, true),
            Value::Array(items) => items.iter().all(|item| match references(item) {
                Some(template) => {
                    !fields.contains(&"url") && check_fields(template, &REFERENCE_FIELDS, depth + 1)
                }
                None => check_fields(item, fields, depth + 1),
            }),
            Value::Object(map) => {
                !map.contains_key("$references")
                    && map.iter().all(|(key, item)| {
                        fits(key, false) && check_fields(item, fields, depth + 1)
                    })
            }
            _ => true,
        }
}
fn references(item: &Value) -> Option<&Value> {
    item.as_object()
        .filter(|map| map.len() == 1)
        .and_then(|map| map.get("$references"))
}
pub(super) fn check_template(body: &Value) -> Result<()> {
    if check_fields(body, &FIELDS, 0) && body.to_string().len() <= 64_000 {
        Ok(())
    } else {
        Err("A request template can only use the declared fields".into())
    }
}
fn fill(template: &Value, fields: &Map<String, Value>, refs: &[Map<String, Value>]) -> Value {
    let text = |text: &str| {
        let mut out = text.to_owned();
        if let Some(kind) = fields.get("kind").and_then(Value::as_str) {
            out = out.replace("{{kind}}", kind);
        }
        out
    };
    match template {
        Value::String(raw) => raw
            .strip_prefix("{{")
            .and_then(|rest| rest.strip_suffix("}}"))
            .and_then(|name| fields.get(name).cloned())
            .unwrap_or_else(|| json!(text(raw))),
        Value::Array(items) => items
            .iter()
            .flat_map(|item| match references(item) {
                Some(template) => refs.iter().map(|r| fill(template, r, &[])).collect(),
                None => vec![fill(item, fields, refs)],
            })
            .collect(),
        Value::Object(map) => map
            .iter()
            .map(|(key, value)| (text(key), fill(value, fields, refs)))
            .collect(),
        other => other.clone(),
    }
}
fn value_id(v: &Value) -> Option<String> {
    v.as_str()
        .map(str::to_owned)
        .or_else(|| v.as_u64().map(|n| n.to_string()))
        .filter(|s| identifier(s))
}
fn check_error(engine: &Engine, raw: &Value) -> Result<()> {
    if engine.rejects.iter().any(|rule| rule.holds(raw)) {
        return Err("The generation service rejected this request".into());
    }
    Ok(())
}
fn collect(raw: &Value, path: &str, out: &mut Vec<String>) {
    match path.split_once("/*") {
        Some((head, tail)) => {
            for item in raw
                .pointer(head)
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                collect(item, tail, out);
            }
        }
        None => out.extend(raw.pointer(path).and_then(Value::as_str).map(str::to_owned)),
    }
}
fn urls(engine: &Engine, raw: &Value) -> Vec<String> {
    let mut found = vec![];
    for path in &engine.results_at {
        collect(raw, path, &mut found);
    }
    found
}
fn normalized(engine: &Engine, raw: &Value) -> Result<Value> {
    check_error(engine, raw)?;
    let state = engine
        .status_at
        .iter()
        .find_map(|path| raw.pointer(path))
        .and_then(Value::as_str)
        .ok_or("The provider omitted its status")?
        .to_ascii_lowercase();
    match state.as_str() {
        "succeeded" | "success" | "completed" => finished(urls(engine, raw)),
        "failed" | "cancelled" | "canceled" | "expired" | "failure" => {
            Ok(json!({"state":"failed"}))
        }
        "created" | "pending" | "preparing" | "queued" | "running" | "processing" | "submitted"
        | "streaming" => Ok(json!({"state":"processing"})),
        _ => Err("The provider returned an unknown job status".into()),
    }
}
pub(super) fn finished(urls: Vec<String>) -> Result<Value> {
    if urls.is_empty() || urls.len() > 8 {
        return Err("The provider returned an invalid number of results".into());
    }
    Ok(json!({"state":"done","urls":urls}))
}
fn limits(make: &Make, body: &Value) -> Result<()> {
    if let Some(range) = make.duration {
        body["duration"]
            .as_i64()
            .filter(|n| (range.min..=range.max).contains(n))
            .ok_or_else(|| format!("Select {}–{} seconds", range.min, range.max))?;
    }
    if !make.resolutions.is_empty() {
        body["resolution"]
            .as_str()
            .filter(|s| make.resolutions.iter().any(|r| r == s))
            .ok_or("Select a supported resolution")?;
    }
    Ok(())
}
pub(super) fn run(
    declared: Option<&Engine>,
    mut plan: HttpAction,
    id: &str,
    mut send: impl FnMut(&HttpAction) -> Result<Value>,
) -> Result<Value> {
    let engine = engine::resolve(&plan.url.origin().ascii_serialization(), declared)
        .ok_or("Unknown generation service")?;
    plan.own_server = engine.own_server;
    if id == "health" {
        if plan.body.is_some() {
            return Err("A connection check takes no request body".into());
        }
        for (key, value) in &engine.health.query {
            plan.url.query_pairs_mut().append_pair(key, value);
        }
        let raw = send(&plan)?;
        check_error(engine, &raw)?;
        return if engine.health.expect.holds(&raw) {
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
            .ok_or("Invalid generation task ID")?
            .to_owned();
        plan.url
            .path_segments_mut()
            .map_err(|_| "Invalid endpoint")?
            .push(&task);
        let raw = send(&plan)?;
        return match &engine.workflow {
            Some(saved) => workflow::status(saved, &plan.url, &task, &raw),
            None => normalized(engine, &raw),
        };
    }
    let make = engine.makes.get(id).ok_or(UNSUPPORTED)?;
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
    if refs.len() > REFERENCES {
        return Err("Select up to three references".into());
    }
    let ratio = body["ratio"]
        .as_str()
        .filter(|v| ["1:1", "16:9", "9:16", "4:3", "3:4"].contains(v))
        .ok_or("Select an aspect ratio")?;
    let mut files = vec![];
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
        if kind != "image" && id == "image" {
            return Err("Image generation accepts an image reference".into());
        }
        files.push(Map::from_iter([
            (
                "url".to_owned(),
                json!(format!("data:{mime};base64,{data}")),
            ),
            ("kind".to_owned(), json!(kind)),
            ("mime".to_owned(), json!(mime)),
        ]));
    }
    if files.len() > make.references {
        return Err(UNSUPPORTED.into());
    }
    limits(make, &body)?;
    let seed = body["seed"].as_u64().unwrap_or(0);
    if let Some(saved) = &engine.workflow {
        plan.body = Some(workflow::request(saved, prompt, ratio, seed));
        let raw = send(&plan)?;
        return workflow::accepted(&raw);
    }
    debug_assert!(engine.adapter == Adapter::Http);
    let mut fields = Map::from_iter([
        ("model".to_owned(), json!(model)),
        ("prompt".to_owned(), json!(prompt)),
        ("ratio".to_owned(), json!(ratio)),
        ("seed".to_owned(), json!(seed)),
    ]);
    for name in ["duration", "resolution"] {
        fields.insert(name.to_owned(), body[name].clone());
    }
    plan.body = Some(fill(&make.body, &fields, &files));
    let raw = send(&plan)?;
    check_error(engine, &raw)?;
    let Some(task_at) = &make.task_at else {
        let urls = urls(engine, &raw);
        if urls.is_empty() || urls.len() > 8 {
            return Err("The provider omitted its image results".into());
        }
        return Ok(json!({"state":"done","urls":urls}));
    };
    let task = raw
        .pointer(task_at)
        .and_then(value_id)
        .ok_or("The provider omitted its task ID")?;
    Ok(json!({"task":task}))
}
