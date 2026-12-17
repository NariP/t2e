use super::{
    engine::{Slot, Workflow},
    generation::finished,
};
use serde_json::{json, Value};
use url::Url;
use uuid::Uuid;
type Result<T> = std::result::Result<T, String>;

pub(super) fn request(saved: &Workflow, prompt: &str, ratio: &str, seed: u64) -> Value {
    let mut graph = saved.graph.clone();
    let mut set = |slots: &[Slot], value: Value| {
        for slot in slots {
            graph[&slot.node]["inputs"][&slot.input] = value.clone();
        }
    };
    set(&saved.inputs.prompt, json!(prompt));
    set(&saved.inputs.seed, json!(seed));
    if let Some([width, height]) = saved.sizes.get(ratio) {
        set(&saved.inputs.width, json!(width));
        set(&saved.inputs.height, json!(height));
    }
    json!({"prompt":graph,"client_id":Uuid::new_v4().to_string()})
}
pub(super) fn accepted(raw: &Value) -> Result<Value> {
    if raw["node_errors"]
        .as_object()
        .is_some_and(|errors| !errors.is_empty())
    {
        return Err("The generation service rejected this request".into());
    }
    let task = raw["prompt_id"]
        .as_str()
        .filter(|id| Uuid::parse_str(id).is_ok())
        .ok_or("The provider omitted its task ID")?;
    Ok(json!({"task":task}))
}
pub(super) fn status(saved: &Workflow, asked: &Url, task: &str, raw: &Value) -> Result<Value> {
    let found = &raw[task];
    if found.is_null() {
        return Ok(json!({"state":"processing"}));
    }
    if found["status"]["status_str"] == "error" {
        return Ok(json!({"state":"failed"}));
    }
    if found["status"]["completed"] != true {
        return Ok(json!({"state":"processing"}));
    }
    finished(outputs(found, asked, &saved.result_path)?)
}
pub(crate) fn outputs(found: &Value, base: &Url, path: &str) -> Result<Vec<String>> {
    let files = found["outputs"]
        .as_object()
        .into_iter()
        .flat_map(|nodes| nodes.values())
        .flat_map(|node| {
            node.as_object()
                .into_iter()
                .flat_map(|lists| lists.values())
        })
        .filter_map(Value::as_array)
        .flatten()
        .filter(|file| file["type"] == "output")
        .filter_map(|file| {
            Some((
                file["filename"].as_str()?,
                file["subfolder"].as_str().unwrap_or(""),
            ))
        });
    let mut urls = vec![];
    for (name, folder) in files {
        let mut url = base.join(path).map_err(|_| "Invalid result path")?;
        url.query_pairs_mut()
            .append_pair("type", "output")
            .append_pair("filename", name)
            .append_pair("subfolder", folder);
        urls.push(url.to_string());
    }
    Ok(urls)
}
