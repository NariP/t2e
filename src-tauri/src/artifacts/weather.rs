use super::{
    execution::HttpAction,
    manifest::{Action, Operation},
};
use serde::Deserialize;
use serde_json::Value;
pub fn request(
    id: &str,
    body: Value,
    send: impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let address = match id {
        "places" => "https://geocoding-api.open-meteo.com/v1/search",
        "forecast" => "https://api.open-meteo.com/v1/forecast",
        _ => return Err("Unknown weather operation".into()),
    };
    let call = HttpAction {
        auth: Default::default(),
        response: Default::default(),
        own_server: false,
        oracle_cli: false,
        public_no_credentials: true,
        url: url::Url::parse(address).map_err(|e| e.to_string())?,
        organization: String::new(),
        connector_id: String::new(),
        account: None,
        requires_auth: false,
        method: "GET",
        etag: None,
        headers: vec![],
        body: Some(body),
    };
    run(call, id, send)
}
pub(super) fn allowed(base: &str, a: &Action) -> bool {
    a.operation == Operation::Read
        && matches!(
            (base, a.id.as_str(), a.path.as_str()),
            (
                "https://geocoding-api.open-meteo.com",
                "places",
                "/v1/search"
            ) | ("https://api.open-meteo.com", "forecast", "/v1/forecast")
        )
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Place {
    query: String,
    language: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Coordinates {
    latitude: f64,
    longitude: f64,
}
pub(super) fn run(
    mut call: HttpAction,
    id: &str,
    mut send: impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    if call.account.is_some() || call.requires_auth {
        return Err("Open-Meteo public endpoints do not use account credentials".into());
    }
    let data = call.body.take().ok_or("Enter a place or coordinates")?;
    match id {
        "places" => {
            let place: Place = serde_json::from_value(data).map_err(|_| "Invalid place query")?;
            let name = place.query.trim();
            if !(2..=120).contains(&name.chars().count())
                || !["ko", "en"].contains(&place.language.as_str())
            {
                return Err("Enter a location name of at least two characters".into());
            }
            call.url
                .query_pairs_mut()
                .append_pair("name", name)
                .append_pair("language", &place.language)
                .append_pair("count", "5");
        }
        "forecast" => {
            let c: Coordinates = serde_json::from_value(data).map_err(|_| "Invalid coordinates")?;
            if !(-90.0..=90.0).contains(&c.latitude) || !(-180.0..=180.0).contains(&c.longitude) {
                return Err("Coordinates are outside the Earth".into());
            }
            call.url
                .query_pairs_mut()
                .append_pair("latitude", &format!("{:.2}", c.latitude))
                .append_pair("longitude", &format!("{:.2}", c.longitude))
                .append_pair(
                    "current",
                    "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
                )
                .append_pair(
                    "daily",
                    "temperature_2m_max,temperature_2m_min,precipitation_probability_max",
                )
                .append_pair("forecast_days", "3")
                .append_pair("timezone", "auto");
        }
        _ => return Err("Unknown weather operation".into()),
    }
    send(&call)
}
