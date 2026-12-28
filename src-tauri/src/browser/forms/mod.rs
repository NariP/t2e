use super::{scope, scope_id, tab_label, web_url, ProfileRoot};
use crate::organizations::vault;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{mpsc, Mutex, OnceLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, Webview};
use uuid::Uuid;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, Eq, PartialEq, Ord, PartialOrd)]
#[serde(rename_all = "kebab-case")]
pub enum Key {
    Name,
    Email,
    #[serde(rename = "tel")]
    Phone,
    #[serde(rename = "street-address")]
    Address,
    PostalCode,
    #[serde(rename = "organization-title")]
    JobTitle,
    Organization,
    #[serde(rename = "address-level2")]
    City,
    #[serde(rename = "country-name")]
    Country,
}
pub type Profile = BTreeMap<Key, String>;
fn id(root: &Path, org: &str) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    hash.update(b"t2e.contact-form.profile");
    hash.update(scope_id(root, org)?);
    let bytes: [u8; 16] = hash.finalize()[..16].try_into().expect("SHA-256 digest");
    Ok(uuid::Builder::from_custom_bytes(bytes)
        .into_uuid()
        .to_string())
}
fn load(root: &Path, org: &str, key: &impl vault::WrappingKey) -> Result<Profile, String> {
    let source = root.join("vault.sqlite");
    if !source.exists() {
        return Ok(Profile::new());
    }
    let db = crate::sqlite::read_vault(source).map_err(|_| "Cannot read contact profile")?;
    let id = id(root, org)?;
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM sqlite_schema WHERE type='table' AND name='secrets'",
            [],
            |r| r.get(0),
        )
        .map_err(|_| "Cannot inspect profile storage")?;
    if count == 0 {
        return Ok(Profile::new());
    }
    let present: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM secrets WHERE id=?1)",
            [&id],
            |r| r.get(0),
        )
        .map_err(|_| "Cannot locate contact profile")?;
    if !present {
        return Ok(Profile::new());
    }
    let bytes = vault::read_secret(root, key, &id)?;
    serde_json::from_slice(&bytes).map_err(|_| "Invalid contact profile".into())
}
fn save(
    root: &Path,
    org: &str,
    key: &impl vault::WrappingKey,
    profile: &Profile,
) -> Result<(), String> {
    if profile
        .values()
        .any(|v| v.len() > 160 || v.chars().any(char::is_control))
    {
        return Err("Enter up to 160 bytes per contact field".into());
    }
    let contents = zeroize::Zeroizing::new(
        serde_json::to_vec(profile).map_err(|_| "Invalid contact profile")?,
    );
    vault::write_secret(root, key, &id(root, org)?, &contents)
}
#[derive(Clone, Serialize, Deserialize)]
struct Field {
    #[serde(rename = "ref")]
    reference: u16,
    key: Key,
}
#[derive(Clone, Deserialize)]
struct Scan {
    url: String,
    revision: f64,
    fields: Vec<Field>,
}
struct Grant {
    root: PathBuf,
    org: String,
    tab: Uuid,
    expires: u64,
    scan: Scan,
    profile: Profile,
}
impl Grant {
    fn selection(&self, refs: &[u16], profile: &Profile) -> Result<Vec<Value>, String> {
        if profile != &self.profile || refs.is_empty() || refs.len() > 40 {
            return Err("Review the current contact profile and page again".into());
        }
        let mut seen = HashSet::new();
        refs.iter()
            .map(|reference| {
                let field = self
                    .scan
                    .fields
                    .iter()
                    .find(|f| f.reference == *reference)
                    .ok_or("Field was not reviewed")?;
                let value = profile
                    .get(&field.key)
                    .filter(|v| !v.is_empty())
                    .ok_or("No contact value for this field")?;
                if !seen.insert(reference) {
                    return Err("Duplicate contact field".into());
                }
                Ok(json!({"ref":reference,"key":field.key,"value":value}))
            })
            .collect()
    }
}
#[derive(Default)]
struct Book(HashMap<Uuid, Grant>);
impl Book {
    fn remember(
        &mut self,
        root: &Path,
        org: &str,
        tab: Uuid,
        mut scan: Scan,
        profile: &Profile,
        now: u64,
    ) -> Result<(Uuid, Vec<Value>), String> {
        if scan.fields.len() > 40 || !scan.revision.is_finite() {
            return Err("Invalid form review".into());
        }
        self.0.retain(|_, grant| {
            grant.expires > now && !(grant.root == root && grant.org == org && grant.tab == tab)
        });
        if self.0.len() >= 32 {
            return Err("Too many pending form reviews".into());
        }
        scan.fields
            .retain(|f| profile.get(&f.key).is_some_and(|v| !v.is_empty()));
        let fields = scan
            .fields
            .iter()
            .map(|f| json!({"ref":f.reference,"key":f.key,"value":profile[&f.key]}))
            .collect();
        let id = Uuid::new_v4();
        self.0.insert(
            id,
            Grant {
                root: root.to_owned(),
                org: org.into(),
                tab,
                expires: now + 300,
                scan,
                profile: profile.clone(),
            },
        );
        Ok((id, fields))
    }
    fn take(
        &mut self,
        root: &Path,
        org: &str,
        tab: Uuid,
        id: Uuid,
        now: u64,
    ) -> Result<Grant, String> {
        let grant = self.0.get(&id).ok_or("Review has already been used")?;
        if grant.root != root || grant.org != org || grant.tab != tab {
            return Err("Choose the reviewed organization and tab".into());
        }
        let grant = self.0.remove(&id).ok_or("Missing form review")?;
        if now >= grant.expires {
            return Err("Form review expired".into());
        }
        Ok(grant)
    }
}
fn book() -> Result<std::sync::MutexGuard<'static, Book>, String> {
    static BOOK: OnceLock<Mutex<Book>> = OnceLock::new();
    BOOK.get_or_init(Default::default)
        .lock()
        .map_err(|_| "Form review unavailable".into())
}
fn evaluate(view: &Webview, payload: Value) -> Result<Value, String> {
    let lists = include_str!("../../../../integrations/webview/recognition.json");
    let script = include_str!("../../../../integrations/webview/contact-form.js")
        .trim()
        .trim_end_matches(';');
    let (tx, rx) = mpsc::sync_channel(1);
    view.eval_with_callback(format!("({script})({payload}, {lists})"), move |s| {
        let _ = tx.send(s);
    })
    .map_err(|_| "Could not reach this browser tab")?;
    let raw = rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "Browser form review timed out")?;
    if raw.len() > 32768 {
        return Err("Form response exceeds limit".into());
    }
    let v: Value = serde_json::from_str(&raw).map_err(|_| "Invalid browser response")?;
    if v["ok"] != true {
        return Err("The page or fields changed. Review this form again".into());
    }
    Ok(v)
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Read,
    Save {
        profile: Profile,
    },
    Preview {
        tab: Uuid,
    },
    Fill {
        tab: Uuid,
        ticket: Uuid,
        refs: Vec<u16>,
    },
}
fn apply(app: &AppHandle, org: String, action: Action) -> Result<Value, String> {
    let store = scope(app, &org)?;
    let root = app.state::<ProfileRoot>();
    let target = |tab| {
        app.get_webview(&tab_label(store, tab))
            .ok_or_else(|| "This tab is closed".to_string())
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Clock is unavailable")?
        .as_secs();
    match action {
        Action::Read => Ok(json!(load(&root.0, &org, &vault::Keychain)?)),
        Action::Save { profile } => {
            save(&root.0, &org, &vault::Keychain, &profile)?;
            Ok(Value::Null)
        }
        Action::Preview { tab } => {
            let view = target(tab)?;
            let url = view.url().map_err(|_| "No active website")?.to_string();
            if web_url(&url)?.scheme() != "https" {
                return Err("Contact profiles require an HTTPS page".into());
            }
            let scanned = evaluate(&view, json!({"kind":"preview","url":url}))?;
            let scan: Scan = serde_json::from_value(scanned).map_err(|_| "Invalid form fields")?;
            if scan.url != url {
                return Err("Page changed during review".into());
            }
            let profile = load(&root.0, &org, &vault::Keychain)?;
            let (ticket, fields) = book()?.remember(&root.0, &org, tab, scan, &profile, now)?;
            Ok(json!({"ticket":ticket,"url":url,"fields":fields,"profile":profile}))
        }
        Action::Fill { tab, ticket, refs } => {
            let grant = book()?.take(&root.0, &org, tab, ticket, now)?;
            let view = target(tab)?;
            if view.url().map_err(|_| "No active website")?.as_str() != grant.scan.url {
                return Err("Page changed after review".into());
            }
            let fields = grant.selection(&refs, &load(&root.0, &org, &vault::Keychain)?)?;
            let result = evaluate(
                &view,
                json!({"kind":"fill","url":grant.scan.url,"revision":grant.scan.revision,"fields":fields}),
            )?;
            if result["filled"].as_u64() != Some(refs.len() as u64) {
                return Err("Page did not confirm the selected fields".into());
            }
            Ok(json!({"filled":refs.len()}))
        }
    }
}
pub(crate) fn preview_metadata(app: &AppHandle, org: &str, tab: Uuid) -> Result<Value, String> {
    let raw = apply(app, org.to_owned(), Action::Preview { tab })?;
    let fields: Vec<Value> = raw["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|f| json!({"ref": f["ref"], "kind": f["key"]}))
        .collect();
    Ok(json!({
        "tabId": tab.to_string(),
        "url": raw["url"],
        "ticket": raw["ticket"],
        "fieldCount": fields.len(),
        "fields": fields,
        "awaitingUserReview": true,
    }))
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ReviewedField {
    #[serde(rename = "ref")]
    reference: u16,
    key: Key,
    value: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FormPreview {
    ticket: Uuid,
    url: String,
    fields: Vec<ReviewedField>,
    profile: Profile,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FilledFields {
    filled: usize,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub enum BrowserFormReply {
    Preview(FormPreview),
    Filled(FilledFields),
    Profile(Profile),
    Saved,
}

#[tauri::command]
pub async fn browser_form(
    app: AppHandle,
    org: String,
    action: Action,
) -> Result<BrowserFormReply, String> {
    let value = tauri::async_runtime::spawn_blocking(move || apply(&app, org, action))
        .await
        .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(crate::err)
}
#[cfg(test)]
mod tests;
