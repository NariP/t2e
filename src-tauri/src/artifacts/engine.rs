use super::manifest::{identifier, Action, Operation};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::OnceLock,
};

const RATIOS: [&str; 5] = ["1:1", "16:9", "9:16", "4:3", "3:4"];
pub const REFERENCES: usize = 3;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Adapter {
    Http,
    Workflow,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Shape {
    Object,
    Array,
    Number,
    NonZero,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub at: String,
    pub is: Shape,
}
impl Rule {
    pub fn holds(&self, raw: &Value) -> bool {
        raw.pointer(&self.at).is_some_and(|v| match self.is {
            Shape::Object => v.is_object(),
            Shape::Array => v.is_array(),
            Shape::Number => v.is_number(),
            Shape::NonZero => v.as_i64().is_some_and(|n| n != 0),
        })
    }
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Health {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub query: BTreeMap<String, String>,
    pub expect: Rule,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Range {
    pub min: i64,
    pub max: i64,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Make {
    pub models: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resolutions: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub duration: Option<Range>,
    #[serde(default)]
    pub references: usize,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub body: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub task_at: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Slot {
    pub node: String,
    pub input: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Slots {
    #[serde(default)]
    pub prompt: Vec<Slot>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub width: Vec<Slot>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub height: Vec<Slot>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub seed: Vec<Slot>,
}
impl Slots {
    fn all(&self) -> impl Iterator<Item = &Slot> {
        self.prompt
            .iter()
            .chain(&self.width)
            .chain(&self.height)
            .chain(&self.seed)
    }
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Workflow {
    pub graph: Value,
    pub inputs: Slots,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub sizes: BTreeMap<String, [u32; 2]>,
    pub result_path: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Engine {
    pub adapter: Adapter,
    pub paid: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub own_server: bool,
    pub makes: BTreeMap<String, Make>,
    pub health: Health,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rejects: Vec<Rule>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub status_at: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub results_at: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub workflow: Option<Workflow>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Known {
    origins: Vec<String>,
    paths: BTreeMap<String, String>,
    engine: Engine,
}
fn known(origin: &str) -> Option<&'static Known> {
    static KNOWN: OnceLock<Vec<Known>> = OnceLock::new();
    KNOWN
        .get_or_init(|| {
            serde_json::from_str(include_str!("../../declarations/generation-engines.json"))
                .unwrap_or_default()
        })
        .iter()
        .find(|k| k.origins.iter().any(|o| o == origin))
}
pub fn resolve<'a>(origin: &str, declared: Option<&'a Engine>) -> Option<&'a Engine> {
    declared.or_else(|| known(origin).map(|k| &k.engine))
}
pub fn for_manifest(manifest: &Value) -> Option<Engine> {
    if manifest["provider"] != "generation" {
        return None;
    }
    if manifest["engine"].is_object() {
        return serde_json::from_value(manifest["engine"].clone()).ok();
    }
    known(manifest["baseUrl"].as_str()?).map(|k| k.engine.clone())
}
pub fn action_for(kind: &str) -> &str {
    if kind == "audio" {
        "music"
    } else {
        kind
    }
}
fn kind_for(action: &str) -> &str {
    if action == "music" {
        "audio"
    } else {
        action
    }
}

pub fn allowed(base: &str, declared: Option<&Engine>, action: &Action) -> bool {
    let operation = if matches!(action.id.as_str(), "health" | "status") {
        Operation::Read
    } else {
        Operation::Create
    };
    if action.operation != operation {
        return false;
    }
    match declared {
        Some(engine) => {
            operation == Operation::Read || engine.makes.contains_key(action.id.as_str())
        }
        None => known(base)
            .and_then(|k| k.paths.get(&action.id))
            .is_some_and(|path| *path == action.path),
    }
}

impl Engine {
    pub fn asks_first(&self) -> bool {
        self.paid || !self.own_server
    }
    pub fn make(&self, kind: &str) -> Option<&Make> {
        self.makes.get(action_for(kind))
    }
    pub fn choices(&self) -> Value {
        let makes: Vec<_> = self
            .makes
            .iter()
            .map(|(action, make)| {
                json!({
                    "kind": kind_for(action),
                    "models": make.models,
                    "resolutions": make.resolutions,
                    "duration": make.duration,
                    "references": make.references,
                })
            })
            .collect();
        json!({"makes":makes,"ratios":RATIOS,"paid":self.paid,"ownServer":self.own_server})
    }
    pub fn validate(&self, actions: &[Action]) -> Result<(), String> {
        let bad = |why: &str| Err(format!("Invalid generation engine: {why}"));
        let has = |id: &str| actions.iter().any(|a| a.id == id);
        if self.makes.is_empty()
            || !self
                .makes
                .keys()
                .all(|id| matches!(id.as_str(), "image" | "video" | "music") && has(id))
        {
            return bad("declare an action for each of image, video or music it makes");
        }
        if !has("health") || !actions.iter().all(|a| allowed("", Some(self), a)) {
            return bad("use only health, status and the declared kinds as actions");
        }
        let waits = self.adapter == Adapter::Workflow
            || self.makes.values().any(|make| make.task_at.is_some());
        if waits && !has("status") {
            return bad("declare a status action");
        }
        let pointers = self
            .rejects
            .iter()
            .map(|rule| &rule.at)
            .chain([&self.health.expect.at])
            .chain(&self.status_at)
            .chain(&self.results_at)
            .chain(self.makes.values().filter_map(|make| make.task_at.as_ref()));
        if !pointers
            .clone()
            .all(|p| p.starts_with('/') && p.len() <= 200 && !p.chars().any(char::is_control))
            || pointers.count() > 64
        {
            return bad("write response locations as JSON pointers");
        }
        if self.health.query.len() > 8
            || !self
                .health
                .query
                .iter()
                .all(|(k, v)| identifier(k) && identifier(v))
        {
            return bad("check the connection test query");
        }
        for make in self.makes.values() {
            if make.models.is_empty()
                || make.models.len() > 64
                || make.resolutions.len() > 16
                || !make
                    .models
                    .iter()
                    .chain(&make.resolutions)
                    .all(|v| identifier(v))
                || make.references > REFERENCES
                || make
                    .duration
                    .is_some_and(|d| d.min < 1 || d.min > d.max || d.max > 600)
            {
                return bad("check the models and limits");
            }
            if self.adapter == Adapter::Http && !make.body.is_object() {
                return bad("give each kind a request body template");
            }
            super::generation::check_template(&make.body)?;
        }
        match (self.adapter, &self.workflow) {
            (Adapter::Http, None) if !self.results_at.is_empty() => Ok(()),
            (Adapter::Http, _) => bad("say where the results are"),
            (Adapter::Workflow, Some(workflow)) => workflow.validate(),
            (Adapter::Workflow, None) => bad("include the saved workflow"),
        }
    }
}
impl Workflow {
    fn validate(&self) -> Result<(), String> {
        let nodes = self
            .graph
            .as_object()
            .filter(|nodes| !nodes.is_empty() && nodes.len() <= 512)
            .filter(|nodes| {
                nodes
                    .values()
                    .all(|node| node["class_type"].is_string() && node["inputs"].is_object())
            })
            .ok_or("Save the workflow in API format, with class_type and inputs per node")?;
        if self.inputs.prompt.is_empty()
            || !self.inputs.all().all(|slot| {
                nodes
                    .get(&slot.node)
                    .is_some_and(|n| !n["inputs"][&slot.input].is_null())
            })
        {
            return Err("Point each workflow input at an existing node input, with at least one for the prompt".into());
        }
        let known: BTreeSet<_> = RATIOS.into_iter().collect();
        if !self.sizes.iter().all(|(ratio, size)| {
            known.contains(ratio.as_str()) && size.iter().all(|n| (64..=4096).contains(n))
        }) || (!self.inputs.width.is_empty() || !self.inputs.height.is_empty())
            && self.sizes.is_empty()
        {
            return Err("Give the workflow sizes as ratio: [width, height]".into());
        }
        if !self.result_path.starts_with('/')
            || self.result_path.starts_with("//")
            || self.result_path.contains(['?', '#', '\\', '%'])
            || self.result_path.split('/').any(|part| part == "..")
        {
            return Err("Invalid result path".into());
        }
        Ok(())
    }
}
