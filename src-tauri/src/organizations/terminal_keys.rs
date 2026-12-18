use super::vault::{read_secret, WrappingKey};
use crate::profile::ProfileRoot;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, path::Path};
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    #[serde(alias = "accountId")]
    pub id: String,
    pub name: String,
}
#[derive(Deserialize, Serialize)]
pub struct Entry {
    id: String,
    label: String,
    #[serde(rename = "secretRef", default, skip_serializing)]
    secret_ref: Option<String>,
}
pub fn choices(root: &Path, org: &str) -> Result<Vec<Entry>, String> {
    let dir = ProfileRoot(root.to_owned())
        .read("organizations")
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|| json!({}));
    dir["accounts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| {
            r["archived"] != true
                && r["needsReconnect"] != true
                && matches!(r["kind"].as_str(), None | Some("api-key"))
                && r["scope"]
                    .as_array()
                    .is_some_and(|v| v.iter().any(|e| e == org))
        })
        .map(|r| serde_json::from_value(r.clone()).map_err(|_| "Invalid account metadata".into()))
        .collect()
}
pub fn metadata(root: &Path, org: &str) -> Result<Value, String> {
    serde_json::to_value(choices(root, org)?).map_err(|e| e.to_string())
}
pub type Environment = Vec<(String, Zeroizing<Vec<u8>>)>;
pub fn resolve(
    root: &Path,
    org: &str,
    selected: &[Selection],
    provider: &impl WrappingKey,
) -> Result<Environment, String> {
    if selected.len() > 8 {
        return Err("Select up to eight terminal keys.".into());
    }
    if selected.is_empty() {
        return Ok(vec![]);
    }
    let known = choices(root, org)?;
    let mut used = HashSet::new();
    let mut accounts = HashSet::new();
    selected
        .iter()
        .map(|s| {
            if s.name.len() > 100
                || !s
                    .name
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_uppercase)
                || !s
                    .name
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                || ![
                    "_KEY",
                    "_TOKEN",
                    "_SECRET",
                    "_PASSWORD",
                    "_CREDENTIAL",
                    "_CREDENTIALS",
                ]
                .iter()
                .any(|suffix| s.name.ends_with(suffix))
                || !used.insert(&s.name)
                || !accounts.insert(&s.id)
            {
                return Err(
                    "Choose a unique uppercase credential variable such as API_KEY.".into(),
                );
            }
            let key = known
                .iter()
                .find(|entry| entry.id == s.id)
                .ok_or("Key is unavailable in this project organization.")?;
            let value = read_secret(root, provider, key.secret_ref.as_deref().unwrap_or(&key.id))?;
            if value.len() > 4096
                || value.is_empty()
                || std::str::from_utf8(&value).map_or(true, |v| v.chars().any(char::is_control))
            {
                return Err("Terminal keys must contain a single text value up to 4 KiB.".into());
            }
            Ok((s.name.clone(), value))
        })
        .collect()
}
pub struct Mask {
    patterns: Vec<Zeroizing<Vec<u8>>>,
    pending: Zeroizing<Vec<u8>>,
}
impl Mask {
    pub(crate) fn protect(&mut self, value: &str) {
        if !value.is_empty()
            && !self
                .patterns
                .iter()
                .any(|v| v.as_slice() == value.as_bytes())
        {
            self.patterns
                .push(Zeroizing::new(value.as_bytes().to_vec()));
        }
    }
    pub fn new(patterns: Vec<Zeroizing<Vec<u8>>>) -> Self {
        Self {
            patterns,
            pending: Zeroizing::new(Vec::new()),
        }
    }
    pub fn append(&mut self, input: &[u8], emit: &mut dyn FnMut(&[u8])) {
        if self.patterns.is_empty() {
            emit(input);
            return;
        }
        self.pending.extend(input);
        let mut at = 0;
        while at < self.pending.len() {
            let text = &self.pending[at..];
            if self
                .patterns
                .iter()
                .any(|p| p.len() > text.len() && p.starts_with(text))
            {
                break;
            }
            if let Some(n) = self
                .patterns
                .iter()
                .filter(|p| text.starts_with(p))
                .map(|p| p.len())
                .max()
            {
                emit(b"[REDACTED]");
                at += n;
            } else {
                emit(&text[..1]);
                at += 1;
            }
        }
        self.pending.drain(..at);
    }
}
