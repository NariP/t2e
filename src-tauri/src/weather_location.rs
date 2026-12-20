use serde_json::{json, Value};

#[tauri::command(async)]
pub fn weather_places(query: String, language: String) -> Result<Value, String> {
    crate::artifacts::weather::request(
        "places",
        json!({"query":query,"language":language}),
        |call| crate::artifacts::send_http(call, None),
    )
}
#[tauri::command(async)]
pub fn weather_forecast(latitude: f64, longitude: f64) -> Result<Value, String> {
    crate::artifacts::weather::request(
        "forecast",
        json!({"latitude":latitude,"longitude":longitude}),
        |call| crate::artifacts::send_http(call, None),
    )
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize)]
pub struct NativeLocation {
    pub latitude: f64,
    pub longitude: f64,
}

#[cfg(target_os = "macos")]
mod location {
    use super::NativeLocation;
    use std::{
        collections::HashMap,
        sync::{
            atomic::{AtomicU64, Ordering},
            mpsc::{sync_channel, SyncSender},
            Mutex, OnceLock,
        },
        time::Duration,
    };
    type Result<T> = std::result::Result<T, String>;
    type Receivers = Mutex<HashMap<u64, SyncSender<Result<NativeLocation>>>>;
    static WAITING: OnceLock<Receivers> = OnceLock::new();
    static NEXT: AtomicU64 = AtomicU64::new(1);
    extern "C" {
        fn t2e_weather_location(
            id: u64,
            allow_prompt: i32,
            callback: extern "C" fn(u64, i32, f64, f64),
        );
    }
    extern "C" fn resolved(id: u64, status: i32, lat: f64, lon: f64) {
        let Some(tx) = WAITING.get().and_then(|m| m.lock().ok()?.remove(&id)) else {
            return;
        };
        let answer=match status{
            0 if (-90.0..=90.0).contains(&lat)&&(-180.0..=180.0).contains(&lon)=>Ok(NativeLocation { latitude: lat, longitude: lon }),
            1=>Err("Location access was denied. Choose a place or allow t2e in macOS Location Services.".into()),
            _=>Err("A recent Mac location was unavailable. Search for a place or try again.".into())
        };
        let _ = tx.send(answer);
    }
    pub(super) fn get(allow_prompt: bool) -> Result<NativeLocation> {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = sync_channel(1);
        let pending = WAITING.get_or_init(Default::default);
        pending
            .lock()
            .map_err(|_| "Location state unavailable")?
            .insert(id, tx);
        unsafe { t2e_weather_location(id, i32::from(allow_prompt), resolved) };
        let response = rx.recv_timeout(Duration::from_secs(25));
        pending
            .lock()
            .map_err(|_| "Location state unavailable")?
            .remove(&id);
        response.map_err(|_| "Timed out obtaining Mac location")?
    }
}
pub fn current(allow_prompt: bool) -> Result<Value, String> {
    serde_json::to_value(coordinates(allow_prompt)?).map_err(crate::err)
}

fn coordinates(allow_prompt: bool) -> Result<NativeLocation, String> {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Mac location is unavailable in this isolated profile".into());
    }
    #[cfg(target_os = "macos")]
    {
        location::get(allow_prompt)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = allow_prompt;
        Err("Current location requires macOS".into())
    }
}
#[tauri::command]
pub async fn weather_location(allow_prompt: Option<bool>) -> Result<NativeLocation, String> {
    tauri::async_runtime::spawn_blocking(move || coordinates(allow_prompt.unwrap_or(true)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
#[test]
fn weather_location_wire_has_latitude_and_longitude_only() {
    let fix = NativeLocation {
        latitude: 36.1,
        longitude: 127.2,
    };
    assert_eq!(
        serde_json::to_value(fix).unwrap(),
        json!({"latitude":36.1,"longitude":127.2})
    );
}
