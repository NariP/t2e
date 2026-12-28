use super::{
    manifest::{Action, Operation},
    HttpAction,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::OnceLock};
use url::Url;

include!("../../declarations/services/index.rs");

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
    OAuth2Loopback,
    Interactive,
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
}

#[derive(Deserialize)]
struct Capabilities {
    weather: Option<Weather>,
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
    for origin in &service.origins {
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

pub(super) fn legacy_id(provider: &str) -> Option<&'static str> {
    built_ins()
        .iter()
        .find(|s| s.legacy_provider.as_deref() == Some(provider))
        .map(|s| s.id.as_str())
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

    pub fn allowed(&self, base: &str, a: &Action) -> bool {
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
        run(self, call, id, send)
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
