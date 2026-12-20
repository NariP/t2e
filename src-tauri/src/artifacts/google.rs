use crate::{
    organizations::vault::{self, Keychain},
    profile::ProfileRoot,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    os::unix::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use url::Url;
use uuid::Uuid;
use zeroize::Zeroizing;

const CLIENT_REF: &str = "cfd5e01b-b8f9-494d-922a-9209c9d70dd1";
const CAPSULE: &str = "t2e.google-oauth.v1";
#[derive(Clone, Deserialize, Serialize)]
struct Client {
    client_id: String,
    #[serde(default)]
    client_secret: String,
}
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Service {
    CalendarRead,
    CalendarEdit,
    Gmail,
    GmailEdit,
}
impl Service {
    fn scopes(self) -> &'static str {
        match self {
            Self::CalendarRead => "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly",
            Self::CalendarEdit => "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events",
            Self::Gmail => "https://www.googleapis.com/auth/gmail.readonly",
            Self::GmailEdit => "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send",
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Gmail | Self::GmailEdit => "google-gmail",
            _ => "google-calendar",
        }
    }
}
fn parse_client(bytes: &[u8]) -> Result<Client, String> {
    #[derive(Deserialize)]
    struct File {
        installed: Client,
    }
    if bytes.len() > 65536 {
        return Err("Desktop client settings exceed 64 KB".into());
    }
    let file: File = serde_json::from_slice(bytes)
        .map_err(|_| "Choose the JSON settings of a Google Desktop app client")?;
    if file.installed.client_id.len() > 256
        || !file
            .installed
            .client_id
            .ends_with(".apps.googleusercontent.com")
        || !file
            .installed
            .client_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'))
        || file.installed.client_secret.len() > 512
    {
        return Err("Invalid Google desktop client ID or secret".into());
    }
    Ok(file.installed)
}
fn random() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|_| "Could not create a secure login session")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}
struct Authorization {
    url: Url,
    state: String,
    verifier: Zeroizing<String>,
}
impl Authorization {
    fn new(client: &Client, redirect: &str, service: Service) -> Result<Self, String> {
        let state = random()?;
        let verifier = Zeroizing::new(random()?);
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let mut url = Url::parse("https://accounts.google.com/o/oauth2/v2/auth")
            .map_err(|e| e.to_string())?;
        url.query_pairs_mut().extend_pairs([
            ("client_id", client.client_id.as_str()),
            ("redirect_uri", redirect),
            ("response_type", "code"),
            ("scope", service.scopes()),
            ("state", &state),
            ("code_challenge_method", "S256"),
            ("code_challenge", &challenge),
            ("access_type", "offline"),
            ("prompt", "consent"),
        ]);
        Ok(Self {
            url,
            state,
            verifier,
        })
    }
    fn callback(&self, target: &str) -> Result<String, String> {
        if !target.starts_with("/callback?") {
            return Err("Wrong Google callback path".into());
        }
        let url =
            Url::parse(&format!("http://127.0.0.1{target}")).map_err(|_| "Invalid callback")?;
        let mut fields = BTreeMap::new();
        for (key, value) in url.query_pairs() {
            if fields.insert(key, value).is_some() {
                return Err("Duplicate OAuth callback parameter".into());
            }
        }
        if fields.get("state").map(|s| s.as_ref()) != Some(self.state.as_str()) {
            return Err("Incorrect OAuth state".into());
        }
        if fields.contains_key("error") {
            return Err("Google sign-in was declined".into());
        }
        fields
            .get("code")
            .filter(|v| !v.is_empty() && v.len() <= 2048)
            .map(|v| v.to_string())
            .ok_or_else(|| "Missing authorization code".into())
    }
}
fn token_form(client: &Client, fields: &[(&str, &str)]) -> Zeroizing<String> {
    let mut data = url::form_urlencoded::Serializer::new(String::new());
    data.append_pair("client_id", &client.client_id);
    if !client.client_secret.is_empty() {
        data.append_pair("client_secret", &client.client_secret);
    }
    data.extend_pairs(fields.iter().copied());
    Zeroizing::new(data.finish())
}
fn post_form(form: &str) -> Result<Value, String> {
    let mut child = crate::process_guard::ChildGuard::new(
        Command::new("/usr/bin/curl")
            .args([
                "--disable",
                "--globoff",
                "--proto",
                "=https",
                "--noproxy",
                "*",
                "--fail",
                "--silent",
                "--max-time",
                "20",
                "--max-filesize",
                "65536",
                "--header",
                "Content-Type: application/x-www-form-urlencoded",
                "--data-binary",
                "@-",
                "--url",
                "https://oauth2.googleapis.com/token",
            ])
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Could not contact Google's token service")?,
    );
    let mut input = child
        .stdin
        .take()
        .ok_or("Token request input unavailable")?;
    if input.write_all(form.as_bytes()).is_err() {
        drop(input);
        return Err("Google token exchange failed".into());
    }
    drop(input);
    let mut bytes = Zeroizing::new(Vec::new());
    let read = child
        .stdout
        .take()
        .ok_or("Token response unavailable")?
        .take(65537)
        .read_to_end(&mut bytes);
    if read.is_err() || bytes.len() > 65536 {
        return Err("Google token response unavailable".into());
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let _ = child.disarm();
    if !status.success() {
        return Err("Google rejected the token request. Reconnect the account.".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "Google returned an invalid token response".into())
}
#[derive(Serialize, Deserialize)]
struct Capsule {
    kind: String,
    client: Client,
    service: Service,
    access: String,
    refresh: String,
    expires_at: i64,
}
fn access(data: &Value, now: i64) -> Result<(String, i64), String> {
    let token = data["access_token"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 16384)
        .ok_or("Google returned no access token")?;
    let lifetime = data["expires_in"]
        .as_i64()
        .filter(|n| (1..=2_592_000).contains(n))
        .ok_or("Invalid Google token lifetime")?;
    if !data["token_type"]
        .as_str()
        .is_some_and(|v| v.eq_ignore_ascii_case("bearer"))
    {
        return Err("Expected a bearer token".into());
    }
    Ok((token.into(), now + lifetime))
}
fn grant_ok(scope: &str, service: Service) -> bool {
    service
        .scopes()
        .split_whitespace()
        .all(|needed| scope.split_whitespace().any(|s| s == needed))
}
impl Capsule {
    fn issue(client: Client, service: Service, data: Value, now: i64) -> Result<Self, String> {
        let (access, expires_at) = access(&data, now)?;
        if !grant_ok(data["scope"].as_str().unwrap_or(""), service) {
            return Err("Google did not grant the requested permissions".into());
        }
        let refresh = data["refresh_token"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 16384)
            .ok_or("Google did not grant offline access")?
            .into();
        Ok(Self {
            kind: CAPSULE.into(),
            client,
            service,
            access,
            refresh,
            expires_at,
        })
    }
    fn allows(&self, url: &Url, method: &str) -> bool {
        if self.kind != CAPSULE
            || url.origin().ascii_serialization() != "https://www.googleapis.com"
        {
            return false;
        }
        match self.service {
            Service::CalendarRead => method == "GET" && url.path().starts_with("/calendar/v3/"),
            Service::CalendarEdit => {
                matches!(method, "GET" | "POST" | "PATCH" | "DELETE")
                    && url.path().starts_with("/calendar/v3/")
            }
            Service::Gmail => method == "GET" && url.path().starts_with("/gmail/v1/users/me/"),
            Service::GmailEdit => {
                matches!(method, "GET" | "POST" | "DELETE")
                    && url.path().starts_with("/gmail/v1/users/me/")
            }
        }
    }
    fn refresh_if_needed(
        &mut self,
        now: i64,
        post: impl FnOnce(&str) -> Result<Value, String>,
    ) -> Result<bool, String> {
        if self.expires_at > now + 30 {
            return Ok(false);
        }
        let form = token_form(
            &self.client,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", &self.refresh),
            ],
        );
        let data = post(&form)?;
        if data["scope"]
            .as_str()
            .is_some_and(|s| !grant_ok(s, self.service))
        {
            return Err("The account's Google permissions have changed".into());
        }
        (self.access, self.expires_at) = access(&data, now)?;
        if let Some(rotated) = data["refresh_token"].as_str().filter(|s| !s.is_empty()) {
            self.refresh = rotated.into();
        }
        Ok(true)
    }
}
fn save_capsule(root: &Path, id: &str, cap: &Capsule) -> Result<(), String> {
    let bytes =
        Zeroizing::new(serde_json::to_vec(cap).map_err(|_| "Could not encode Google account")?);
    vault::write_secret(root, &Keychain, id, &bytes)
}
pub fn resolve(
    root: &Path,
    id: &str,
    bytes: &[u8],
    url: &Url,
    method: &str,
) -> Result<Zeroizing<String>, String> {
    let parse = |bytes: &[u8]| {
        serde_json::from_slice::<Capsule>(bytes).map_err(|_| "Invalid Google account credential")
    };
    let mut cap = parse(bytes)?;
    if !cap.allows(url, method) {
        return Err("This Google account is not authorized for that API and operation".into());
    }
    let now = chrono::Utc::now().timestamp();
    if cap.expires_at <= now + 30 {
        static REFRESH: Mutex<()> = Mutex::new(());
        let _lock = REFRESH
            .lock()
            .map_err(|_| "Google credential storage busy")?;
        let fresh = vault::read_secret(root, &Keychain, id)?;
        cap = parse(&fresh)?;
        if !cap.allows(url, method) {
            return Err("The Google account permissions changed".into());
        }
        if cap.refresh_if_needed(chrono::Utc::now().timestamp(), post_form)? {
            save_capsule(root, id, &cap)?;
        }
    }
    Ok(Zeroizing::new(cap.access))
}
fn active() -> &'static Mutex<BTreeMap<Uuid, Arc<AtomicBool>>> {
    static FLOWS: OnceLock<Mutex<BTreeMap<Uuid, Arc<AtomicBool>>>> = OnceLock::new();
    FLOWS.get_or_init(Mutex::default)
}
fn callback_request(
    stream: &mut TcpStream,
    host: &str,
    auth: &Authorization,
) -> Result<String, String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .map_err(|e| e.to_string())?;
    read_callback(stream, host, auth)
}
fn read_callback(
    stream: &mut impl Read,
    host: &str,
    auth: &Authorization,
) -> Result<String, String> {
    let mut bytes = vec![];
    let mut buf = [0; 1024];
    while !bytes.windows(4).any(|b| b == b"\r\n\r\n") && bytes.len() < 8192 {
        let n = stream.read(&mut buf).map_err(|_| "Invalid callback")?;
        if n == 0 {
            break;
        }
        bytes.extend_from_slice(&buf[..n]);
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| "Invalid callback")?;
    let mut lines = text.lines();
    let parts: Vec<_> = lines.next().unwrap_or("").split_whitespace().collect();
    if parts.len() != 3
        || parts[0] != "GET"
        || !parts[2].starts_with("HTTP/1.")
        || !lines.any(|line| {
            line.split_once(':').is_some_and(|(name, value)| {
                name.eq_ignore_ascii_case("host") && value.trim() == host
            })
        })
    {
        return Err("Invalid callback".into());
    }
    auth.callback(parts[1])
}
fn interactive(root: &Path, id: Uuid, service: Service, stop: &AtomicBool) -> Result<(), String> {
    let client: Client = serde_json::from_slice(&vault::read_secret(root, &Keychain, CLIENT_REF)?)
        .map_err(|_| "Import your Google desktop client JSON first")?;
    let server = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|_| "Could not open a loopback sign-in callback")?;
    server.set_nonblocking(true).map_err(|e| e.to_string())?;
    let host = server.local_addr().map_err(|e| e.to_string())?.to_string();
    let cap = sign_in(
        client,
        service,
        &host,
        stop,
        |auth| {
            let opened = Command::new("/usr/bin/open")
                .arg(auth.url.as_str())
                .status()
                .map_err(|_| "Could not open the system browser")?;
            if !opened.success() {
                return Err("Could not open the system browser".into());
            }
            let deadline = Instant::now() + Duration::from_secs(180);
            let code = loop {
                if stop.load(Ordering::Acquire) {
                    return Err("Google sign-in canceled".into());
                }
                if Instant::now() >= deadline {
                    return Err("Google sign-in expired".into());
                }
                match server.accept() {
                    Ok((mut stream, addr)) if addr.ip().is_loopback() => {
                        let result = callback_request(&mut stream, &host, auth);
                        let msg = if result.is_ok() {
                            "200 OK\r\nContent-Type: text/plain\r\nCache-Control: no-store\r\nConnection: close\r\n\r\nReturn to t2e to finish."
                        } else {
                            "400 Bad Request\r\nCache-Control: no-store\r\nConnection: close\r\n\r\nInvalid sign-in callback."
                        };
                        let _ = write!(stream, "HTTP/1.1 {msg}");
                        match result {
                            Ok(code) => break Zeroizing::new(code),
                            Err(reason) if reason == "Google sign-in was declined" => {
                                return Err(reason)
                            }
                            _ => (),
                        }
                    }
                    Ok(_) => (),
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(70))
                    }
                    Err(e) => return Err(e.to_string()),
                }
            };
            Ok(code)
        },
        post_form,
    )?;
    save_capsule(root, &id.to_string(), &cap)
}
fn sign_in(
    client: Client,
    service: Service,
    host: &str,
    stop: &AtomicBool,
    browser: impl FnOnce(&Authorization) -> Result<Zeroizing<String>, String>,
    exchange: impl FnOnce(&str) -> Result<Value, String>,
) -> Result<Capsule, String> {
    if stop.load(Ordering::Acquire) {
        return Err("Google sign-in canceled".into());
    }
    let redirect = format!("http://{host}/callback");
    let auth = Authorization::new(&client, &redirect, service)?;
    let code = browser(&auth)?;
    if stop.load(Ordering::Acquire) {
        return Err("Google sign-in canceled".into());
    }
    let payload = token_form(
        &client,
        &[
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("redirect_uri", &redirect),
            ("code_verifier", auth.verifier.as_str()),
        ],
    );
    let cap = Capsule::issue(
        client,
        service,
        exchange(&payload)?,
        chrono::Utc::now().timestamp(),
    )?;
    if stop.load(Ordering::Acquire) {
        return Err("Google sign-in canceled".into());
    }
    Ok(cap)
}

#[tauri::command]
pub async fn google_import_client(root: tauri::State<'_, ProfileRoot>) -> Result<bool, String> {
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("Choose Google Desktop app client JSON")
        .add_filter("Google OAuth Desktop client", &["json"])
        .pick_file()
        .await
    else {
        return Ok(false);
    };
    let path = file.path().to_owned();
    let root = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut bytes = Zeroizing::new(Vec::new());
        std::fs::File::open(path)
            .map_err(|e| e.to_string())?
            .take(65537)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        let client = parse_client(&bytes)?;
        vault::write_secret(
            &root,
            &Keychain,
            CLIENT_REF,
            &Zeroizing::new(serde_json::to_vec(&client).map_err(|e| e.to_string())?),
        )?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "GoogleConnectionReceipt"))]
#[derive(Serialize, Deserialize)]
pub struct Receipt {
    id: Uuid,
    service: String,
    #[serde(alias = "organization")]
    org: String,
    connector: Uuid,
    label: String,
}
fn pending_path(root: &Path, id: Uuid) -> std::path::PathBuf {
    root.join("google-connections").join(format!("{id}.json"))
}
fn begin_receipt(root: &Path, receipt: &Receipt) -> Result<(), String> {
    let path = pending_path(root, receipt.id);
    let dir = path.parent().ok_or("Invalid connection directory")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut file, receipt).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    file.persist_noclobber(path).map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command(async)]
pub fn google_receipts(
    root: tauri::State<'_, ProfileRoot>,
    organization: String,
    connector: Uuid,
    finished: Option<Uuid>,
) -> Result<Vec<Receipt>, String> {
    let dir = root.0.join("google-connections");
    if !dir.is_dir() {
        return Ok(vec![]);
    }
    let mut ready = vec![];
    let vault = root.0.join("vault.sqlite");
    if !vault.is_file() {
        return Ok(ready);
    }
    let db = crate::sqlite::open_with_flags(vault, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| "Could not read the connection status")?;
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map_err(|e| e.to_string())?.is_file()
            || entry.path().extension().and_then(|s| s.to_str()) != Some("json")
        {
            continue;
        }
        let receipt: Receipt =
            serde_json::from_reader(std::fs::File::open(entry.path()).map_err(|e| e.to_string())?)
                .map_err(|_| "Invalid pending connection")?;
        if receipt.org != organization || receipt.connector != connector {
            continue;
        }
        if Some(receipt.id) == finished {
            let settings = root
                .read("organizations")
                .map_err(|e| e.to_string())?
                .unwrap_or(Value::Null);
            if settings["accounts"].as_array().is_some_and(|items| {
                items
                    .iter()
                    .any(|a| a["id"] == receipt.id.to_string() && a["owner"] == organization)
            }) {
                std::fs::remove_file(entry.path()).map_err(|e| e.to_string())?;
                continue;
            }
        }
        let exists: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM secrets WHERE id=?1)",
                [receipt.id.to_string()],
                |row| row.get(0),
            )
            .map_err(|_| "Could not read the connection status")?;
        if exists {
            ready.push(receipt);
        }
    }
    Ok(ready)
}
#[tauri::command]
pub async fn google_authorize(
    root: tauri::State<'_, ProfileRoot>,
    session: Uuid,
    service: Service,
    organization: String,
    connector: Uuid,
    label: String,
) -> Result<Receipt, String> {
    if organization.is_empty()
        || organization.len() > 128
        || label.trim().is_empty()
        || label.len() > 180
        || label.chars().any(char::is_control)
    {
        return Err("Choose an organization and account name".into());
    }
    let root = root.0.clone();
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut flows = active().lock().map_err(|_| "Sign-in unavailable")?;
        if flows.contains_key(&session) {
            return Err("Google sign-in already active".into());
        }
        flows.insert(session, stop.clone());
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let receipt = Receipt {
            id: Uuid::new_v4(),
            service: service.name().into(),
            org: organization,
            connector,
            label,
        };
        begin_receipt(&root, &receipt)?;
        if let Err(error) = interactive(&root, receipt.id, service, &stop) {
            let _ = std::fs::remove_file(pending_path(&root, receipt.id));
            return Err(error);
        }
        Ok(receipt)
    })
    .await;
    active()
        .lock()
        .map_err(|_| "Sign-in unavailable")?
        .remove(&session);
    result.map_err(|e| e.to_string())?
}
#[tauri::command(async)]
pub fn google_cancel(session: Uuid) -> Result<(), String> {
    if let Some(stop) = active()
        .lock()
        .map_err(|_| "Sign-in unavailable")?
        .get(&session)
    {
        stop.store(true, Ordering::Release);
    }
    Ok(())
}

#[cfg(test)]
#[path = "google_tests.rs"]
mod tests;
