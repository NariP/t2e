use crate::profile::ProfileRoot;
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use rusqlite::OpenFlags;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, Manager, Webview};
use zeroize::Zeroizing;
#[cfg(target_os = "macos")]
mod native;
type Result<T> = std::result::Result<T, String>;

const SECTION: &str = "browser-chrome-import";
const WINDOWS_EPOCH: i64 = 11_644_473_600;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct Profile {
    id: String,
    label: String,
}
pub(crate) fn valid_profile(id: &str) -> bool {
    id == "Default"
        || id
            .strip_prefix("Profile ")
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}
pub(crate) fn profiles(root: &Path) -> Result<Vec<Profile>> {
    let raw = std::fs::read(root.join("Local State"))
        .map_err(|_| "Chrome folder is not readable. Choose the Chrome folder.")?;
    let state: Value =
        serde_json::from_slice(&raw).map_err(|_| "Chrome profile information is unreadable.")?;
    let cache = state["profile"]["info_cache"]
        .as_object()
        .ok_or("No Chrome profiles were found.")?;
    let mut rows = cache
        .iter()
        .filter(|(id, _)| valid_profile(id))
        .map(|(id, v)| {
            let name = v["name"].as_str().unwrap_or(id);
            let email = v["user_name"].as_str().unwrap_or("");
            Profile {
                id: id.clone(),
                label: format!("{name} · {}", if email.is_empty() { id } else { email }),
            }
        })
        .collect::<Vec<_>>();
    rows.sort_by(|a, b| (a.id != "Default", &a.label).cmp(&(b.id != "Default", &b.label)));
    Ok(rows)
}

pub(crate) trait SafeStorage {
    fn password(&self) -> Result<Zeroizing<Vec<u8>>>;
}
pub(crate) struct ChromeKeychain;
impl SafeStorage for ChromeKeychain {
    #[cfg(target_os = "macos")]
    fn password(&self) -> Result<Zeroizing<Vec<u8>>> {
        security_framework::passwords::get_generic_password("Chrome Safe Storage", "Chrome")
            .map(Zeroizing::new)
            .map_err(|_| {
                "Chrome login access was not approved. Allow t2e in the macOS Keychain prompt."
                    .into()
            })
    }
    #[cfg(not(target_os = "macos"))]
    fn password(&self) -> Result<Zeroizing<Vec<u8>>> {
        Err("Chrome login import requires macOS.".into())
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum SameSite {
    None,
    Lax,
    Strict,
}
#[derive(Clone)]
pub(crate) struct Cookie {
    pub domain: String,
    pub name: String,
    pub value: Zeroizing<String>,
    pub path: String,
    pub expires: Option<i64>,
    pub secure: bool,
    pub http_only: bool,
    pub same_site: Option<SameSite>,
}
impl Cookie {
    #[cfg(test)]
    fn plain(domain: &str, name: &str, value: &str) -> Self {
        Self {
            domain: domain.into(),
            name: name.into(),
            value: Zeroizing::new(value.into()),
            path: "/".into(),
            expires: None,
            secure: false,
            http_only: false,
            same_site: None,
        }
    }
    pub(crate) fn identity(&self) -> (String, String, String) {
        (self.domain.clone(), self.name.clone(), self.path.clone())
    }
}

pub(crate) trait CookieStore {
    fn accepts(&self, cookie: &Cookie) -> bool;
    fn snapshot(&mut self) -> Result<Vec<Cookie>>;
    fn set(&mut self, cookie: &Cookie) -> Result<()>;
    fn delete(&mut self, cookie: &Cookie) -> Result<()>;
}

fn decrypt(
    encrypted: &[u8],
    key: &[u8; 16],
    host: &str,
    version: i64,
) -> Result<Zeroizing<String>> {
    let body = encrypted
        .strip_prefix(b"v10")
        .ok_or("This Chrome encryption format is not supported. Nothing was changed.")?;
    let bytes = Zeroizing::new(
        cbc::Decryptor::<aes::Aes128>::new(key.into(), (&[0x20u8; 16]).into())
            .decrypt_padded_vec_mut::<Pkcs7>(body)
            .map_err(|_| "Chrome logins could not be decrypted. Nothing was changed.")?,
    );
    let plain = if version >= 24 {
        let expected = Sha256::digest(host.as_bytes());
        if bytes.len() < 32 || bytes[..32] != expected[..] {
            return Err("A Chrome cookie failed its site check. Nothing was changed.".into());
        }
        &bytes[32..]
    } else {
        &bytes[..]
    };
    Ok(Zeroizing::new(
        String::from_utf8(plain.to_vec()).map_err(|_| "A Chrome cookie value is unreadable.")?,
    ))
}

struct Row {
    cookie: Cookie,
    encrypted: Vec<u8>,
}
fn read_rows(path: &Path, now: i64) -> Result<(i64, Vec<Row>, usize)> {
    let fail = |_| "Chrome logins are unreadable. Quit Chrome and try again.".to_string();
    let db =
        crate::sqlite::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(fail)?;
    db.busy_timeout(Duration::from_secs(3)).map_err(fail)?;
    let version: i64 = db
        .query_row(
            "SELECT CAST(value AS INTEGER) FROM meta WHERE key='version'",
            [],
            |r| r.get(0),
        )
        .map_err(fail)?;
    let columns = db
        .prepare("SELECT name FROM pragma_table_info('cookies')")
        .and_then(|mut q| {
            q.query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .map_err(fail)?;
    let partition = if columns.iter().any(|c| c == "top_frame_site_key") {
        "top_frame_site_key"
    } else {
        "''"
    };
    let mut query = db
        .prepare(&format!("SELECT host_key,name,value,encrypted_value,path,expires_utc,has_expires,is_secure,is_httponly,samesite,{partition} FROM cookies"))
        .map_err(|_| "This Chrome cookie format is not supported.")?;
    let mut cursor = query.query([]).map_err(fail)?;
    let (mut rows, mut skipped) = (Vec::new(), 0);
    while let Some(r) = cursor.next().map_err(fail)? {
        let partition: String = r.get(10).map_err(fail)?;
        let persistent: bool = r.get(6).map_err(fail)?;
        let expires = r.get::<_, i64>(5).map_err(fail)? / 1_000_000 - WINDOWS_EPOCH;
        if !partition.is_empty() || (persistent && expires <= now) {
            skipped += 1;
            continue;
        }
        rows.push(Row {
            cookie: Cookie {
                domain: r.get(0).map_err(fail)?,
                name: r.get(1).map_err(fail)?,
                value: Zeroizing::new(r.get(2).map_err(fail)?),
                path: r.get(4).map_err(fail)?,
                expires: persistent.then_some(expires),
                secure: r.get(7).map_err(fail)?,
                http_only: r.get(8).map_err(fail)?,
                same_site: match r.get::<_, i64>(9).map_err(fail)? {
                    0 => Some(SameSite::None),
                    1 => Some(SameSite::Lax),
                    2 => Some(SameSite::Strict),
                    _ => None,
                },
            },
            encrypted: r.get(3).map_err(fail)?,
        });
    }
    Ok((version, rows, skipped))
}

fn cookie_database(chrome: &Path, profile: &str) -> Result<PathBuf> {
    if !valid_profile(profile) || !profiles(chrome)?.iter().any(|p| p.id == profile) {
        return Err("Choose a Chrome profile from the list.".into());
    }
    let root = chrome
        .canonicalize()
        .map_err(|_| "Chrome folder is not readable.")?;
    let folder = root
        .join(profile)
        .canonicalize()
        .map_err(|_| "Chrome profile folder is not readable.")?;
    if folder.parent() != Some(root.as_path()) {
        return Err("This Chrome profile points outside the Chrome folder.".into());
    }
    [folder.join("Network/Cookies"), folder.join("Cookies")]
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "This Chrome profile has no saved logins.".into())
}

fn prepare(
    chrome: &Path,
    profile: &str,
    now: i64,
    keys: &impl SafeStorage,
    store: &impl CookieStore,
) -> Result<(Vec<Cookie>, usize)> {
    let (version, rows, mut skipped) = read_rows(&cookie_database(chrome, profile)?, now)?;
    if rows.is_empty() {
        return Err("This Chrome profile has no current logins to import.".into());
    }
    let encrypted = rows.iter().filter(|r| !r.encrypted.is_empty());
    if encrypted.clone().any(|r| !r.encrypted.starts_with(b"v10")) {
        return Err("This Chrome encryption format is not supported. Nothing was changed.".into());
    }
    let mut key = Zeroizing::new([0u8; 16]);
    if encrypted.count() > 0 {
        let password = keys.password()?;
        pbkdf2::pbkdf2_hmac::<sha1::Sha1>(&password, b"saltysalt", 1003, &mut *key);
    }
    let mut cookies = Vec::with_capacity(rows.len());
    for Row {
        mut cookie,
        encrypted,
    } in rows
    {
        if !encrypted.is_empty() {
            cookie.value = decrypt(&encrypted, &key, &cookie.domain, version)?;
        }
        if store.accepts(&cookie) {
            cookies.push(cookie);
        } else {
            skipped += 1;
        }
    }
    if cookies.is_empty() {
        return Err("No importable cookies were found. Existing logins were not changed.".into());
    }
    let identities = cookies.iter().map(Cookie::identity).collect::<HashSet<_>>();
    if identities.len() != cookies.len() {
        return Err("Chrome has duplicate cookies. Existing logins were not changed.".into());
    }
    Ok((cookies, skipped))
}

fn verify(expected: &[Cookie], saved: &[Cookie]) -> Result<()> {
    let saved = saved
        .iter()
        .map(|c| (c.identity(), c))
        .collect::<HashMap<_, _>>();
    let broken = expected
        .iter()
        .filter(|c| {
            saved.get(&c.identity()).is_none_or(|s| {
                *s.value != *c.value || s.secure != c.secure || s.http_only != c.http_only
            })
        })
        .count();
    if broken > 0 {
        return Err(format!(
            "{broken} of {} cookies did not save as expected.",
            expected.len()
        ));
    }
    Ok(())
}

fn replace(store: &mut impl CookieStore, cookies: &[Cookie]) -> Result<()> {
    let identities = cookies.iter().map(Cookie::identity).collect::<HashSet<_>>();
    let matching = |all: Vec<Cookie>| {
        all.into_iter()
            .filter(|c| identities.contains(&c.identity()))
            .collect::<Vec<_>>()
    };
    let before = matching(store.snapshot()?);
    let mut write = || -> Result<()> {
        for c in &before {
            store.delete(c)?;
        }
        for c in cookies {
            store.set(c)?;
        }
        verify(cookies, &store.snapshot()?)
    };
    let Err(message) = write() else {
        return Ok(());
    };
    let mut restore = || -> Result<()> {
        for c in matching(store.snapshot()?) {
            store.delete(&c)?;
        }
        for c in &before {
            store.set(c)?;
        }
        let saved = matching(store.snapshot()?);
        if saved.len() != before.len() {
            return Err("restore count mismatch".into());
        }
        verify(&before, &saved)
    };
    Err(match restore() {
        Ok(()) => format!("{message} The previous logins were restored."),
        Err(_) => {
            format!("{message} Some logins could not be restored. Sign in to those sites again.")
        }
    })
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct Imported {
    imported: usize,
    sites: usize,
    skipped: usize,
}
pub(crate) fn import(
    chrome: &Path,
    app: &ProfileRoot,
    org: &str,
    profile: &str,
    now: i64,
    keys: &impl SafeStorage,
    store: &mut impl CookieStore,
) -> Result<Imported> {
    let (cookies, skipped) = prepare(chrome, profile, now, keys, store)?;
    replace(store, &cookies)?;
    let sites = cookies
        .iter()
        .map(|c| c.domain.trim_start_matches('.'))
        .collect::<HashSet<_>>()
        .len();
    let mut saved = app
        .read(SECTION)
        .ok()
        .flatten()
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    saved[org] = json!(profile);
    app.write(SECTION, &saved)
        .map_err(|_| "Cookies were imported, but the chosen profile was not remembered.")?;
    Ok(Imported {
        imported: cookies.len(),
        sites,
        skipped,
    })
}
pub(crate) fn remembered(app: &ProfileRoot, org: &str) -> Option<String> {
    app.read(SECTION).ok().flatten()?[org]
        .as_str()
        .filter(|id| valid_profile(id))
        .map(Into::into)
}

fn chrome_root() -> Result<PathBuf> {
    let home = std::env::var_os("HOME").ok_or("The home folder is unavailable.")?;
    Ok(PathBuf::from(home).join("Library/Application Support/Google/Chrome"))
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Profiles {},
    ChooseFolder {},
    Import { profile: String },
}
fn listing(app: &AppHandle, org: &str, root: &Path) -> Result<Value> {
    let rows = profiles(root)?;
    let saved =
        remembered(&app.state::<ProfileRoot>(), org).filter(|id| rows.iter().any(|p| &p.id == id));
    Ok(json!({"profiles":rows,"remembered":saved}))
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ImportProfiles {
    profiles: Vec<Profile>,
    remembered: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub enum ChromeImportReply {
    Profiles(ImportProfiles),
    Imported(Imported),
}

#[tauri::command]
pub async fn browser_chrome_import(
    app: AppHandle,
    webview: Webview,
    org: String,
    action: Action,
) -> Result<ChromeImportReply> {
    if webview.label() != "main" {
        return Err("Import Chrome logins from the t2e window.".into());
    }
    super::scope(&app, &org)?;
    let root = chrome_root()?;
    let reply = match action {
        Action::Profiles {} => {
            tauri::async_runtime::spawn_blocking(move || listing(&app, &org, &root))
                .await
                .map_err(|e| e.to_string())?
        }
        Action::ChooseFolder {} => {
            let picked = rfd::AsyncFileDialog::new()
                .set_title("Choose the Google Chrome folder")
                .set_directory(&root)
                .pick_folder()
                .await
                .ok_or("Folder selection was cancelled.")?;
            let chosen = picked.path().canonicalize().ok();
            if chosen.is_none() || chosen != root.canonicalize().ok() {
                return Err("Choose the Google/Chrome folder.".into());
            }
            tauri::async_runtime::spawn_blocking(move || listing(&app, &org, &root))
                .await
                .map_err(|e| e.to_string())?
        }
        Action::Import { profile } => tauri::async_runtime::spawn_blocking(move || {
            static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
            let _busy = LOCK
                .try_lock()
                .map_err(|_| "Another Chrome import is running. Try again when it finishes.")?;
            run_import(&app, &org, &root, &profile)
        })
        .await
        .map_err(|e| e.to_string())?,
    }?;
    serde_json::from_value(reply).map_err(crate::err)
}
#[cfg(target_os = "macos")]
fn run_import(app: &AppHandle, org: &str, root: &Path, profile: &str) -> Result<Value> {
    let mut store = native::OrganizationStore::open(app, super::scope(app, org)?)?;
    let now = crate::clock::moment().timestamp();
    let profile_root = app.state::<ProfileRoot>();
    let result = import(
        root,
        &profile_root,
        org,
        profile,
        now,
        &ChromeKeychain,
        &mut store,
    )?;
    serde_json::to_value(result).map_err(|e| e.to_string())
}
#[cfg(not(target_os = "macos"))]
fn run_import(_: &AppHandle, _: &str, _: &Path, _: &str) -> Result<Value> {
    Err("Chrome login import requires macOS.".into())
}
#[cfg(test)]
mod tests;
