use super::*;
use crate::artifacts::HttpAction;
use std::cell::RefCell;

fn open_meteo(action: &HttpAction) -> Result<Value> {
    match action.url.host_str() {
        Some("geocoding-api.open-meteo.com") => Ok(json!({"results":[
            {"id":1,"name":"Seoul","country":"South Korea","admin1":"Seoul","latitude":37.566,"longitude":126.9784,"elevation":38,"timezone":"Asia/Seoul"}
        ]})),
        Some("api.open-meteo.com") => Ok(json!({
            "current":{"time":"2026-12-09T12:00","temperature_2m":15,"apparent_temperature":14,"wind_speed_10m":7,"weather_code":1},
            "daily":{"time":["2026-12-09","2026-12-10","2026-12-11"],"temperature_2m_max":[16,12,9],"temperature_2m_min":[8,5,2],"precipitation_probability_max":[10,40,70]}
        })),
        _ => Err("Unexpected weather host".into()),
    }
}

fn no_location() -> Result<Value> {
    panic!("the Mac location must not be read unless asked")
}

#[test]
fn a_place_is_found_by_name_with_its_coordinates() {
    let sent = RefCell::new(vec![]);
    let found = places_with(&json!({"query":"Seoul"}), &mut |call| {
        sent.borrow_mut().push(call.url.to_string());
        open_meteo(call)
    })
    .unwrap();
    assert_eq!(
        found,
        json!({"places":[{"name":"Seoul","country":"South Korea","admin1":"Seoul","latitude":37.566,"longitude":126.9784}]})
    );
    assert_eq!(
        sent.borrow().as_slice(),
        ["https://geocoding-api.open-meteo.com/v1/search?name=Seoul&language=ko&count=5"]
    );
    let english = places_with(&json!({"query":"Busan","language":"en"}), &mut |call| {
        assert!(call.url.as_str().contains("language=en"));
        Ok(json!({}))
    })
    .unwrap();
    assert_eq!(english, json!({"places":[]}));
}

#[test]
fn a_too_short_place_name_is_refused_before_any_request() {
    let mut send = |_: &HttpAction| -> Result<Value> { panic!("no request expected") };
    assert!(places_with(&json!({"query":"x"}), &mut send).is_err());
    assert!(places_with(&json!({}), &mut send).is_err());
}

#[test]
fn coordinates_give_current_weather_and_a_three_day_forecast() {
    let sent = RefCell::new(vec![]);
    let read = forecast_with(
        &json!({"latitude":37.566,"longitude":126.9784,"name":"Seoul"}),
        &mut |call| {
            sent.borrow_mut().push(call.url.to_string());
            open_meteo(call)
        },
        &no_location,
    )
    .unwrap();
    assert_eq!(read["forecast"]["current"]["temperature_2m"], 15);
    assert_eq!(
        read["forecast"]["daily"]["time"].as_array().unwrap().len(),
        3
    );
    assert_eq!(
        read["location"],
        json!({"source":"coordinates","latitude":37.57,"longitude":126.98,"name":"Seoul"})
    );
    assert!(read["checkedAt"].as_str().is_some_and(|t| t.len() > 10));
    assert_eq!(sent.borrow().len(), 1);
    assert!(sent.borrow()[0]
        .starts_with("https://api.open-meteo.com/v1/forecast?latitude=37.57&longitude=126.98"));
}

#[test]
fn the_current_mac_location_is_used_only_when_asked_and_a_failure_is_a_plain_error() {
    let read = forecast_with(&json!({"currentLocation":true}), &mut open_meteo, &|| {
        Ok(json!({"latitude":35.1796,"longitude":129.0756}))
    })
    .unwrap();
    assert_eq!(
        read["location"],
        json!({"source":"currentMac","latitude":35.18,"longitude":129.08})
    );
    let mut send = |_: &HttpAction| -> Result<Value> { panic!("no request expected") };
    let denied = forecast_with(&json!({"currentLocation":true}), &mut send, &|| {
        Err("Location access was denied.".into())
    });
    assert_eq!(denied.unwrap_err(), "Location access was denied.");
    assert!(forecast_with(&json!({}), &mut send, &no_location).is_err());
    assert!(forecast_with(
        &json!({"latitude":91.0,"longitude":0.0}),
        &mut send,
        &no_location
    )
    .is_err());
    assert!(forecast_with(
        &json!({"currentLocation":true,"latitude":1.0,"longitude":1.0}),
        &mut send,
        &no_location
    )
    .is_err());
}
