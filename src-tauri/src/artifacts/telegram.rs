use super::HttpAction;
use crate::{
    organizations::vault::{self, Keychain},
    profile::ProfileRoot,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;
mod transport;
const TYPE: &str = "t2e.telegram.v1";
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    Begin {
        label: String,
        api_id: i32,
        api_hash: String,
        phone: String,
    },
    Answer {
        id: Uuid,
        value: String,
    },
    Consent {
        id: Uuid,
        peers: Vec<String>,
        direct: bool,
    },
    Cancel {
        id: Uuid,
    },
}
struct Flow {
    root: PathBuf,
    org: String,
    connector: Uuid,
    label: String,
    created: Instant,
    stage: String,
    connection: Value,
    choices: Value,
}
#[derive(Default)]
pub struct Logins(Mutex<BTreeMap<Uuid, Arc<Mutex<Flow>>>>);
impl Flow {
    fn advance(&mut self, id: Uuid, value: Value) -> Result<Value, String> {
        let stage = value["stage"]
            .as_str()
            .ok_or("Invalid Telegram sign-in stage")?;
        if !matches!(stage, "code" | "password" | "consent") {
            return Err("Invalid Telegram sign-in stage".into());
        }
        let session = value["session"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() < 32_000)
            .ok_or("Invalid Telegram session")?;
        self.connection["session"] = json!(session);
        if stage == "code" {
            self.connection["phoneCodeHash"] = json!(value["phoneCodeHash"]
                .as_str()
                .ok_or("Missing Telegram code reference")?);
        }
        if stage == "consent" {
            self.choices = json!(value["choices"]
                .as_array()
                .filter(|s| s.len() <= 100)
                .ok_or("Invalid Telegram conversation selection")?);
        }
        self.stage = stage.into();
        Ok(json!({"id":id,"stage":stage,"choices":self.choices,"label":self.label}))
    }
}
impl Logins {
    pub fn handle(
        &self,
        root: &Path,
        org: &str,
        connector: Uuid,
        action: Action,
        run: impl Fn(&str, &Value, &str) -> Result<Value, String>,
        mut save: impl FnMut(&str, &[u8]) -> Result<(), String>,
    ) -> Result<Value, String> {
        let row = super::handle(
            root,
            json!({"op":"get","id":connector,"context":{"organization":org}}),
        )?;
        if !super::services::phone_account(&row["bundle"]["manifest"]) {
            return Err("Select the Telegram connector in this organization".into());
        }
        let mut sessions = self
            .0
            .lock()
            .map_err(|_| "Could not open Telegram registration")?;
        sessions.retain(|_, f| {
            f.try_lock()
                .map(|s| s.created.elapsed() < Duration::from_secs(600))
                .unwrap_or(true)
        });
        if let Action::Begin {
            label,
            api_id,
            api_hash,
            phone,
        } = action
        {
            if sessions.len() >= 4
                || api_id <= 0
                || api_hash.len() != 32
                || !api_hash.bytes().all(|b| b.is_ascii_hexdigit())
                || !(6..=18).contains(&phone.len())
                || !phone.starts_with('+')
                || !phone[1..].bytes().all(|b| b.is_ascii_digit())
                || label.trim().is_empty()
                || label.len() > 120
            {
                return Err(
                    "Check the account label, API ID, hash and international phone number.".into(),
                );
            }
            let id = Uuid::new_v4();
            let flow = Arc::new(Mutex::new(Flow {
                root: root.into(),
                org: org.into(),
                connector,
                label,
                created: Instant::now(),
                stage: String::new(),
                connection: json!({"apiId":api_id,"apiHash":api_hash,"phone":phone}),
                choices: json!([]),
            }));
            sessions.insert(id, flow.clone());
            drop(sessions);
            let mut f = flow.lock().map_err(|_| "Telegram sign-in unavailable")?;
            let result = run("begin", &f.connection, "").and_then(|value| f.advance(id, value));
            drop(f);
            if result.is_err() {
                self.0
                    .lock()
                    .map_err(|_| "Could not close sign-in")?
                    .remove(&id);
            }
            return result;
        }
        let id = match action {
            Action::Answer { id, .. } | Action::Consent { id, .. } | Action::Cancel { id } => id,
            Action::Begin { .. } => unreachable!(),
        };
        let flow = sessions
            .get(&id)
            .cloned()
            .ok_or("This Telegram sign-in expired. Start again.")?;
        let mut f = flow
            .try_lock()
            .map_err(|_| "Wait for the current sign-in step.")?;
        if f.org != org || f.connector != connector || f.root != root {
            return Err("This sign-in belongs to another connection".into());
        }
        if matches!(action, Action::Cancel { .. }) {
            sessions.remove(&id);
            return Ok(Value::Null);
        }
        drop(sessions);
        match action {
            Action::Answer { value, .. } if matches!(f.stage.as_str(), "code" | "password") => {
                if value.is_empty() || value.len() > 1024 {
                    return Err("Enter the requested verification.".into());
                }
                let result = run(&f.stage, &f.connection, &value)?;
                f.advance(id, result)
            }
            Action::Consent { direct, peers, .. } if f.stage == "consent" || f.stage == "ready" => {
                if peers.len() > 20
                    || (!direct && peers.is_empty())
                    || peers.iter().any(|p| {
                        !f.choices
                            .as_array()
                            .is_some_and(|choices| choices.iter().any(|v| v["peer"] == p.as_str()))
                    })
                {
                    return Err("Choose up to 20 conversations from this account, or allow direct notifications.".into());
                }
                let cap = json!({"type":TYPE,"apiId":f.connection["apiId"],"apiHash":f.connection["apiHash"],"session":f.connection["session"],"consent":{"direct":direct,"peers":peers}});
                save(
                    &id.to_string(),
                    &Zeroizing::new(
                        serde_json::to_vec(&cap).map_err(|_| "Invalid Telegram account")?,
                    ),
                )?;
                f.stage = "ready".into();
                Ok(json!({"id":id,"label":f.label,"stage":"ready","choices":[]}))
            }
            _ => Err("This Telegram sign-in step is unavailable.".into()),
        }
    }
}
fn limit_consent(consent: &Value, target: Option<&str>) -> Result<Value, String> {
    let peers = consent["peers"]
        .as_array()
        .ok_or("Invalid Telegram account permissions")?;
    match target.unwrap_or("").trim() {
        "" => Ok(consent.clone()),
        "direct" if consent["direct"] == true => Ok(json!({"direct":true,"peers":[]})),
        peer if peers.iter().any(|p| p == peer) => Ok(json!({"direct":false,"peers":[peer]})),
        _ => Err("This conversation is outside the Telegram account's allowed scope.".into()),
    }
}
pub(super) fn request(
    mut call: HttpAction,
    mut send: impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    call.method = "MTPROTO";
    send(&call)
}
const UNREAD_ENDPOINT: &str = "https://telegram.org/unread";
pub(super) fn endpoint(origin: &str, path: &str) -> bool {
    format!("{origin}{path}") == UNREAD_ENDPOINT
}
pub fn collect(bytes: &[u8], action: &HttpAction) -> Result<Value, String> {
    collect_with(bytes, action, |cap| transport::run("unread", cap, ""))
}
pub fn collect_with(
    bytes: &[u8],
    action: &HttpAction,
    read: impl FnOnce(&Value) -> Result<Value, String>,
) -> Result<Value, String> {
    if action.url.as_str() != UNREAD_ENDPOINT || action.method != "MTPROTO" {
        return Err("Telegram account cannot be used for this endpoint.".into());
    }
    let mut cap: Value =
        serde_json::from_slice(bytes).map_err(|_| "Connect a Telegram account first.")?;
    if cap["type"] != TYPE {
        return Err("Connect a Telegram account first.".into());
    }
    if let Some(args) = &action.body {
        if !args.is_null()
            && (!args.is_object()
                || args
                    .as_object()
                    .is_some_and(|v| v.keys().any(|k| k != "target"))
                || args.get("target").is_some_and(|value| !value.is_string()))
        {
            return Err("Invalid Telegram source ID.".into());
        }
    }
    cap["consent"] = limit_consent(
        &cap["consent"],
        action.body.as_ref().and_then(|v| v["target"].as_str()),
    )?;
    read(&cap)
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, serde::Serialize)]
pub struct TelegramChoice {
    peer: String,
    title: String,
    #[serde(flatten)]
    details: std::collections::BTreeMap<String, Value>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct TelegramProgress {
    id: Uuid,
    stage: String,
    label: String,
    choices: Vec<TelegramChoice>,
}

#[tauri::command]
pub async fn telegram_account(
    root: tauri::State<'_, ProfileRoot>,
    organization: String,
    connector: Uuid,
    action: Action,
) -> Result<Option<TelegramProgress>, String> {
    static LOGINS: OnceLock<Logins> = OnceLock::new();
    let path = root.0.clone();
    let value = tauri::async_runtime::spawn_blocking(move || {
        LOGINS.get_or_init(Logins::default).handle(
            &path,
            &organization,
            connector,
            action,
            transport::run,
            |id, secret| vault::write_secret(&path, &Keychain, id, secret),
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(crate::err)
}
#[cfg(test)]
#[path = "telegram/tests.rs"]
mod tests;
