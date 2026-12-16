use super::{field, Device, Result, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

#[derive(PartialEq)]
pub(super) struct Review {
    device: String,
    org: String,
    service: String,
    target: String,
}

struct Pending {
    owner: Review,
    token: String,
    expires: Instant,
}

static PENDING: LazyLock<Mutex<HashMap<Uuid, Pending>>> = LazyLock::new(Mutex::default);

impl Review {
    pub(super) fn new(device: &Device, org: &str, service: &str, target: &str) -> Self {
        Self {
            device: device.id.clone(),
            org: org.into(),
            service: service.into(),
            target: target.into(),
        }
    }
    pub(super) fn issue(self, mut prepared: Value, key: &str) -> Result<Value> {
        let token = field(&prepared, key)?.to_owned();
        let ttl = if key == "ticket" {
            let expires = prepared["expiresAt"].as_i64().ok_or("Missing expiry")?;
            let ms = expires.saturating_sub(chrono::Utc::now().timestamp_millis());
            if ms <= 0 {
                return Err("Expired review".into());
            }
            Duration::from_millis(ms as u64)
        } else {
            Duration::from_secs(600)
        };
        let mut pending = PENDING.lock().map_err(|_| "Review unavailable")?;
        let now = Instant::now();
        pending.retain(|_, v| v.expires > now);
        if pending.len() >= 512 {
            return Err("Too many pending reviews".into());
        }
        let id = Uuid::new_v4();
        pending.insert(
            id,
            Pending {
                owner: self,
                token,
                expires: now + ttl.min(Duration::from_secs(600)),
            },
        );
        prepared[key] = Value::String(id.to_string());
        Ok(prepared)
    }
    pub(super) fn take(self, id: &str) -> Result<String> {
        let mut pending = PENDING.lock().map_err(|_| "Review unavailable")?;
        let id = Uuid::parse_str(id).map_err(|_| "Invalid review")?;
        if !pending
            .get(&id)
            .is_some_and(|p| p.owner == self && p.expires > Instant::now())
        {
            return Err("Review unavailable".into());
        }
        Ok(pending.remove(&id).ok_or("Review unavailable")?.token)
    }
}
