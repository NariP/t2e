pub mod billing;
mod control;
mod links;
pub use control::{session, session_with, Session, OUTDATED};
pub use links::{link_settings, open_links, open_links_with, set_link_default, UNKNOWN_PROFILE};
mod open;
mod relay;
mod review;
pub use open::{
    forward_native, open_in_group, open_in_group_with, open_url, serve_one, valid_profile_directory,
};
pub use review::receipts as review_receipts;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub type Result<T> = std::result::Result<T, String>;
const TTL: u64 = 300;
const LIMIT: usize = 16 * 1024;
const IDENTITY: &str = include_str!("../../chrome-extension/identity.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub host: String,
    pub extension_id: String,
}
pub fn identity() -> Identity {
    serde_json::from_str(IDENTITY).expect("embedded browser identity")
}

#[derive(Default, Deserialize, Serialize)]
struct State {
    #[serde(default)]
    links: links::Preferences,
    pending: Vec<Pending>,
    profiles: Vec<Profile>,
}
#[derive(Deserialize, Serialize)]
struct Pending {
    organization: String,
    profile: String,
    digest: String,
    expires: u64,
}
#[derive(Deserialize, Serialize)]
struct Profile {
    organization: String,
    profile: String,
    digest: String,
    paused: bool,
    origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    billing: Option<billing::Grant>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    reviews: Vec<review::Review>,
}

fn message(e: impl ToString) -> String {
    e.to_string()
}
fn hash(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
pub fn random_string(bytes: usize) -> Result<String> {
    let mut buffer = vec![0u8; bytes];
    File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(&mut buffer))
        .map_err(message)?;
    Ok(buffer.into_iter().map(|b| format!("{b:02x}")).collect())
}
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn chrome_dir(root: &Path) -> Result<PathBuf> {
    if !root.is_absolute() {
        return Err("Use an absolute app profile path".into());
    }
    let d = root.join("chrome");
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&d)
        .map_err(message)?;
    Ok(d)
}

fn with_state<T>(root: &Path, event: impl FnOnce(&mut State) -> Result<(T, bool)>) -> Result<T> {
    let dir = chrome_dir(root)?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(dir.join("pairings.lock"))
        .map_err(message)?;
    lock.lock().map_err(message)?;
    let path = dir.join("pairings.json");
    let mut state = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(message)?,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => State::default(),
        Err(err) => return Err(message(err)),
    };
    let (value, changed) = event(&mut state)?;
    if changed {
        write_private(&path, &serde_json::to_vec(&state).map_err(message)?)?;
    }
    Ok(value)
}
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let temp = path.with_extension(format!("{}.tmp", random_string(12)?));
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&temp)
        .map_err(message)?;
    let result = file
        .write_all(bytes)
        .and_then(|_| file.sync_all())
        .and_then(|_| fs::rename(&temp, path));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result.map_err(message)
}
pub fn issue(root: &Path, org: &str, profile: &str, time: u64) -> Result<String> {
    if [org, profile]
        .iter()
        .any(|s| s.trim().is_empty() || s.len() > 200 || s.chars().any(char::is_control))
    {
        return Err("Choose an organization and Chrome profile".into());
    }
    let code = random_string(8)?;
    with_state(root, |state| {
        state
            .pending
            .retain(|p| p.expires > time && (p.organization != org || p.profile != profile));
        state.pending.push(Pending {
            organization: org.into(),
            profile: profile.into(),
            digest: hash(&code),
            expires: time + TTL,
        });
        Ok((code, true))
    })
}
pub fn status(root: &Path, org: &str, profile: &str, time: u64) -> Result<String> {
    with_state(root, |state| {
        let status = if let Some(p) = state
            .profiles
            .iter()
            .find(|p| p.organization == org && p.profile == profile)
        {
            if p.paused {
                "paused"
            } else {
                "paired"
            }
        } else if state
            .pending
            .iter()
            .any(|p| p.organization == org && p.profile == profile && p.expires > time)
        {
            "waiting"
        } else {
            "disconnected"
        };
        Ok((status.to_owned(), false))
    })
}
pub fn revoke(root: &Path, org: &str, profile: &str) -> Result<()> {
    let digests = with_state(root, |state| {
        let mut removed = Vec::new();
        state.profiles.retain(|p| {
            if p.organization == org && p.profile == profile {
                removed.push(p.digest.clone());
                false
            } else {
                true
            }
        });
        state
            .pending
            .retain(|p| p.organization != org || p.profile != profile);
        Ok((removed, true))
    })?;
    for digest in digests {
        open::forget(root, &digest, "revoked")?;
    }
    Ok(())
}
pub fn last_origin(root: &Path, org: &str, profile: &str) -> Result<Option<String>> {
    with_state(root, |s| {
        Ok((
            s.profiles
                .iter()
                .find(|p| p.organization == org && p.profile == profile)
                .and_then(|p| p.origin.clone()),
            false,
        ))
    })
}
pub fn profiles(root: &Path, org: &str, time: u64) -> Result<Vec<Value>> {
    with_state(root, |state| {
        let mut items: Vec<Value> = state
            .profiles
            .iter()
            .filter(|p| p.organization == org)
            .map(|p| {
                json!({
                    "profileId": p.profile,
                    "status": if p.paused { "paused" } else { "paired" },
                    "lastOrigin": p.origin,
                })
            })
            .collect();
        for p in state
            .pending
            .iter()
            .filter(|p| p.organization == org && p.expires > time)
        {
            if !state
                .profiles
                .iter()
                .any(|existing| existing.organization == org && existing.profile == p.profile)
            {
                items.push(json!({
                    "profileId": p.profile,
                    "status": "waiting",
                    "lastOrigin": Value::Null,
                }));
            }
        }
        Ok((items, false))
    })
}

pub fn exchange(root: &Path, request: Value, time: u64) -> Result<Value> {
    if request["protocol"].as_u64() != Some(1) {
        return Err("Unsupported browser protocol".into());
    }
    let action = request["action"].as_str().ok_or("Missing action")?;
    let mut closed = Vec::new();
    let result = with_state(root, |state| {
        if action == "pair" {
            let code = request["code"].as_str().ok_or("Missing pairing code")?;
            let i = state
                .pending
                .iter()
                .position(|p| p.expires > time && p.digest == hash(code))
                .ok_or("Invalid or expired pairing code")?;
            let pending = state.pending.remove(i);
            let token = random_string(32)?;
            state.profiles.retain(|p| {
                if p.organization == pending.organization && p.profile == pending.profile {
                    closed.push((p.digest.clone(), "revoked"));
                    false
                } else {
                    true
                }
            });
            state.profiles.push(Profile {
                organization: pending.organization,
                profile: pending.profile,
                digest: hash(&token),
                paused: false,
                origin: None,
                billing: None,
                reviews: Vec::new(),
            });
            return Ok((json!({"ok":true,"token":token}), true));
        }
        let digest = hash(request["token"].as_str().ok_or("Missing profile token")?);
        let index = state
            .profiles
            .iter()
            .position(|p| p.digest == digest)
            .ok_or("Profile disconnected")?;
        let p = &mut state.profiles[index];
        match action {
            "status" => Ok((
                json!({"ok":true,"status":if p.paused{"paused"}else{"paired"}}),
                false,
            )),
            "pause" | "resume" => {
                p.paused = action == "pause";
                if p.paused {
                    p.billing = None;
                    p.reviews.clear();
                    closed.push((p.digest.clone(), "paused"));
                }
                Ok((json!({"ok":true}), true))
            }
            "revoke" => {
                closed.push((p.digest.clone(), "revoked"));
                state.profiles.remove(index);
                Ok((json!({"ok":true}), true))
            }
            "shareReview" => review::submit(p, &request, time),
            "billingSelection" => billing::submit(p, &request["amount"], time),
            "shareTab" if !p.paused => {
                let raw = request["origin"].as_str().ok_or("Missing site origin")?;
                let url = url::Url::parse(raw).map_err(message)?;
                if !matches!(url.scheme(), "http" | "https")
                    || url.origin().ascii_serialization() != raw
                {
                    return Err("Only an exact HTTP(S) site origin is allowed".into());
                }
                p.origin = Some(raw.into());
                Ok((json!({"ok":true,"origin":raw}), true))
            }
            "shareTab" => Err("Profile paused".into()),
            _ => Err("Unsupported browser action".into()),
        }
    })?;
    for (digest, code) in closed {
        open::forget(root, &digest, code)?;
    }
    Ok(result)
}
pub fn read_frame(reader: &mut impl Read) -> Result<Value> {
    read_limited(reader, LIMIT)
}
fn read_limited(reader: &mut impl Read, limit: usize) -> Result<Value> {
    let mut length = [0u8; 4];
    reader.read_exact(&mut length).map_err(message)?;
    let length = u32::from_ne_bytes(length) as usize;
    if length == 0 || length > limit {
        return Err("Invalid frame length".into());
    }
    let mut data = vec![0; length];
    reader.read_exact(&mut data).map_err(message)?;
    serde_json::from_slice(&data).map_err(message)
}
pub fn write_frame(writer: &mut impl Write, value: &Value) -> Result<()> {
    write_limited(writer, value, LIMIT)
}
fn write_limited(writer: &mut impl Write, value: &Value, limit: usize) -> Result<()> {
    let data = serde_json::to_vec(value).map_err(message)?;
    if data.len() > limit {
        return Err("Frame is too large".into());
    }
    writer
        .write_all(&(data.len() as u32).to_ne_bytes())
        .and_then(|_| writer.write_all(&data))
        .and_then(|_| writer.flush())
        .map_err(message)
}
pub fn register(registry: &Path, executable: &Path) -> Result<()> {
    let id = identity();
    fs::create_dir_all(registry).map_err(message)?;
    let manifest = json!({"name":id.host,"description":"T2E browser bridge","path":executable,"type":"stdio","allowed_origins":[format!("chrome-extension://{}/",id.extension_id)]});
    write_private(
        &registry.join(format!("{}.json", id.host)),
        &serde_json::to_vec_pretty(&manifest).map_err(message)?,
    )
}
pub fn socket(root: &Path) -> Result<PathBuf> {
    Ok(chrome_dir(root)?.join("browser.sock"))
}
pub fn start_listener(root: &Path) -> Result<()> {
    use std::os::unix::net::UnixListener;
    let socket = socket(root)?;
    let owner = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .mode(0o600)
        .open(socket.with_extension("lock"))
        .map_err(message)?;
    match owner.try_lock() {
        Ok(()) => (),
        Err(std::fs::TryLockError::WouldBlock) => return Ok(()),
        Err(std::fs::TryLockError::Error(err)) => return Err(message(err)),
    }
    if socket.exists() {
        fs::remove_file(&socket).map_err(message)?;
    }
    let listener = UnixListener::bind(&socket).map_err(message)?;
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600)).map_err(message)?;
    let root = root.to_owned();
    std::thread::spawn(move || {
        let _owner = owner;
        for connection in listener.incoming() {
            let Ok(stream) = connection else { break };
            let _ = open::serve_one(&root, stream);
        }
    });
    Ok(())
}
pub fn relay(root: &Path, origin: &str, input: &mut impl Read) -> Result<Value> {
    use std::os::unix::net::UnixStream;
    if origin != format!("chrome-extension://{}/", identity().extension_id) {
        return Err("Browser origin is not registered".into());
    }
    let request = read_frame(input)?;
    let mut stream = UnixStream::connect(socket(root)?)
        .map_err(|_| "Open T2E to connect this profile".to_owned())?;
    let timeout = Some(std::time::Duration::from_secs(4));
    stream.set_write_timeout(timeout).map_err(message)?;
    stream.set_read_timeout(timeout).map_err(message)?;
    write_frame(&mut stream, &request)?;
    read_frame(&mut stream)
}

pub fn wire_error(error: &str) -> Value {
    let code = if error == "Profile disconnected" {
        "revoked"
    } else if error == "Chrome profile is paused" || error == "Profile paused" {
        "paused"
    } else {
        "rejected"
    };
    json!({"ok":false,"code":code,"error":error})
}
