use super::Result;
use crate::artifacts::{send_http, services::weather, HttpAction};
use serde_json::{json, Value};

type Send<'a> = &'a mut dyn FnMut(&HttpAction) -> Result<Value>;

pub(super) fn places(args: &Value) -> Result<Value> {
    places_with(args, &mut |call| send_http(call, None))
}

pub(super) fn forecast(args: &Value) -> Result<Value> {
    forecast_with(args, &mut |call| send_http(call, None), &|| {
        crate::weather_location::current(false)
    })
}

pub(super) fn places_with(args: &Value, send: Send) -> Result<Value> {
    let query = args["query"].as_str().unwrap_or("").trim();
    let language = args["language"].as_str().unwrap_or("ko");
    let found = weather("places", json!({"query":query,"language":language}), send)?;
    let places: Vec<Value> = found["places"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["latitude"].is_number() && p["longitude"].is_number())
        .map(|p| {
            let mut place = json!({
                "name": p["name"], "country": p["country"],
                "latitude": p["latitude"], "longitude": p["longitude"],
            });
            if p["admin"].is_string() {
                place["admin1"] = p["admin"].clone();
            }
            place
        })
        .collect();
    Ok(json!({ "places": places }))
}

fn rounded(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

pub(super) fn forecast_with(
    args: &Value,
    send: Send,
    locate: &dyn Fn() -> Result<Value>,
) -> Result<Value> {
    let given = (args["latitude"].as_f64(), args["longitude"].as_f64());
    let here = args["currentLocation"] == true;
    let (latitude, longitude) = match (here, given) {
        (true, (None, None)) => {
            let fix = locate()?;
            match (fix["latitude"].as_f64(), fix["longitude"].as_f64()) {
                (Some(lat), Some(lon)) => (lat, lon),
                _ => return Err("A recent Mac location was unavailable.".into()),
            }
        }
        (true, _) => {
            return Err("Use either currentLocation:true or latitude and longitude.".into())
        }
        (false, (Some(lat), Some(lon))) => (lat, lon),
        (false, _) => return Err(
            "Give latitude and longitude (find them with weather_places), or currentLocation:true."
                .into(),
        ),
    };
    let forecast = weather(
        "forecast",
        json!({"latitude":latitude,"longitude":longitude}),
        send,
    )?;
    let mut location = json!({
        "source": if here { "currentMac" } else { "coordinates" },
        "latitude": rounded(latitude),
        "longitude": rounded(longitude),
    });
    let name = args["name"].as_str().map(str::trim).unwrap_or("");
    if !here && !name.is_empty() {
        location["name"] = json!(name.chars().take(120).collect::<String>());
    }
    Ok(json!({
        "forecast": forecast,
        "checkedAt": crate::clock::moment().to_rfc3339(),
        "location": location,
    }))
}

#[cfg(test)]
#[path = "weather_tests.rs"]
mod tests;
