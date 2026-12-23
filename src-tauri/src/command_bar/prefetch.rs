//! Name matches looked up while a request is being typed.
use serde_json::Value;
use std::{sync::Mutex, time::Duration};
use tauri::Webview;

const TYPING_BUDGET: Duration = Duration::from_secs(2);
const SENDING_BUDGET: Duration = Duration::from_millis(400);

pub(super) struct Prefetch {
    latest: u64,
    ready: Option<(String, Vec<Value>)>,
}

static FOUND: Mutex<Prefetch> = Mutex::new(Prefetch::new());

impl Prefetch {
    pub(super) const fn new() -> Self {
        Self {
            latest: 0,
            ready: None,
        }
    }

    /// A newer text makes every earlier lookup stale.
    pub(super) fn begin(&mut self) -> u64 {
        self.latest = self.latest.wrapping_add(1);
        self.ready = None;
        self.latest
    }

    pub(super) fn finish(&mut self, ticket: u64, text: String, found: Vec<Value>) {
        if ticket == self.latest {
            self.ready = Some((text, found));
        }
    }

    pub(super) fn take(&mut self, text: &str) -> Option<Vec<Value>> {
        self.latest = self.latest.wrapping_add(1);
        self.ready
            .take()
            .filter(|(looked_up, _)| looked_up == text.trim())
            .map(|(_, found)| found)
    }
}

fn runs_here() -> bool {
    !crate::dev::isolated() && std::env::var_os("T2E_PROFILE_ROOT").is_none()
}

#[tauri::command]
pub async fn command_bar_prefetch(view: Webview, text: String) -> Result<(), String> {
    super::owner(&view)?;
    let text = text.trim().to_owned();
    let ticket = FOUND.lock().map_err(crate::err)?.begin();
    if text.is_empty() || text.len() > 64000 || !runs_here() {
        return Ok(());
    }
    let wanted = text.clone();
    let found = tauri::async_runtime::spawn_blocking(move || {
        crate::agent_desktop::suggested(&wanted, TYPING_BUDGET)
    })
    .await
    .map_err(crate::err)?;
    FOUND
        .lock()
        .map_err(crate::err)?
        .finish(ticket, text, found);
    Ok(())
}

/// The matches for a request that is being sent: the ready ones, or a short lookup.
pub(super) fn found(text: &str) -> Vec<Value> {
    let ready = FOUND.lock().ok().and_then(|mut found| found.take(text));
    ready.unwrap_or_else(|| crate::agent_desktop::suggested(text, SENDING_BUDGET))
}
