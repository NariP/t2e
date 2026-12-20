use super::vault::{self, WrappingKey};
use crate::profile::ProfileRoot;
use rusqlite::{OpenFlags, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Serialize)]
struct Entry {
    id: String,
    name: String,
    service: String,
    kind: String,
    #[serde(skip)]
    reference: String,
    #[serde(skip)]
    proof: [u8; 32],
}
pub struct Transfer {
    source: PathBuf,
    ticket: String,
    entries: Vec<Entry>,
    metadata: [u8; 32],
}
fn records(source: &Path) -> Result<Value, String> {
    let meta = source.join("settings/organizations.json");
    let path = meta
        .canonicalize()
        .map_err(|_| "Choose a T2E profile with organization settings.")?;
    if path != meta
        || !path
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 4 * 1024 * 1024)
    {
        return Err("Invalid source profile metadata.".into());
    }
    ProfileRoot(source.to_owned())
        .read("organizations")
        .map_err(|_| "Invalid source profile metadata.")?
        .ok_or("Choose a T2E profile with organization settings.".into())
}
fn signature(value: &Value) -> Result<[u8; 32], String> {
    Ok(Sha256::digest(serde_json::to_vec(value).map_err(|e| e.to_string())?).into())
}
impl Transfer {
    pub fn review(dest: &Path, source: &Path) -> Result<Self, String> {
        let source = source.canonicalize().map_err(|_| "Choose a T2E profile.")?;
        if source
            == dest
                .canonicalize()
                .map_err(|_| "Cannot locate the current profile.")?
        {
            return Err("Choose a different T2E profile.".into());
        }
        let file = source.join("vault.sqlite");
        if !file.symlink_metadata().is_ok_and(|m| m.is_file()) {
            return Err("Choose a T2E profile with its local vault.".into());
        }
        let db = crate::sqlite::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| "Cannot open this T2E vault.")?;
        let dir = records(&source)?;
        let accounts = dir["accounts"]
            .as_array()
            .ok_or("Invalid source accounts.")?;
        if accounts.len() > 5000 {
            return Err("Source account list is too large.".into());
        }
        let mut entries = Vec::new();
        for a in accounts {
            let kind = a["kind"].as_str().unwrap_or("api-key");
            if !matches!(kind, "api-key" | "password")
                || a["archived"] == true
                || a["needsReconnect"] == true
            {
                continue;
            }
            let Some(reference) = a["secretRef"]
                .as_str()
                .or(a["id"].as_str())
                .filter(|v| Uuid::parse_str(v).is_ok())
            else {
                continue;
            };
            let (Some(name), Some(service)) = (a["label"].as_str(), a["service"].as_str()) else {
                continue;
            };
            if [name, service]
                .iter()
                .any(|v| v.is_empty() || v.len() > 480 || v.chars().any(char::is_control))
            {
                continue;
            }
            let cipher: Option<Vec<u8>> = db
                .query_row(
                    "SELECT ciphertext FROM secrets WHERE id=? AND length(ciphertext)<=1048576",
                    [reference],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|_| "Cannot read the selected T2E vault.")?;
            if let Some(cipher) = cipher {
                entries.push(Entry {
                    id: Uuid::new_v4().to_string(),
                    name: name.into(),
                    service: service.into(),
                    kind: kind.into(),
                    reference: reference.into(),
                    proof: Sha256::digest(cipher).into(),
                });
            }
        }
        Ok(Self {
            source,
            ticket: Uuid::new_v4().to_string(),
            entries,
            metadata: signature(&dir)?,
        })
    }
    pub fn summary(&self) -> Value {
        json!({"ticket":self.ticket,"entries":self.entries})
    }
    pub fn apply(
        &self,
        dest: &Path,
        old: &impl WrappingKey,
        new: &impl WrappingKey,
        ids: &[String],
    ) -> Result<(), String> {
        let wanted: HashSet<_> = ids.iter().collect();
        if wanted.is_empty()
            || wanted.len() != ids.len()
            || !ids
                .iter()
                .all(|id| self.entries.iter().any(|e| e.id == *id))
        {
            return Err("Select accounts from this transfer preview.".into());
        }
        if signature(&records(&self.source)?)? != self.metadata {
            return Err("Source account data changed. Review this profile again.".into());
        }
        let mut values: Vec<(&str, Zeroizing<Vec<u8>>)> = Vec::new();
        for e in &self.entries {
            if wanted.contains(&e.id) {
                values.push((
                    &e.id,
                    vault::read_matching(&self.source, old, &e.reference, Some(&e.proof))?,
                ));
            }
        }
        vault::write_secrets(
            dest,
            new,
            &values
                .iter()
                .map(|(k, v)| (*k, v.as_slice()))
                .collect::<Vec<_>>(),
        )
    }
}
fn pending() -> &'static Mutex<Option<Transfer>> {
    static T: OnceLock<Mutex<Option<Transfer>>> = OnceLock::new();
    T.get_or_init(Mutex::default)
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
pub struct VaultTransferReview {
    ticket: String,
    entries: Vec<PublicAccount>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
struct PublicAccount {
    id: String,
    name: String,
    service: String,
    kind: String,
}

#[tauri::command]
pub async fn choose_vault_transfer(
    root: tauri::State<'_, ProfileRoot>,
) -> Result<Option<VaultTransferReview>, String> {
    let root = root.0.clone();
    let folder = rfd::AsyncFileDialog::new()
        .set_title("Choose a local T2E profile to transfer accounts from")
        .pick_folder()
        .await;
    tauri::async_runtime::spawn_blocking(move || {
        let t = folder
            .map(|f| Transfer::review(&root, f.path()))
            .transpose()?;
        let view = t.as_ref().map(|transfer| VaultTransferReview {
            ticket: transfer.ticket.clone(),
            entries: transfer
                .entries
                .iter()
                .map(|account| PublicAccount {
                    id: account.id.clone(),
                    name: account.name.clone(),
                    service: account.service.clone(),
                    kind: account.kind.clone(),
                })
                .collect(),
        });
        *pending().lock().map_err(|_| "Transfer unavailable")? = t;
        Ok(view)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn apply_vault_transfer(
    root: tauri::State<'_, ProfileRoot>,
    ticket: String,
    ids: Vec<String>,
) -> Result<(), String> {
    let root = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let slot = pending().lock().map_err(|_| "Transfer unavailable")?;
        let t = slot
            .as_ref()
            .filter(|t| t.ticket == ticket)
            .ok_or("Review the source T2E profile again.")?;
        t.apply(&root, &vault::Keychain, &vault::Keychain, &ids)?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
