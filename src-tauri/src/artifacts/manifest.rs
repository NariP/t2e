use super::workflow_definition::{self, Steps};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path};
use url::Url;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bundle {
    pub manifest: Manifest,
    #[serde(default)]
    pub files: BTreeMap<String, Document>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub schema_version: u32,
    pub package_id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub names: Option<Names>,
    pub version: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<crate::workspace::tools::Declaration>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub prompt: Option<String>,
    #[serde(flatten)]
    pub content: Content,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(
    remote = "Self",
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum Content {
    Connector {
        base_url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        transport: Option<PeerTransport>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        requires_auth: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        provider: Option<Provider>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        service: Option<String>,
        #[serde(default, skip_serializing_if = "Auth::is_bearer")]
        auth: Auth,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        engine: Option<Box<super::engine::Engine>>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        worker_source: bool,
        actions: Vec<Action>,
    },
    Addon {
        #[serde(default)]
        panels: Vec<Panel>,
        #[serde(default)]
        headers: Vec<Header>,
        #[serde(default)]
        scripts: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        pages: Vec<Page>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        settings: Vec<AddonSetting>,
    },
    Workflow {
        steps: Steps,
        #[serde(default, skip_serializing_if = "Map::is_empty")]
        inputs: Map<String, Value>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        calls: Vec<ToolStep>,
    },
    Script {
        steps: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        calls: Vec<ToolStep>,
    },
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ToolStep {
    pub connector: uuid::Uuid,
    pub revision: u64,
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub input: Option<String>,
}
fn valid_calls(steps: &[String], calls: &[ToolStep]) -> bool {
    calls.is_empty()
        || (calls.len() == steps.len()
            && calls.len() <= 30
            && calls.iter().all(|c| {
                c.revision > 0 && identifier(&c.action) && c.input.as_deref().is_none_or(identifier)
            }))
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Provider {
    RecordLookup,
    Generation,
    GithubPulls,
}

impl Serialize for Content {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        Content::serialize(self, serializer)
    }
}

impl<'de> Deserialize<'de> for Content {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::Error;
        let mut fields = Map::<String, Value>::deserialize(deserializer)?;
        if fields.get("kind").and_then(Value::as_str) == Some("connector") {
            if let Some(id) =
                crate::artifacts::services::resolve_legacy(&fields).map_err(D::Error::custom)?
            {
                if fields.contains_key("service") {
                    return Err(D::Error::custom("Choose one service"));
                }
                fields.remove("provider");
                fields.insert("service".into(), Value::from(id));
            }
        }
        Content::deserialize(Value::Object(fields)).map_err(D::Error::custom)
    }
}

impl Provider {
    pub fn credential_header(&self) -> Option<&'static str> {
        None
    }
    fn accepts(&self, auth: &Auth) -> bool {
        match auth {
            Auth::Bearer => true,
            Auth::Basic => false,
            Auth::Header { header } => self.credential_header() == Some(header.as_str()),
        }
    }
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, ts(rename = "ConnectorAction"))]
pub struct Action {
    pub id: String,
    pub title: String,
    pub operation: Operation,
    pub path: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inputs: Vec<Input>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub span: Option<Span>,
    #[serde(default, skip_serializing_if = "ResponseFormat::is_json")]
    pub response: ResponseFormat,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Auth {
    #[default]
    Bearer,
    Basic,
    #[serde(untagged)]
    Header {
        header: String,
    },
}
impl Auth {
    fn is_bearer(&self) -> bool {
        *self == Self::Bearer
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ResponseFormat {
    #[default]
    Json,
    Ndjson,
}
impl ResponseFormat {
    fn is_json(&self) -> bool {
        *self == Self::Json
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum SettingKind {
    Boolean,
    Enum,
    Integer,
    String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AddonSetting {
    pub key: String,
    pub label: String,
    pub kind: SettingKind,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub min: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub max: Option<i64>,
    pub default: serde_json::Value,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub param: Option<String>,
    #[serde(rename = "in")]
    pub place: Place,
    #[serde(rename = "type")]
    pub kind: InputKind,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub min: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub max: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub max_length: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub default: Option<serde_json::Value>,
}
impl Input {
    pub fn param(&self) -> &str {
        self.param.as_deref().unwrap_or(&self.name)
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    Query,
    Path,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InputKind {
    Integer,
    String,
    Date,
    StringList,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Span {
    pub from: String,
    pub to: String,
    pub max_days: u32,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(test, ts(rename = "ConnectorOperation"))]
pub enum Operation {
    Create,
    Read,
    Update,
    Delete,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Page {
    pub service: String,
    pub host: String,
    pub paths: Vec<String>,
}
impl Page {
    fn valid(&self) -> bool {
        text(&self.service)
            && self.service.chars().count() <= 40
            && !self.host.is_empty()
            && self.host.len() <= 253
            && self.host.split('.').all(|label| {
                !label.is_empty()
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            })
            && self.host.contains('.')
            && !self.paths.is_empty()
            && self.paths.len() <= 16
            && self.paths.iter().all(|path| {
                path.starts_with('/')
                    && path.len() <= 200
                    && path
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"/-_.".contains(&b))
            })
    }
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Panel {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub titles: Option<Names>,
    pub entry: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Header {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub titles: Option<Names>,
    pub panel: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub placement: Option<Placement>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(transparent)]
pub struct Names(pub BTreeMap<String, String>);
impl Names {
    fn get(&self, language: crate::language::Language) -> Option<&str> {
        self.0.get(language.code()).map(String::as_str)
    }
    fn valid(names: Option<&Self>, max: usize) -> bool {
        names.is_none_or(|names| {
            !names.0.is_empty()
                && names
                    .0
                    .iter()
                    .all(|(code, said)| language_code(code) && text(said) && said.len() <= max)
        })
    }
}
fn language_code(code: &str) -> bool {
    let mut parts = code.split('-');
    let language = parts.next().unwrap_or_default();
    (2..=3).contains(&language.len())
        && language.bytes().all(|b| b.is_ascii_lowercase())
        && parts.all(|part| {
            (2..=8).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_alphanumeric())
        })
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Placement {
    Button,
    Menu,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum Document {
    #[serde(rename = "journalEvent")]
    JournalEvent {
        topic: String,
        prefix: String,
    },
    Simulator {
        label: String,
        min: u32,
        max: u32,
        initial: u32,
        values: Vec<u32>,
    },
    List {
        items: Vec<String>,
    },
    Table {
        columns: Vec<String>,
        rows: Vec<Vec<String>>,
    },
    Steps {
        steps: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        calls: Vec<ToolStep>,
    },
}

const LOCAL_PEER_BASE_URL: &str = "stdio://local";
const LOCAL_PEER_CREDENTIAL_URL: &str = "https://stdio.invalid";

pub fn credential_url(base_url: &str) -> Result<Url, String> {
    Url::parse(if base_url == LOCAL_PEER_BASE_URL {
        LOCAL_PEER_CREDENTIAL_URL
    } else {
        base_url
    })
    .map_err(|_| "Invalid connector base URL".into())
}

pub fn identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
        && !value.starts_with('.')
}
fn text(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 4096 && !value.chars().any(char::is_control)
}
fn lines(values: &[String]) -> bool {
    values.len() <= 256 && values.iter().all(|v| text(v))
}

fn file_reference(value: &str) -> bool {
    let parts: Vec<_> = Path::new(value).components().collect();
    value.len() <= 240
        && value.ends_with(".json")
        && parts.len() >= 2
        && parts.len() <= 6
        && parts
            .iter()
            .all(|part| matches!(part,Component::Normal(s) if s.to_str().is_some_and(identifier)))
        && !value.split('/').any(|s| s.is_empty() || s == ".")
}

fn tool_name(name: &str) -> bool {
    (2..=40).contains(&name.len())
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}
impl Manifest {
    pub fn display_name(&self, language: crate::language::Language) -> &str {
        self.names
            .as_ref()
            .and_then(|names| names.get(language))
            .unwrap_or(&self.name)
    }
    fn validate_capabilities(&self) -> Result<(), String> {
        if (!self.tools.is_empty() || self.prompt.is_some())
            && !matches!(
                self.content,
                Content::Connector { .. } | Content::Addon { .. }
            )
        {
            return Err("Only connectors and add-ons declare tools or a prompt".into());
        }
        if self.tools.len() > 32 {
            return Err("Declare at most 32 tools".into());
        }
        let mut names = BTreeSet::new();
        for tool in &self.tools {
            let name = tool.name.as_str();
            if !tool_name(name)
                || crate::workspace::tools::offered().contains(&name)
                || !names.insert(name)
            {
                return Err(format!(
                    "Tool {name} needs a unique lowercase name that the app does not already use"
                ));
            }
            if !tool.description.starts_with(&format!("{name}:")) || !text(&tool.description) {
                return Err(format!("Describe tool {name} starting with \"{name}:\""));
            }
        }
        if let Some(prompt) = &self.prompt {
            if prompt.trim().is_empty()
                || prompt.chars().count() > 4000
                || prompt.chars().any(|c| c.is_control() && c != '\n')
            {
                return Err("Write the prompt as at most 4000 characters of text".into());
            }
        }
        Ok(())
    }
    pub fn folder(&self) -> &'static str {
        match self.content {
            Content::Connector { .. } => "connectors",
            Content::Addon { .. } => "addons",
            Content::Workflow { .. } => "workflows",
            Content::Script { .. } => "scripts",
        }
    }
    pub fn references(&self) -> Vec<&str> {
        match &self.content {
            Content::Addon {
                panels, scripts, ..
            } => panels
                .iter()
                .map(|p| p.entry.as_str())
                .chain(scripts.iter().map(String::as_str))
                .collect(),
            _ => vec![],
        }
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != 1
            || !identifier(&self.package_id)
            || !text(&self.name)
            || self.name.len() > 180
        {
            return Err("Invalid schema version, package ID, or display name".into());
        }
        if self.names.is_some()
            && !matches!(
                self.content,
                Content::Addon { .. }
                    | Content::Connector {
                        transport: Some(_),
                        ..
                    }
            )
        {
            return Err("Only add-ons and peers declare names per language".into());
        }
        if !Names::valid(self.names.as_ref(), 180) {
            return Err("Give each per-language name as text of at most 180 bytes".into());
        }
        let version: Vec<_> = self.version.split('.').collect();
        if version.len() != 3
            || version
                .iter()
                .any(|n| n.is_empty() || n.len() > 9 || !n.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err("Specify a package version such as 1.0.0".into());
        }
        self.validate_capabilities()?;
        match &self.content {
            Content::Connector {
                base_url,
                transport,
                actions,
                provider,
                service,
                requires_auth,
                auth,
                engine,
                ..
            } => {
                let local = if let Some(t) = transport {
                    if provider.is_some()
                        || service.is_some()
                        || !matches!(auth, Auth::Bearer)
                        || t.trust != "external_untrusted"
                        || !actions.iter().any(|a| {
                            a.id == "ask"
                                && matches!(a.operation, Operation::Create | Operation::Read)
                        })
                    {
                        return Err("Invalid peer declaration.".into());
                    }
                    t.driver.validate()? && base_url == LOCAL_PEER_BASE_URL
                } else {
                    false
                };
                if engine.is_some() && *provider != Some(Provider::Generation) {
                    return Err("Only generation connectors declare an engine".into());
                }
                if let Some(engine) = engine {
                    engine.validate(actions)?;
                }
                if let Auth::Header { header } = auth {
                    if header.is_empty()
                        || header.len() > 64
                        || !header
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    {
                        return Err(
                            "Name the credential header with letters, digits and dashes".into()
                        );
                    }
                }
                if let Some(id) = service {
                    let declared = crate::artifacts::services::by_id(id)?;
                    if provider.is_some()
                        || *requires_auth != declared.requires_auth()
                        || !declared.accepts(auth)
                        || !actions.iter().all(|a| declared.allowed(base_url, a))
                    {
                        return Err("Invalid declared service endpoint or authentication".into());
                    }
                }
                if provider.is_some() || service.is_some() {
                    if provider
                        .as_ref()
                        .is_some_and(|p| engine.is_none() && !p.accepts(auth))
                        || actions.iter().any(|a| {
                            !a.inputs.is_empty()
                                || a.span.is_some()
                                || a.response != ResponseFormat::Json
                        })
                    {
                        return Err(
                            "A service adapter defines its own inputs and authentication".into(),
                        );
                    }
                }
                if let Some(adapter) = provider {
                    let allowed = |a: &Action| match adapter {
                        Provider::RecordLookup => {
                            a.id == "lookup" && a.operation == Operation::Read
                        }
                        Provider::Generation => {
                            super::engine::allowed(base_url, engine.as_deref(), a)
                        }
                        Provider::GithubPulls => super::github::allowed(base_url, a),
                    };
                    if (engine.is_none() && !*requires_auth) || !actions.iter().all(allowed) {
                        return Err("Invalid service endpoint or action".into());
                    }
                }
                let base = Url::parse(if local {
                    LOCAL_PEER_CREDENTIAL_URL
                } else {
                    base_url
                })
                .map_err(|_| "Invalid connector base URL")?;
                let own_server = engine.as_ref().is_some_and(|e| e.own_server);
                if !(local || base.scheme() == "https" || own_server && base.scheme() == "http")
                    || base.host_str().is_none()
                    || !base.username().is_empty()
                    || base.password().is_some()
                    || base.query().is_some()
                    || base.fragment().is_some()
                {
                    return Err(
                        "Use an HTTPS base URL without credentials, query, or fragment".into(),
                    );
                }
                let mut ids = BTreeSet::new();
                if actions.is_empty() || actions.len() > 128 {
                    return Err("Specify 1–128 connector actions".into());
                }
                for a in actions {
                    let path = &a.path;
                    if !identifier(&a.id)
                        || !ids.insert(&a.id)
                        || !text(&a.title)
                        || !path.starts_with('/')
                        || path.starts_with("//")
                        || path.contains(['?', '#', '\\', '%'])
                        || !inputs_fit(a)
                        || path.chars().any(char::is_control)
                        || path.split('/').any(|s| s == ".." || s == ".")
                        || base.join(path).map_err(|_| "Invalid action path")?.origin()
                            != base.origin()
                    {
                        return Err(format!("Invalid connector action or path: {}", a.id));
                    }
                }
            }
            Content::Script { steps, calls }
            | Content::Workflow {
                steps: Steps::Legacy(steps),
                calls,
                ..
            } if !valid_calls(steps, calls) => {
                return Err("Choose one valid connector action per script step (up to 30).".into())
            }
            Content::Workflow {
                steps: Steps::Legacy(steps),
                ..
            }
            | Content::Script { steps, .. } => {
                if steps.is_empty() || !lines(steps) {
                    return Err("Specify at least one valid step".into());
                }
            }
            Content::Workflow {
                steps: Steps::Sequence(steps),
                inputs,
                calls,
            } => {
                if !calls.is_empty() {
                    return Err(
                        "Legacy connector calls cannot be mixed with workflow steps.".into(),
                    );
                }
                workflow_definition::validate(steps, inputs)?;
            }
            Content::Addon {
                panels,
                headers,
                scripts,
                pages,
                settings,
            } => {
                if pages.len() > 32 || !pages.iter().all(Page::valid) {
                    return Err(
                        "Declare each page as a service name, a host and absolute paths".into(),
                    );
                }
                if settings.len() > 32 {
                    return Err("Declare at most 32 add-on settings".into());
                }
                let mut setting_keys = BTreeSet::new();
                for setting in settings {
                    if setting.key.len() > 64
                        || setting.key.contains('.')
                        || !identifier(&setting.key)
                        || !setting_keys.insert(&setting.key)
                    {
                        return Err(format!("Invalid setting key: {}", setting.key));
                    }
                    let label = setting.label.trim();
                    if label.is_empty()
                        || label.len() > 120
                        || setting.label.chars().any(char::is_control)
                    {
                        return Err(format!("Invalid setting label: {}", setting.key));
                    }
                    match setting.kind {
                        SettingKind::Boolean => {
                            if !setting.choices.is_empty()
                                || setting.min.is_some()
                                || setting.max.is_some()
                                || !setting.default.is_boolean()
                            {
                                return Err(format!("Invalid boolean setting: {}", setting.key));
                            }
                        }
                        SettingKind::Enum => {
                            if setting.min.is_some()
                                || setting.max.is_some()
                                || setting.choices.is_empty()
                                || setting.choices.len() > 64
                            {
                                return Err(format!("Invalid enum setting: {}", setting.key));
                            }
                            let mut seen = BTreeSet::new();
                            for choice in &setting.choices {
                                let trimmed = choice.trim();
                                if trimmed.is_empty()
                                    || trimmed.len() > 120
                                    || choice != trimmed
                                    || choice.chars().any(char::is_control)
                                    || !seen.insert(choice)
                                {
                                    return Err(format!("Invalid enum choice in: {}", setting.key));
                                }
                            }
                            if setting
                                .default
                                .as_str()
                                .is_none_or(|d| !setting.choices.iter().any(|c| c == d))
                            {
                                return Err(format!("Invalid enum default in: {}", setting.key));
                            }
                        }
                        SettingKind::Integer => {
                            if !setting.choices.is_empty() {
                                return Err(format!("Invalid integer setting: {}", setting.key));
                            }
                            if let (Some(min), Some(max)) = (setting.min, setting.max) {
                                if min > max {
                                    return Err(format!("Invalid integer bounds: {}", setting.key));
                                }
                            }
                            let Some(default) = setting.default.as_i64() else {
                                return Err(format!("Invalid integer default: {}", setting.key));
                            };
                            if setting.min.is_some_and(|m| default < m)
                                || setting.max.is_some_and(|m| default > m)
                            {
                                return Err(format!(
                                    "Integer default out of range: {}",
                                    setting.key
                                ));
                            }
                        }
                        SettingKind::String => {
                            if !setting.choices.is_empty()
                                || setting.min.is_some()
                                || setting.max.is_some()
                            {
                                return Err(format!("Invalid string setting: {}", setting.key));
                            }
                            let Some(default) = setting.default.as_str() else {
                                return Err(format!("Invalid string default: {}", setting.key));
                            };
                            if default.len() > 512 || default.chars().any(char::is_control) {
                                return Err(format!("Invalid string default: {}", setting.key));
                            }
                        }
                    }
                }
                let mut ids = BTreeSet::new();
                if panels.len() + headers.len() + scripts.len() > 256 {
                    return Err("Too many add-on entries".into());
                }
                for panel in panels {
                    if !identifier(&panel.id)
                        || !ids.insert(&panel.id)
                        || !text(&panel.title)
                        || !Names::valid(panel.titles.as_ref(), 4096)
                    {
                        return Err(format!("Invalid panel: {}", panel.id));
                    }
                }
                let mut header_ids = BTreeSet::new();
                for header in headers {
                    if !identifier(&header.id)
                        || !header_ids.insert(&header.id)
                        || !text(&header.title)
                        || !Names::valid(header.titles.as_ref(), 4096)
                        || !ids.contains(&header.panel)
                    {
                        return Err(format!("Invalid header target: {}", header.id));
                    }
                }
                if let Some(entry) = self
                    .references()
                    .iter()
                    .find(|entry| !file_reference(entry))
                {
                    return Err(format!("Invalid package path: {entry}"));
                }
            }
        }
        Ok(())
    }
}

impl Bundle {
    pub fn validate(&self) -> Result<(), String> {
        self.manifest.validate()?;
        let references: BTreeSet<_> = self.manifest.references().into_iter().collect();
        for path in &references {
            if !self.files.contains_key(*path) {
                return Err(format!("Missing package entry: {path}"));
            }
        }
        for (path, doc) in &self.files {
            if !references.contains(path.as_str()) {
                return Err(format!("Unregistered package file: {path}"));
            }
            let valid = match doc {
                Document::Simulator {
                    label,
                    min,
                    max,
                    initial,
                    values,
                } => {
                    text(label)
                        && min < max
                        && *max <= 1_000_000
                        && (*min..=*max).contains(initial)
                        && (2..=64).contains(&values.len())
                        && values.iter().all(|n| *n <= 1_000_000)
                }
                Document::JournalEvent { topic, prefix } => {
                    identifier(topic)
                        && prefix.len() <= 128
                        && !prefix.chars().any(char::is_control)
                }
                Document::List { items } => lines(items),
                Document::Steps { steps, calls } => lines(steps) && valid_calls(steps, calls),
                Document::Table { columns, rows } => {
                    !columns.is_empty()
                        && lines(columns)
                        && rows.len() <= 512
                        && rows
                            .iter()
                            .all(|row| row.len() == columns.len() && lines(row))
                }
            };
            if !valid {
                return Err(format!("Invalid content in {path}"));
            }
        }
        if let Content::Addon {
            scripts, panels, ..
        } = &self.manifest.content
        {
            for path in scripts {
                if !matches!(
                    self.files.get(path),
                    Some(Document::JournalEvent { .. } | Document::Steps { .. })
                ) {
                    return Err(format!("Expected steps in {path}"));
                }
            }
            for panel in panels {
                if matches!(
                    self.files.get(&panel.entry),
                    Some(Document::JournalEvent { .. } | Document::Steps { .. })
                ) {
                    return Err(format!("Expected view in {}", panel.entry));
                }
            }
        }
        if serde_json::to_vec(self).map_err(|e| e.to_string())?.len() > 1_000_000 {
            return Err("The package exceeds 1 MB".into());
        }
        Ok(())
    }
}

fn inputs_fit(a: &Action) -> bool {
    let mut names = BTreeSet::new();
    let mut params = BTreeSet::new();
    let placeholders: Vec<&str> = a
        .path
        .split('/')
        .filter_map(|s| s.strip_prefix('{').and_then(|s| s.strip_suffix('}')))
        .collect();
    if a.path.matches('{').count() != placeholders.len()
        || a.path.matches('}').count() != placeholders.len()
    {
        return false;
    }
    let path_inputs: Vec<&str> = a
        .inputs
        .iter()
        .filter(|i| i.place == Place::Path)
        .map(Input::param)
        .collect();
    let ok = a.inputs.len() <= 32
        && a.inputs.iter().all(|i| {
            identifier(&i.name)
                && names.insert(i.name.as_str())
                && params.insert((i.place, i.param()))
                && i.param().len() <= 64
                && i.param().bytes().all(|b| {
                    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'[' | b']')
                })
                && (i.place == Place::Query || (i.required && i.kind != InputKind::StringList))
                && i.min.zip(i.max).is_none_or(|(lo, hi)| lo <= hi)
                && i.max_length.is_none_or(|n| (1..=6000).contains(&n))
        })
        && placeholders.len() == path_inputs.len()
        && placeholders.iter().all(|p| path_inputs.contains(p));
    let span = a.span.as_ref().is_none_or(|s| {
        let date = |n: &str| {
            a.inputs
                .iter()
                .any(|i| i.name == n && i.kind == InputKind::Date)
        };
        s.from != s.to && date(&s.from) && date(&s.to) && (1..=3660).contains(&s.max_days)
    });
    ok && span
        && (a.inputs.is_empty()
            || a.operation == Operation::Read
            || a.inputs.iter().all(|i| i.place == Place::Path))
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerTransport {
    #[serde(flatten)]
    pub driver: PeerDriver,
    pub trust: String,
    pub capabilities: PeerCapabilities,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "driver", rename_all = "kebab-case", deny_unknown_fields)]
pub enum PeerDriver {
    AcpStdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
    },
    McpBridge {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command: Option<String>,
        #[serde(default)]
        args: Vec<String>,
        tool: String,
    },
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PeerCapabilities {
    pub can_join_meeting: bool,
    pub supports_streaming: bool,
}
impl PeerDriver {
    fn validate(&self) -> Result<bool, String> {
        let (command, args) = match self {
            Self::AcpStdio { command, args } => (Some(command), args),
            Self::McpBridge {
                command,
                args,
                tool,
            } => {
                if tool.is_empty()
                    || tool.len() > 128
                    || !tool
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
                {
                    return Err("Invalid peer tool.".into());
                }
                (command.as_ref(), args)
            }
        };
        if args.len() > 32
            || args
                .iter()
                .any(|s| s.chars().count() > 512 || s.chars().any(char::is_control))
        {
            return Err("Invalid peer arguments.".into());
        }
        if let Some(cmd) = command {
            let name = cmd
                .rsplit('/')
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase();
            if name.is_empty()
                || cmd.len() > 240
                || cmd.contains("..")
                || !cmd
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-./+".contains(&b))
                || matches!(
                    name.trim_end_matches(".exe"),
                    "sh" | "bash"
                        | "zsh"
                        | "cmd"
                        | "powershell"
                        | "pwsh"
                        | "dash"
                        | "fish"
                        | "ksh"
                        | "env"
                )
            {
                return Err("Invalid peer command.".into());
            }
        }
        Ok(command.is_some())
    }
}
