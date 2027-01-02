use super::{
    manifest::{Action, Operation},
    HttpAction,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::OnceLock};
use url::Url;

include!("../../declarations/services/index.rs");

#[path = "collectors/mod.rs"]
mod collectors;

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Collector {
    PersonalFeed,
}
#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Transport {
    MtprotoPhone,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorGrouping {
    pub header_prefix: String,
    pub header_suffix: String,
    pub environment: String,
    pub exception: String,
    pub location: String,
    pub cause: String,
    pub media: Localized,
    pub summary: Localized,
}
#[derive(Deserialize)]
pub struct Localized {
    pub en: String,
    pub ko: String,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct OAuthConfig {
    pub(super) authorize_url: String,
    pub(super) token_url: String,
    pub(super) client_id_suffix: String,
    pub(super) pkce: String,
    pub(super) scope_sets: BTreeMap<String, String>,
    allowed_origins: Vec<String>,
    allowed_path_prefixes: Vec<String>,
    allowed_methods: BTreeMap<String, Vec<String>>,
    pub(super) legacy_capsule_kind: String,
    pub(super) authorize_params: BTreeMap<String, String>,
}
impl OAuthConfig {
    pub(super) fn validate(&self, origins: &[String]) -> Result<(), String> {
        for address in [&self.authorize_url, &self.token_url] {
            let url = Url::parse(address).map_err(|e| e.to_string())?;
            if url.scheme() != "https"
                || url.host_str().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
                || url.fragment().is_some()
                || url.query().is_some()
            {
                return Err("Invalid OAuth endpoint".into());
            }
        }
        if self
            .allowed_origins
            .iter()
            .any(|origin| https(origin).is_err())
            || self.client_id_suffix.is_empty()
            || self.pkce != "S256"
            || self.legacy_capsule_kind.is_empty()
            || self.allowed_origins.is_empty()
            || self.allowed_origins.iter().any(|o| !origins.contains(o))
            || self.allowed_path_prefixes.is_empty()
            || self
                .allowed_path_prefixes
                .iter()
                .any(|p| !p.starts_with('/') || !p.ends_with('/'))
            || self.scope_sets.is_empty()
            || self.scope_sets.iter().any(|(id, scope)| {
                id.is_empty()
                    || scope.trim().is_empty()
                    || self.allowed_methods.get(id).is_none_or(Vec::is_empty)
            })
            || self.authorize_params.keys().any(|k| {
                matches!(
                    k.as_str(),
                    "scope"
                        | "state"
                        | "client_id"
                        | "redirect_uri"
                        | "response_type"
                        | "code_challenge"
                        | "code_challenge_method"
                )
            })
        {
            return Err("Invalid OAuth permissions or PKCE settings".into());
        }
        Ok(())
    }
    pub(super) fn allows(&self, key: &str, url: &Url, method: &str) -> bool {
        self.allowed_origins
            .contains(&url.origin().ascii_serialization())
            && self
                .allowed_path_prefixes
                .iter()
                .any(|p| url.path().starts_with(p))
            && self
                .allowed_methods
                .get(key)
                .is_some_and(|ms| ms.iter().any(|m| m == method))
    }
}

type Fields = BTreeMap<String, String>;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Auth {
    None,
    Bearer,
    Basic,
    Header {
        header: String,
    },
    #[serde(rename = "oauth2Loopback")]
    OAuth2Loopback(Box<OAuthConfig>),
    Interactive {
        flow: Option<Transport>,
    },
    #[serde(rename = "poppy")]
    Discovery,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Service {
    id: String,
    legacy_provider: Option<String>,
    origins: Vec<String>,
    auth: Auth,
    does: Capabilities,
    #[serde(default)]
    actions: Vec<Action>,
    inbox_service: Option<String>,
    #[serde(default)]
    ask: Vec<Prompt>,
    #[serde(default)]
    headers: Fields,
}

#[derive(Deserialize)]
struct Capabilities {
    mime: Option<super::store::mime::Mime>,
    schedule: Option<super::store::schedule::Schedule>,
    rows: Option<String>,
    weather: Option<Weather>,
    resources: Option<super::store::resources::Resources>,
    deployment: Option<super::store::deployment::Deployment>,
    notifications: Option<Feed>,
    reply: Option<Reply>,
}

#[derive(Deserialize)]
struct Weather {
    places: Endpoint,
    forecast: Endpoint,
}

#[derive(Deserialize)]
struct Endpoint {
    origin: usize,
    path: String,
    method: String,
    inputs: BTreeMap<String, Input>,
    order: Vec<String>,
    fixed: Fields,
    #[serde(default)]
    each: String,
    #[serde(default)]
    fields: Fields,
    #[serde(default)]
    current: Fields,
    #[serde(default)]
    daily: Fields,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields, rename_all_fields = "camelCase")]
enum Input {
    Text {
        param: String,
        min_length: usize,
        max_length: usize,
    },
    Choice {
        param: String,
        choices: Vec<String>,
    },
    Number {
        param: String,
        min: f64,
        max: f64,
        round: usize,
    },
}

impl Input {
    fn param(&self) -> &str {
        match self {
            Self::Text { param, .. } | Self::Choice { param, .. } | Self::Number { param, .. } => {
                param
            }
        }
    }
    fn valid(&self) -> bool {
        if self.param().is_empty() {
            return false;
        }
        match self {
            Self::Text {
                min_length,
                max_length,
                ..
            } => min_length <= max_length,
            Self::Choice { choices, .. } => !choices.is_empty(),
            Self::Number {
                min, max, round, ..
            } => min <= max && *round <= 2,
        }
    }

    fn format(&self, value: &Value) -> Result<String, String> {
        match self {
            Self::Text {
                min_length,
                max_length,
                ..
            } => {
                let text = value.as_str().ok_or("Invalid text")?.trim();
                if !(*min_length..=*max_length).contains(&text.chars().count()) {
                    return Err("Enter a valid location name.".into());
                }
                Ok(text.to_owned())
            }
            Self::Choice { choices, .. } => choices
                .iter()
                .find(|s| value == s.as_str())
                .cloned()
                .ok_or_else(|| "Invalid choice".into()),
            Self::Number {
                min, max, round, ..
            } => {
                let n = value
                    .as_f64()
                    .filter(|n| (*min..=*max).contains(n))
                    .ok_or("Invalid coordinates")?;
                Ok(format!("{n:.round$}"))
            }
        }
    }
}

fn https(address: &str) -> Result<Url, String> {
    let url = Url::parse(address).map_err(|e| e.to_string())?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Expected a public HTTPS address".into());
    }
    Ok(url)
}

pub(super) fn parse(data: &Value) -> Result<Service, String> {
    let service: Service = serde_json::from_value(data.clone()).map_err(|e| e.to_string())?;
    if !super::manifest::identifier(&service.id) || service.origins.is_empty() {
        return Err("Invalid service identity or origins".into());
    }
    if let Auth::Header { header } = &service.auth {
        if header.is_empty()
            || !header
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("Invalid authentication header".into());
        }
    }
    if service.does.weather.is_some() {
        for label in [
            &data["names"],
            &data["attribution"]["label"],
            &data["privacyNote"],
        ] {
            if ["en", "ko"]
                .iter()
                .any(|lang| label[*lang].as_str().is_none_or(|s| s.trim().is_empty()))
            {
                return Err("Missing localized service text".into());
            }
        }
        https(
            data["attribution"]["url"]
                .as_str()
                .ok_or("Missing attribution URL")?,
        )?;
    }
    let has_actions = !service.actions.is_empty();
    if let Some(config) = service
        .loopback()
        .filter(|cfg| has_actions || !cfg.authorize_url.is_empty())
    {
        config.validate(&service.origins)?;
        if service.does.mime.is_some() == service.does.schedule.is_some()
            || !has_actions
            || service.does.rows.is_none()
            || service.inbox_service.is_none()
        {
            return Err("Invalid loopback capability".into());
        }
        for action in &service.actions {
            let url = https(&format!("{}{}", service.origins[0], action.path))?;
            if !action.path.starts_with('/')
                || url.path() != action.path
                || !config
                    .allowed_path_prefixes
                    .iter()
                    .any(|p| action.path.starts_with(p))
            {
                return Err("Invalid capability endpoint".into());
            }
        }
    } else if service.does.mime.is_some()
        || service.does.schedule.is_some()
        || (has_actions && service.does.resources.is_none())
        || service.does.rows.is_some()
    {
        return Err("Expected loopback authentication".into());
    }
    service.validate_notifications()?;
    service.validate_cloud()?;
    for origin in &service.origins {
        let origin = &if service.uses_regional_cli() {
            origin.replace(REGION, "example-1")
        } else {
            origin.clone()
        };
        if https(origin)?.origin().ascii_serialization() != *origin {
            return Err("Invalid service origin".into());
        }
    }
    if let Some(w) = &service.does.weather {
        for endpoint in [&w.places, &w.forecast] {
            service.url(endpoint)?;
            let keys = endpoint
                .order
                .iter()
                .collect::<std::collections::BTreeSet<_>>();
            if keys != endpoint.inputs.keys().collect()
                || keys.len() != endpoint.order.len()
                || keys.is_empty()
                || !endpoint.inputs.values().all(Input::valid)
            {
                return Err("Invalid weather inputs".into());
            }
        }
        if !w.places.each.starts_with('/')
            || !w.forecast.daily.contains_key("date")
            || [&w.places.fields, &w.forecast.current, &w.forecast.daily]
                .iter()
                .any(|m| m.is_empty() || m.values().any(|p| !p.starts_with('/')))
        {
            return Err("Invalid weather mapping".into());
        }
    }
    Ok(service)
}

fn built_ins() -> &'static [Service] {
    static SERVICES: OnceLock<Vec<Service>> = OnceLock::new();
    SERVICES.get_or_init(|| {
        BUILT_INS
            .iter()
            .map(|s| {
                parse(&serde_json::from_str(s).expect("Invalid declaration JSON"))
                    .expect("Invalid built-in service")
            })
            .collect()
    })
}

fn legacy(provider: &str) -> Vec<&'static Service> {
    built_ins()
        .iter()
        .filter(|s| s.legacy_provider.as_deref() == Some(provider))
        .collect()
}

pub(crate) fn legacy_id(provider: &str) -> Option<&'static str> {
    match legacy(provider).as_slice() {
        [only] => Some(&only.id),
        _ => None,
    }
}

pub(super) fn resolve_legacy(
    fields: &serde_json::Map<String, Value>,
) -> Result<Option<&'static str>, String> {
    let Some(provider) = fields.get("provider").and_then(Value::as_str) else {
        return Ok(None);
    };
    let candidates = legacy(provider);
    if candidates.len() < 2 {
        return Ok(candidates.first().map(|s| s.id.as_str()));
    }
    let base = fields.get("baseUrl").and_then(Value::as_str);
    let actions: Vec<Action> = fields
        .get("actions")
        .and_then(|a| serde_json::from_value(a.clone()).ok())
        .unwrap_or_default();
    candidates
        .into_iter()
        .find(|s| {
            !actions.is_empty()
                && base.is_some_and(|base| actions.iter().all(|a| s.allowed(base, a)))
        })
        .map(|s| Some(s.id.as_str()))
        .ok_or_else(|| "Invalid service endpoint or action".into())
}

const REGION: &str = "{region}";

fn region<'a>(origin: &'a str, pattern: &str) -> Option<&'a str> {
    let (prefix, suffix) = pattern.split_once(REGION)?;
    origin
        .strip_prefix(prefix)?
        .strip_suffix(suffix)
        .filter(|s| {
            !s.is_empty()
                && s.len() < 50
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b == b'-' || b.is_ascii_digit())
        })
}

pub(super) fn regional_cli(
    url: &Url,
) -> Option<(&'static super::store::deployment::RegionalCli, &str, &str)> {
    let host = &url[..url::Position::BeforePath];
    built_ins().iter().find_map(|s| {
        let deployment = s.does.deployment.as_ref()?;
        Some((
            deployment.cli.as_ref()?,
            region(host, &s.origins[0])?,
            deployment.target(url.path())?,
        ))
    })
}

pub(super) fn resource_cli(method: &str) -> Option<&'static super::store::resources::Cli> {
    built_ins()
        .iter()
        .filter_map(|s| s.does.resources.as_ref()?.cli.as_ref())
        .find(|cli| cli.method == method)
}

pub(super) fn by_id(id: &str) -> Result<&'static Service, String> {
    built_ins()
        .iter()
        .find(|s| s.id == id)
        .ok_or_else(|| "Unknown service".into())
}

pub fn weather(
    id: &str,
    body: Value,
    send: impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    built_ins()
        .iter()
        .find(|s| s.does.weather.is_some())
        .ok_or("Weather is unavailable.")?
        .request(id, body, send)
}

impl Service {
    pub fn requires_auth(&self) -> bool {
        !matches!(self.auth, Auth::None)
    }

    fn endpoint(&self, id: &str) -> Result<&Endpoint, String> {
        let w = self
            .does
            .weather
            .as_ref()
            .ok_or("Missing weather capability")?;
        match id {
            "places" => Ok(&w.places),
            "forecast" => Ok(&w.forecast),
            _ => Err("Unknown weather action".into()),
        }
    }

    fn url(&self, e: &Endpoint) -> Result<Url, String> {
        let base = self.origins.get(e.origin).ok_or("Unknown origin")?;
        let url = https(&format!("{base}{}", e.path))?;
        if e.method != "GET" || url.origin().ascii_serialization() != *base || url.path() != e.path
        {
            return Err("Invalid service endpoint".into());
        }
        Ok(url)
    }

    pub(super) fn uses_regional_cli(&self) -> bool {
        self.does
            .deployment
            .as_ref()
            .is_some_and(|d| d.cli.is_some())
    }

    fn at_origin(&self, base: &str) -> bool {
        let origin = &self.origins[0];
        (base == origin && !origin.contains(REGION))
            || (self.uses_regional_cli() && region(base, origin).is_some())
    }

    fn validate_cloud(&self) -> Result<(), String> {
        let does = &self.does;
        if does.resources.is_none() && does.deployment.is_none() {
            return Ok(());
        }
        let shape = matches!(self.auth, Auth::Bearer)
            && self.origins.len() == 1
            && does.weather.is_none()
            && does.notifications.is_none();
        let regional = self.origins[0].contains(REGION) == self.uses_regional_cli();
        let valid = match (&does.resources, &does.deployment) {
            (Some(resources), None) => {
                resources.validate()?;
                matches!(self.actions.as_slice(), [only] if only.operation == Operation::Read)
            }
            (None, Some(deployment)) => {
                deployment.validate()?;
                self.actions.is_empty()
            }
            _ => false,
        };
        if !shape || !regional || !valid {
            return Err("Invalid cloud service declaration".into());
        }
        Ok(())
    }

    pub fn allowed(&self, base: &str, a: &Action) -> bool {
        if let Some(deployment) = &self.does.deployment {
            return self.at_origin(base) && deployment.allowed(a);
        }
        if !self.actions.is_empty() {
            return base == self.origins[0]
                && self.actions.iter().any(|item| {
                    item.id == a.id && item.path == a.path && item.operation == a.operation
                });
        }
        if let Some((endpoint, op)) = self.action(&a.id) {
            return a.operation == op && base == self.origins[0] && a.path == endpoint.path;
        }
        a.operation == Operation::Read
            && self
                .endpoint(&a.id)
                .is_ok_and(|e| self.origins[e.origin] == base && e.path == a.path)
    }

    pub(super) fn request(
        &self,
        id: &str,
        body: Value,
        send: impl FnMut(&HttpAction) -> Result<Value, String>,
    ) -> Result<Value, String> {
        let call = super::weather::public_request(self.url(self.endpoint(id)?)?, body);
        run_public(self, call, id, send)
    }
}

fn project(source: &Value, fields: &Fields, index: Option<usize>) -> Value {
    Value::Object(
        fields
            .iter()
            .map(|(key, path)| {
                let value = source.pointer(path).and_then(|v| match index {
                    Some(i) => v.get(i),
                    None => Some(v),
                });
                (key.clone(), value.cloned().unwrap_or_default())
            })
            .collect(),
    )
}

pub(super) fn run(
    profile: &std::path::Path,
    request_id: uuid::Uuid,
    service: &'static Service,
    mut call: HttpAction,
    id: &str,
    mut send: impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    if !service.actions.is_empty() {
        let url = https(&format!("{}{}", service.origins[0], service.path(id)?))?;
        if !call.requires_auth || call.url.origin() != url.origin() {
            return Err("Invalid authenticated capability request".into());
        }
        call.url = url;
    }
    if let Some(resources) = &service.does.resources {
        return resources.run(call, &mut send);
    }
    if let Some(deployment) = &service.does.deployment {
        if !call.requires_auth || !service.at_origin(&call.url.origin().ascii_serialization()) {
            return Err("Invalid authenticated deployment request".into());
        }
        return deployment.run(call, id, send);
    }
    if let Some(mime) = &service.does.mime {
        let args = call.body.take().unwrap_or(Value::Null);
        return super::store::mime::run_for_profile(mime, profile, &call, id, &args, &mut send);
    }
    if let Some(schedule) = &service.does.schedule {
        let args = call.body.take().unwrap_or(Value::Null);
        return super::store::schedule::run(
            schedule, service, &call, id, &args, request_id, &mut send,
        );
    }
    if service.does.notifications.is_some() {
        return service.execute(call, id, crate::clock::now(), send);
    }
    run_public(service, call, id, send)
}

fn run_public(
    service: &Service,
    mut call: HttpAction,
    id: &str,
    mut send: impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let e = service.endpoint(id)?;
    if service.requires_auth()
        || call.account.is_some()
        || call.requires_auth
        || !call.public_no_credentials
        || call.url != service.url(e)?
        || call.method != "GET"
    {
        return Err("Invalid public request".into());
    }
    let data = call.body.take().ok_or("Missing service inputs")?;
    if data.as_object().is_none_or(|o| o.len() != e.inputs.len()) {
        return Err("Invalid service inputs".into());
    }
    {
        let mut query = call.url.query_pairs_mut();
        for key in &e.order {
            let input = &e.inputs[key];
            query.append_pair(input.param(), &input.format(&data[key])?);
        }
        query.extend_pairs(&e.fixed);
    }
    let raw = send(&call)?;
    if id == "places" {
        let places: Vec<_> = raw
            .pointer(&e.each)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|p| project(p, &e.fields, None))
            .collect();
        return Ok(json!({"places":places}));
    }
    let dates = raw.pointer(&e.daily["date"]).and_then(Value::as_array);
    let daily: Vec<_> = (0..dates.map_or(0, Vec::len))
        .map(|i| project(&raw, &e.daily, Some(i)))
        .collect();
    Ok(json!({"current":project(&raw,&e.current,None),"daily":daily}))
}

#[derive(Deserialize)]
struct Prompt {
    key: String,
    pattern: Pattern,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Pattern {
    Token,
    Uuid,
}

impl Pattern {
    fn check(&self, s: &str) -> Result<String, String> {
        match self {
            Self::Uuid => uuid::Uuid::parse_str(s)
                .map(|u| u.to_string())
                .map_err(|_| "Enter a valid UUID.".into()),
            Self::Token
                if !s.is_empty()
                    && s.len() <= 256
                    && !matches!(s, "." | "..")
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')) =>
            {
                Ok(s.into())
            }
            _ => Err("Enter a valid identifier.".into()),
        }
    }
}

#[derive(Deserialize)]
struct Request {
    path: String,
    method: String,
    endpoint: Option<String>,
    #[serde(default)]
    query: Vec<(String, String)>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NameRule {
    first: char,
    last: char,
    suffix: String,
    omit_first_at: usize,
}

#[derive(Deserialize)]
struct LocalizedSuffix {
    ko: NameRule,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Feed {
    #[serde(flatten)]
    request: Request,
    each: String,
    collector: Option<Collector>,
    transport: Option<Transport>,
    search_suffixes: Option<LocalizedSuffix>,
    error_grouping: Option<ErrorGrouping>,
    pagination: Option<Pages>,
    #[serde(default)]
    skip: Vec<Skip>,
    #[serde(default)]
    take: BTreeMap<String, Extract>,
    #[serde(default)]
    title_chars: usize,
    #[serde(default)]
    url_template: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pages {
    cursor_param: String,
    has_more_at: String,
    next_cursor_at: String,
    max_pages: usize,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields, rename_all_fields = "camelCase")]
enum Skip {
    Present { present: String },
    Age { at: String, older_than_days: u32 },
}

impl Skip {
    fn excludes(&self, row: &Value, now: Option<i64>) -> bool {
        match self {
            Self::Present { present } => row
                .pointer(present)
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty()),
            Self::Age {
                at,
                older_than_days,
            } => row
                .pointer(at)
                .and_then(Value::as_str)
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                .zip(now)
                .is_some_and(|(date, t)| {
                    date.timestamp() < t - i64::from(*older_than_days) * 86400
                }),
        }
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Extract {
    Pointer(String),
    Fallback(Vec<String>),
    Join {
        join: String,
        paths: Vec<String>,
        limit: usize,
    },
}

fn first<'a>(v: &'a Value, paths: &[String]) -> Option<&'a str> {
    paths.iter().find_map(|p| {
        v.pointer(p)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
    })
}

impl Extract {
    fn read(&self, row: &Value) -> Value {
        match self {
            Self::Pointer(p) => row.pointer(p).cloned().unwrap_or_default(),
            Self::Fallback(paths) => Value::from(first(row, paths)),
            Self::Join { join, paths, limit } => Value::String(
                row.pointer(join)
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .take(*limit)
                    .filter_map(|v| first(v, paths))
                    .collect(),
            ),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reply {
    #[serde(flatten)]
    request: Request,
    source_field: Option<String>,
    target_field: String,
    target_pattern: Pattern,
    text_field: String,
    blocks: Option<Blocks>,
    body: Value,
    remembered_send_permission: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Blocks {
    pointer: String,
    max_items: usize,
    max_chars: usize,
    item: Value,
}

fn render(template: &Value, target: &str, reply_target: &str, text: &Value) -> Value {
    match template {
        Value::String(s) => match s.as_str() {
            "{{target}}" => Value::from(target),
            "{{replyTarget}}" => Value::from(reply_target),
            "{{text}}" => text.clone(),
            _ => template.clone(),
        },
        Value::Object(m) => Value::Object(
            m.iter()
                .map(|(k, v)| (k.clone(), render(v, target, reply_target, text)))
                .collect(),
        ),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|v| render(v, target, reply_target, text))
                .collect(),
        ),
        _ => template.clone(),
    }
}

impl Reply {
    fn arguments(&self, source: &str, target: &str, text: &str) -> Value {
        let content = match &self.blocks {
            Some(blocks) => Value::Array(vec![render(
                &blocks.item,
                source,
                target,
                &Value::from(text),
            )]),
            None => Value::from(text),
        };
        let mut args = json!({&self.target_field:target,&self.text_field:content});
        if let Some(key) = &self.source_field {
            args[key] = Value::from(source);
        }
        args
    }

    fn payload(&self, source: &str, args: &Value) -> Result<Value, String> {
        let target = self.target_pattern.check(
            args[&self.target_field]
                .as_str()
                .ok_or("Missing reply target")?,
        )?;
        let input = &args[&self.text_field];
        let message = |s: &Value| {
            s.as_str()
                .filter(|v| !v.trim().is_empty() && v.len() <= 16000)
                .map(String::from)
                .ok_or("Enter a reply of up to 16 KB.")
        };
        let text = if let Some(blocks) = &self.blocks {
            let list = input
                .as_array()
                .filter(|a| (1..=blocks.max_items).contains(&a.len()))
                .ok_or("Invalid number of reply blocks")?;
            let mut items = Vec::new();
            for part in list {
                let content = message(part.pointer(&blocks.pointer).ok_or("Missing reply text")?)?;
                if content.chars().count() > blocks.max_chars {
                    return Err("Reply block too long".into());
                }
                items.push(render(&blocks.item, source, &target, &Value::from(content)));
            }
            Value::Array(items)
        } else {
            Value::String(message(input)?)
        };
        Ok(render(&self.body, source, &target, &text))
    }
}

fn expand(template: &str, target: &str, id: &str) -> Result<Url, String> {
    let (base, query) = template.split_once('?').unwrap_or((template, ""));
    let (host, path) = base
        .strip_prefix("https://")
        .and_then(|rest| rest.split_once('/'))
        .ok_or("Missing HTTPS path")?;
    let mut url = https(&format!("https://{host}"))?;
    let compact = target.replace('-', "");
    let replace = |s: &str| match s {
        "{{target}}" => target.to_owned(),
        "{{targetCompact}}" => compact.clone(),
        "{{id}}" => id.to_owned(),
        _ => s.to_owned(),
    };
    {
        let mut segments = url.path_segments_mut().map_err(|_| "Invalid endpoint")?;
        segments.clear();
        for segment in path.split('/') {
            let part = replace(segment);
            if part == "." || part == ".." {
                return Err("Invalid path segment".into());
            }
            segments.push(&part);
        }
    }
    if !query.is_empty() {
        for pair in query.split('&') {
            let (key, value) = pair.split_once('=').ok_or("Invalid query field")?;
            url.query_pairs_mut().append_pair(key, &replace(value));
        }
    }
    Ok(url)
}

pub(super) fn oauth(key: &str) -> Option<(&'static str, &'static str, &'static OAuthConfig)> {
    let mut matches = built_ins().iter().filter_map(|service| {
        let config = service.loopback()?;
        let (key, _) = config.scope_sets.get_key_value(key)?;
        Some((key.as_str(), service.id.as_str(), config))
    });
    let found = matches.next()?;
    matches.next().is_none().then_some(found)
}

pub(super) fn desktop_oauth() -> impl Iterator<Item = &'static OAuthConfig> {
    built_ins().iter().filter_map(Service::loopback)
}

pub fn inbox_service(id: &str) -> Option<&'static str> {
    let service = by_id(id).ok()?;
    if !service.has_feed() {
        return None;
    }
    service.inbox_service.as_deref()
}

pub fn notification(id: &str) -> Option<&'static Service> {
    built_ins()
        .iter()
        .find(|s| s.inbox_service.as_deref() == Some(id) && s.has_feed())
}

pub fn phone_account(manifest: &Value) -> bool {
    manifest["service"]
        .as_str()
        .or_else(|| manifest["provider"].as_str())
        .and_then(notification)
        .is_some_and(|s| {
            matches!(
                &s.auth,
                Auth::Interactive {
                    flow: Some(Transport::MtprotoPhone)
                }
            )
        })
}

impl Service {
    fn loopback(&self) -> Option<&OAuthConfig> {
        match &self.auth {
            Auth::OAuth2Loopback(config) => Some(config),
            _ => None,
        }
    }

    fn has_feed(&self) -> bool {
        self.does.notifications.is_some() || self.does.rows.is_some()
    }

    pub fn is_schedule(&self) -> bool {
        self.does.schedule.is_some()
    }

    pub(crate) fn mail_fields(&self) -> Option<&super::store::mime::Mime> {
        self.does.mime.as_ref()
    }

    pub(super) fn path(&self, id: &str) -> Result<&str, String> {
        self.actions
            .iter()
            .find(|a| a.id == id)
            .map(|a| a.path.as_str())
            .ok_or_else(|| "Unknown service action".into())
    }

    pub fn error_grouping(&self) -> Option<&ErrorGrouping> {
        self.does.notifications.as_ref()?.error_grouping.as_ref()
    }

    pub fn rows<'a>(&self, raw: &'a Value) -> Result<&'a Value, String> {
        if let Some(path) = &self.does.rows {
            return raw
                .pointer(path)
                .ok_or_else(|| "Missing notification rows".into());
        }
        if self.personal_feed().is_some() {
            return collectors::rows(raw);
        }
        raw.pointer(
            &self
                .does
                .notifications
                .as_ref()
                .ok_or("Missing notifications")?
                .each,
        )
        .ok_or_else(|| "Missing notification rows".into())
    }

    fn personal_feed(&self) -> Option<&LocalizedSuffix> {
        let feed = self.does.notifications.as_ref()?;
        feed.collector.as_ref()?;
        feed.search_suffixes.as_ref()
    }

    pub fn asks_target(&self) -> bool {
        self.ask.iter().any(|a| a.key == "target")
            || self
                .does
                .notifications
                .as_ref()
                .is_some_and(|f| f.transport.is_some())
    }

    pub fn accepts(&self, auth: &super::manifest::Auth) -> bool {
        use super::manifest::Auth as Credential;
        match (&self.auth, auth) {
            (Auth::Header { header }, Credential::Header { header: name }) => header == name,
            (
                Auth::None
                | Auth::Bearer
                | Auth::OAuth2Loopback(_)
                | Auth::Interactive { .. }
                | Auth::Header { .. },
                Credential::Bearer,
            ) => true,
            _ => false,
        }
    }

    pub fn remembers_send(&self, action: &str) -> bool {
        if let Some(config) = &self.does.mime {
            return config.remembered_send_permission && action == "send";
        }
        action == "reply" && self.remembered_send_permission()
    }

    fn remembered_send_permission(&self) -> bool {
        self.does
            .reply
            .as_ref()
            .is_some_and(|r| r.remembered_send_permission)
    }

    fn action(&self, id: &str) -> Option<(&Request, Operation)> {
        match id {
            "collect" => Some((&self.does.notifications.as_ref()?.request, Operation::Read)),
            "reply" => Some((&self.does.reply.as_ref()?.request, Operation::Create)),
            _ => None,
        }
    }

    fn validate_notifications(&self) -> Result<(), String> {
        let Some(feed) = &self.does.notifications else {
            if self.does.reply.is_some() {
                return Err("Reply requires notifications".into());
            }
            return Ok(());
        };
        if feed.collector.is_some()
            || feed.transport.is_some()
            || feed.error_grouping.is_some()
            || feed.search_suffixes.is_some()
        {
            if !feed.take.is_empty()
                || !feed.skip.is_empty()
                || feed.pagination.is_some()
                || !self.headers.is_empty()
                || feed.request.endpoint.is_some()
                || !feed.request.query.is_empty()
            {
                return Err("Choose either a request template or an isolated handler".into());
            }
            let valid = match (&feed.collector, &feed.transport, &self.auth) {
                (Some(Collector::PersonalFeed), None, Auth::Bearer) => {
                    collectors::allowed(
                        &feed.request.path,
                        self.does
                            .reply
                            .as_ref()
                            .map(|r| (r.request.path.as_str(), r.request.method.as_str())),
                    ) && self.personal_feed().is_some()
                        && feed.error_grouping.is_none()
                }
                (
                    None,
                    Some(Transport::MtprotoPhone),
                    Auth::Interactive {
                        flow: Some(Transport::MtprotoPhone),
                    },
                ) => {
                    self.does.reply.is_none()
                        && feed.search_suffixes.is_none()
                        && self.error_grouping().is_some()
                        && super::phone_transport::endpoint(&self.origins[0], &feed.request.path)
                }
                _ => false,
            };
            if !valid
                || feed.request.method != "GET"
                || self.inbox_service.as_deref() != Some(self.id.as_str())
            {
                return Err("Invalid isolated notification handler".into());
            }
            return Ok(());
        }
        let invalid = !(1..=250).contains(&feed.title_chars)
            || self.ask.iter().filter(|q| q.key == "target").count() != 1
            || self
                .inbox_service
                .as_deref()
                .is_none_or(|name| !super::manifest::identifier(name))
            || !feed.each.starts_with('/')
            || feed.each[1..].contains('/')
            || ["id", "sender", "body", "target"]
                .iter()
                .any(|key| !feed.take.contains_key(*key))
            || feed.pagination.as_ref().is_some_and(|p| {
                !(1..=100).contains(&p.max_pages)
                    || p.cursor_param.trim().is_empty()
                    || !p.has_more_at.starts_with('/')
                    || !p.next_cursor_at.starts_with('/')
            })
            || !matches!(self.auth, Auth::Header { .. } | Auth::Bearer);
        if invalid {
            return Err("Invalid notification declaration".into());
        }
        for (name, value) in &self.headers {
            if name.is_empty()
                || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                || value.chars().any(char::is_control)
                || ["authorization", "cookie", "host", "proxy-authorization"]
                    .iter()
                    .any(|k| name.eq_ignore_ascii_case(k))
                || matches!(&self.auth,Auth::Header{header} if header.eq_ignore_ascii_case(name))
            {
                return Err("Invalid fixed header".into());
            }
        }
        for id in ["collect", "reply"] {
            if let Some((r, op)) = self.action(id) {
                if !r.path.starts_with('/')
                    || r.path.starts_with("//")
                    || r.method != if op == Operation::Read { "GET" } else { "POST" }
                {
                    return Err("Invalid notification method or path".into());
                }
                self.request_url(r, "example")?;
            }
        }
        expand(&feed.url_template, "example", "item")?;
        Ok(())
    }

    fn request_url(&self, r: &Request, target: &str) -> Result<Url, String> {
        let base = &self.origins[0];
        let path = r.endpoint.as_ref().unwrap_or(&r.path);
        let mut url = expand(&format!("{base}{path}"), target, "")?;
        if url.origin().ascii_serialization() != *base {
            return Err("Invalid endpoint origin".into());
        }
        for (key, value) in &r.query {
            let value = if value == "{{target}}" { target } else { value };
            url.query_pairs_mut().append_pair(key, value);
        }
        Ok(url)
    }

    pub fn normalize(&self, source: &str, raw: &Value) -> Result<Option<Value>, String> {
        let feed = self
            .does
            .notifications
            .as_ref()
            .ok_or("Missing notifications")?;
        if self.personal_feed().is_some() {
            return collectors::normalize(source, raw);
        }
        if feed.skip.iter().any(|rule| rule.excludes(raw, None)) {
            return Ok(None);
        }
        let mut row = Value::Object(
            feed.take
                .iter()
                .map(|(key, field)| (key.clone(), field.read(raw)))
                .collect(),
        );
        let id = row["id"].as_str().unwrap_or_default();
        let title = row["body"]
            .as_str()
            .unwrap_or_default()
            .chars()
            .take(feed.title_chars)
            .collect::<String>();
        let valid = self.ask.iter().all(|q| q.pattern.check(source).is_ok());
        if valid && !source.is_empty() && !id.is_empty() {
            row["url"] = Value::from(expand(&feed.url_template, source, id)?.to_string());
        }
        row["title"] = Value::from(title);
        Ok(Some(row))
    }

    pub fn reply(&self, source: &str, target: &str, text: &str) -> Result<Value, String> {
        let reply = self.does.reply.as_ref().ok_or("Replies unavailable")?;
        let (source, target) = if self.personal_feed().is_some() {
            collectors::destination(source, target)?
        } else {
            (source, target)
        };
        Ok(reply.arguments(source, target, text))
    }

    pub(super) fn execute(
        &self,
        mut call: HttpAction,
        id: &str,
        now: i64,
        mut send: impl FnMut(&HttpAction) -> Result<Value, String>,
    ) -> Result<Value, String> {
        let (request, op) = self.action(id).ok_or("Unknown notification action")?;
        if !call.requires_auth
            || call.public_no_credentials
            || !self.accepts(&call.auth)
            || call.url.as_str() != format!("{}{}", self.origins[0], request.path)
        {
            return Err("Invalid authenticated request".into());
        }
        if let Some(Transport::MtprotoPhone) = self
            .does
            .notifications
            .as_ref()
            .and_then(|f| f.transport.as_ref())
        {
            return super::phone_transport::request(call, send);
        }
        if let Some(suffix) = self.personal_feed() {
            let args = call.body.take().unwrap_or(Value::Null);
            return collectors::run(&suffix.ko, &call, id, &args, now, &mut send);
        }
        let args = call.body.take().ok_or("Missing service inputs")?;
        let write = op == Operation::Create;
        let key = if write {
            self.does
                .reply
                .as_ref()
                .and_then(|r| r.source_field.as_deref())
        } else {
            Some("target")
        };
        let mut source = String::new();
        if let Some(key) = key {
            let raw = args[key].as_str().ok_or("Missing target")?;
            source = self
                .ask
                .iter()
                .find(|q| q.key == "target")
                .ok_or("Unknown input")?
                .pattern
                .check(raw)?;
        }
        call.url = self.request_url(request, &source)?;
        call.headers.extend(self.headers.clone());
        if write {
            call.method = "POST";
            call.body = Some(
                self.does
                    .reply
                    .as_ref()
                    .ok_or("Missing reply")?
                    .payload(&source, &args)?,
            );
            return send(&call);
        }
        call.method = "GET";
        let feed = self
            .does
            .notifications
            .as_ref()
            .ok_or("Missing notification feed")?;
        let mut seen = std::collections::BTreeSet::new();
        let mut rows = Vec::new();
        let base = call.url.clone();
        for _ in 0..feed.pagination.as_ref().map_or(1, |p| p.max_pages) {
            let mut raw = send(&call)?;
            let list = raw
                .pointer_mut(&feed.each)
                .and_then(Value::as_array_mut)
                .ok_or("Invalid notification list")?;
            list.retain(|row| !feed.skip.iter().any(|s| s.excludes(row, Some(now))));
            let Some(pages) = &feed.pagination else {
                return Ok(raw);
            };
            if rows.len() + list.len() > 1000 {
                return Err("Notification page exceeds 1,000 items".into());
            }
            rows.append(list);
            if raw.pointer(&pages.has_more_at) != Some(&Value::Bool(true)) {
                let mut result = json!({});
                let key = feed
                    .each
                    .trim_start_matches('/')
                    .replace("~1", "/")
                    .replace("~0", "~");
                result[key] = Value::Array(rows);
                return Ok(result);
            }
            let cursor = raw
                .pointer(&pages.next_cursor_at)
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty() && s.len() <= 1024)
                .ok_or("Missing page cursor")?;
            if !seen.insert(cursor.to_owned()) {
                return Err("Repeated page cursor".into());
            }
            call.url = base.clone();
            call.url
                .query_pairs_mut()
                .append_pair(&pages.cursor_param, cursor);
        }
        Err("Too many notification pages".into())
    }
}
