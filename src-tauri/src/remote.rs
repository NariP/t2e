mod assets;
#[cfg(test)]
mod client_tests;
mod clients;
mod dashboard;
mod external;
mod http;
#[cfg(all(test, unix))]
#[path = "../examples/support/phone_journey.rs"]
mod phone_journey;
pub(crate) mod preference;
pub mod previews;
mod rpc;
mod serve;
mod store;
#[cfg(test)]
mod tests;
use crate::{profile::ProfileRoot, workspace::model::database};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    ffi::OsStr,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::{Manager, State};

#[derive(Clone, Default)]
pub struct Remote(Arc<Mutex<Sessions>>, Arc<Mutex<Option<Host>>>);
impl Remote {
    pub fn shared() -> &'static Self {
        static SHARED: OnceLock<Remote> = OnceLock::new();
        SHARED.get_or_init(Remote::default)
    }
    pub fn set_resume(&self, resume: Resume) {
        self.set_host(Host {
            resume,
            app: None,
            #[cfg(test)]
            answer: None,
        });
    }
    fn set_host(&self, host: Host) {
        if let Ok(mut saved) = self.1.lock() {
            *saved = Some(host);
        }
    }
    pub fn shutdown(&self) {
        if let Ok(mut session) = self.0.lock() {
            session.phone.take();
            session.external.take();
        }
    }
}
pub type Resume = Arc<dyn Fn(String) + Send + Sync>;
#[cfg(test)]
type Answer = Arc<dyn Fn(&str) -> Result<String, String> + Send + Sync>;
#[derive(Clone)]
struct Host {
    #[cfg(test)]
    answer: Option<Answer>,
    resume: Resume,
    app: Option<tauri::AppHandle>,
}
impl Host {
    fn inert() -> Self {
        Self {
            #[cfg(test)]
            answer: None,
            resume: Arc::new(|_| {}),
            app: None,
        }
    }
}
#[derive(Default)]
struct Sessions {
    phone: Option<Active>,
    external: Option<Active>,
}
impl Sessions {
    fn as_ref(&self) -> Option<&Active> {
        self.phone.as_ref()
    }
}
struct Active {
    previews: previews::Shared,
    proxy: Arc<serve::Proxy>,
    task: tokio::task::JoinHandle<()>,
    health: Option<tokio::task::JoinHandle<()>>,
}
impl Drop for Active {
    fn drop(&mut self) {
        self.task.abort();
        if let Some(health) = &self.health {
            health.abort();
        }
    }
}
const HEALTH_INTERVAL: Duration = Duration::from_secs(60);
const RESTORE_BACKOFF: [Duration; 4] = [
    Duration::from_secs(2),
    Duration::from_secs(5),
    Duration::from_secs(15),
    Duration::from_secs(30),
];
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    ExternalEnable,
    ExternalDisable,
    ExternalRestoreOnLaunch {
        enabled: bool,
    },
    RestoreOnLaunch {
        enabled: bool,
    },
    ClientInbox {
        org: String,
    },
    AcceptClientRequest {
        org: String,
        id: uuid::Uuid,
    },
    RespondClientRequest {
        org: String,
        id: uuid::Uuid,
        text: String,
    },
    Status,
    Enable,
    Disable,
    Issue {
        organizations: Option<Vec<String>>,
        organization: Option<String>,
        writable: bool,
    },
    RevokePreview {
        id: uuid::Uuid,
    },
    Revoke {
        id: String,
    },
}

fn normalize_issue_orgs(
    organizations: Option<Vec<String>>,
    organization: Option<String>,
) -> Result<Vec<String>, String> {
    let values = match (organizations, organization) {
        (Some(values), None) => values,
        (None, Some(value)) => vec![value],
        _ => return Err("Select one or more organizations".into()),
    };
    let mut orgs = Vec::new();
    for value in values {
        let id = value.trim();
        if !id.is_empty() && !orgs.iter().any(|org| org == id) {
            orgs.push(id.to_owned());
        }
    }
    if orgs.is_empty() {
        return Err("Select one or more organizations".into());
    }
    Ok(orgs)
}

fn isolated_profile() -> bool {
    crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some()
}
fn tailscale() -> Option<&'static OsStr> {
    (!isolated_profile()).then(serve::cli)
}
fn bind_local(saved: Option<u16>) -> Result<TcpListener, String> {
    if let Some(port) = saved {
        for attempt in 0..10 {
            if let Ok(socket) = TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
                return Ok(socket);
            }
            if attempt < 9 {
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    }
    TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .map_err(|e| format!("Could not open loopback listener: {e}"))
}
fn connect_with(
    host: Host,
    root: &Path,
    db: &rusqlite::Connection,
    tailscale: Option<&OsStr>,
) -> Result<Active, String> {
    let saved = preference::ports(db)?;
    let socket = bind_local(saved.0)?;
    socket.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = socket.local_addr().map_err(|e| e.to_string())?.port();
    let proxy = Arc::new(match tailscale {
        None => serve::Proxy::loopback(port),
        Some(binary) => serve::Proxy::with_cli(binary, port, saved)?,
    });
    preference::save_ports(db, port, proxy.external)?;
    let previews = previews::Shared::default();
    let router = http::with_assets(
        root.to_owned(),
        proxy.origin.clone(),
        previews.clone(),
        assets::loader(host.app.clone()),
        host,
    );
    let tauri::async_runtime::JoinHandle::Tokio(task) = tauri::async_runtime::spawn(async move {
        if let Ok(listener) = tokio::net::TcpListener::from_std(socket) {
            let _ = axum::serve(listener, router).await;
        }
    });
    let health = tailscale.map(|_| watch(Arc::clone(&proxy), HEALTH_INTERVAL));
    Ok(Active {
        proxy,
        task,
        previews,
        health,
    })
}
fn watch(proxy: Arc<serve::Proxy>, every: Duration) -> tokio::task::JoinHandle<()> {
    let tauri::async_runtime::JoinHandle::Tokio(task) = tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(every).await;
            let proxy = Arc::clone(&proxy);
            let _ = tokio::task::spawn_blocking(move || proxy.ensure()).await;
        }
    });
    task
}
#[cfg(all(test, unix))]
fn control(
    host: Option<Host>,
    connection: &Mutex<Option<Active>>,
    root: PathBuf,
    action: Action,
) -> Result<Value, String> {
    let mut phone = connection
        .lock()
        .map_err(|_| "Remote session unavailable")?;
    let sessions = Mutex::new(Sessions {
        phone: phone.take(),
        external: None,
    });
    let result = control_with(host, &sessions, root, action, None);
    *phone = sessions
        .into_inner()
        .map_err(|_| "Remote session unavailable")?
        .phone;
    result
}
fn control_session(
    host: Option<Host>,
    lock: &Mutex<Sessions>,
    root: PathBuf,
    action: Action,
) -> Result<Value, String> {
    control_with(host, lock, root, action, tailscale())
}
fn control_with(
    host: Option<Host>,
    lock: &Mutex<Sessions>,
    root: PathBuf,
    action: Action,
    tailscale: Option<&OsStr>,
) -> Result<Value, String> {
    let mut sessions = lock.lock().map_err(|_| "Remote session unavailable")?;
    let Sessions {
        phone: session,
        external,
    } = &mut *sessions;
    if external.as_ref().is_some_and(|a| a.task.is_finished()) {
        external.take();
    }
    if session.as_ref().is_some_and(|a| a.task.is_finished()) {
        session.take();
    }
    let mut db = database(&root)?;
    match action {
        Action::ExternalEnable => {
            if external.is_none() {
                if session.is_none() {
                    store::invalidate_codes(&db)?;
                }
                *external = Some(external::connect(
                    host.clone().unwrap_or_else(Host::inert),
                    &root,
                    &db,
                    tailscale,
                )?);
            }
            preference::set_external(&db, tailscale.is_some(), true)?;
        }
        Action::ExternalDisable => {
            preference::set_external(&db, false, false)?;
            let closed = external.take().map(|s| s.proxy.close());
            if session.is_none() {
                store::invalidate_codes(&db)?;
            }
            closed.transpose()?;
        }
        Action::ExternalRestoreOnLaunch { enabled } => {
            preference::set_external(&db, enabled, external.is_some())?
        }
        Action::ClientInbox { org } => {
            crate::today::dialogue::privacy(&root, &org)?;
            return clients::inbox(&db, &org, store::unix_now());
        }
        Action::AcceptClientRequest { org, id } => {
            crate::today::dialogue::privacy(&root, &org)?;
            return clients::accept(&mut db, &org, id, store::unix_now());
        }
        Action::RespondClientRequest { org, id, text } => {
            crate::today::dialogue::privacy(&root, &org)?;
            return clients::respond(&mut db, &org, id, &text, store::unix_now());
        }
        Action::RestoreOnLaunch { enabled } => preference::set(&db, enabled, session.is_some())?,
        Action::Status => (),
        Action::Enable => {
            if session.is_none() {
                if external.is_none() {
                    store::invalidate_codes(&db)?;
                }
                *session = Some(connect_with(
                    host.ok_or("Remote service is unavailable in an isolated host")?,
                    &root,
                    &db,
                    tailscale,
                )?);
            }
            if tailscale.is_some() {
                preference::set(&db, true, true)?;
            }
        }
        Action::Disable => {
            preference::set(&db, false, false)?;
            let closed = session.take().map(|active| active.proxy.close());
            if external.is_none() {
                store::invalidate_codes(&db)?;
            }
            closed.transpose()?;
        }
        Action::Issue {
            organizations,
            organization,
            writable,
        } => {
            if session.is_none() && external.is_none() {
                return Err("Enable a private Tailscale connection first".into());
            }
            let orgs = normalize_issue_orgs(organizations, organization)?;
            let directory = ProfileRoot(root.clone())
                .read("organizations")
                .map_err(|e| e.to_string())?;
            let entries = directory
                .as_ref()
                .and_then(|d| d["organizations"].as_array());
            for org in &orgs {
                crate::today::dialogue::privacy(&root, org)?;
                let valid = entries
                    .map(|items| items.iter().any(|o| o["id"] == org.as_str()))
                    .unwrap_or(org == "personal");
                if !valid {
                    return Err("Select an existing organization".into());
                }
            }
            let (code, expires) = store::issue_many(&mut db, &orgs, writable, store::unix_now())?;
            return Ok(json!({"id":store::hash(&code),"code":code,"expires":expires}));
        }
        Action::RevokePreview { id } => {
            if let Some(s) = session.as_ref() {
                s.previews
                    .lock()
                    .map_err(|_| "Preview service unavailable")?
                    .revoke(&id);
            }
        }
        Action::Revoke { id } => store::revoke(&mut db, &id)?,
    }
    let (external_restore, external_saved, _) = preference::external(&db)?;
    let external_error = external
        .as_ref()
        .and_then(|a| a.proxy.fault())
        .or(external_saved);
    let (restore, saved_error) = preference::read(&db)?;
    let error = session
        .as_ref()
        .and_then(|s| s.proxy.fault())
        .or(saved_error);
    Ok(
        json!({"externalUrl":external.as_ref().map(|a|&a.proxy.origin),"externalRestoreOnLaunch":external_restore,"externalRestoreError":external_error,"pendingCodeId":store::pending_code(&db,store::unix_now())?,"url":session.as_ref().map(|s|s.proxy.origin.clone()),"devices":store::devices(&db)?,"restoreOnLaunch":restore,"restoreError":error}),
    )
}
pub(crate) fn is_enabled() -> bool {
    let shared = Remote::shared();
    let Ok(mut sessions) = shared.0.lock() else {
        return false;
    };
    let session = &mut sessions.phone;
    if session.as_ref().is_some_and(|a| a.task.is_finished()) {
        session.take();
    }
    session.is_some()
}
pub(crate) fn set_enabled(root: &Path, enabled: bool) -> Result<(), String> {
    let shared = Remote::shared();
    let host = shared
        .1
        .lock()
        .map_err(|_| "Remote service unavailable")?
        .clone();
    let action = if enabled {
        Action::Enable
    } else {
        Action::Disable
    };
    control_session(host, &shared.0, root.to_path_buf(), action).map(|_| ())
}
pub(crate) fn restore_on_launch_with(
    db: &rusqlite::Connection,
    enabled: Option<bool>,
    connected: bool,
) -> Result<bool, String> {
    if let Some(enabled) = enabled {
        preference::set(db, enabled, connected)?;
    }
    Ok(preference::read(db)?.0)
}
pub fn restore(app: &tauri::AppHandle, root: &Path) {
    let desktop = app.clone();
    let resume: Resume = Arc::new(move |id| {
        let app = desktop.clone();
        tauri::async_runtime::spawn(async move {
            let _ = crate::workspace::workspace_drain(app.clone(), app.state::<ProfileRoot>(), id)
                .await;
        });
    });
    let host = Host {
        #[cfg(test)]
        answer: None,
        resume,
        app: Some(app.clone()),
    };
    app.state::<Remote>().set_host(host.clone());
    let Some(binary) = tailscale() else {
        return;
    };
    if !root.join("workspace.sqlite3").is_file() {
        return;
    }
    let root = root.to_owned();
    let external_lock = app.state::<Remote>().0.clone();
    let external_host = host.clone();
    let profile = root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = retry_restore(&RESTORE_BACKOFF, std::thread::sleep, || {
            external::restore_once_with(
                Some(external_host.clone()),
                &profile,
                &external_lock,
                binary,
            )
        });
    });
    let lock = app.state::<Remote>().0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let done = retry_restore(&RESTORE_BACKOFF, std::thread::sleep, || {
            restore_once(&host, &root, &lock, binary)
        });
        if done.is_err() {
            eprintln!("Could not restore the private remote connection");
        }
    });
}
fn restore_once(
    host: &Host,
    root: &Path,
    lock: &Mutex<Sessions>,
    binary: &OsStr,
) -> Result<bool, String> {
    let db = database(root)?;
    let mut sessions = lock.lock().map_err(|_| "Remote session unavailable")?;
    let Sessions {
        phone: active,
        external,
    } = &mut *sessions;
    if active.is_some() || !preference::should_restore(&db, false)? {
        return Ok(true);
    }
    if external.is_none() {
        store::invalidate_codes(&db)?;
    }
    match connect_with(host.clone(), root, &db, Some(binary)) {
        Ok(session) => {
            *active = Some(session);
            preference::set(&db, true, true)?;
            Ok(true)
        }
        Err(error) => {
            preference::failed(&db, &error)?;
            Ok(false)
        }
    }
}
fn retry_restore(
    backoff: &[Duration],
    mut sleep: impl FnMut(Duration),
    mut attempt: impl FnMut() -> Result<bool, String>,
) -> Result<usize, String> {
    let mut last = Ok(0);
    for round in 0..=backoff.len() {
        if round > 0 {
            sleep(backoff[round - 1]);
        }
        match attempt() {
            Ok(true) => return Ok(round + 1),
            Ok(false) => last = Ok(round + 1),
            Err(error) => last = Err(error),
        }
    }
    last
}
pub(crate) fn share_preview(
    org: &str,
    bytes: Vec<u8>,
    mime: &'static str,
    minutes: u16,
) -> Result<(uuid::Uuid, String, i64), String> {
    let shared = Remote::shared();
    let active = shared.0.lock().map_err(|_| "Remote service unavailable")?;
    let s = active
        .as_ref()
        .ok_or("Turn on private remote access first")?;
    let origin = s.proxy.origin.clone();
    let payload = previews::Payload {
        bytes: bytes.into(),
        mime,
    };
    let now = store::unix_now();
    let expires = now + i64::from(minutes) * 60;
    let id = s
        .previews
        .lock()
        .map_err(|_| "Preview service unavailable")?
        .publish(org, payload, minutes, now)?;
    Ok((id, format!("{origin}/api/preview/{id}"), expires))
}
pub(crate) fn revoke_preview(id: uuid::Uuid) {
    if let Ok(active) = Remote::shared().0.lock() {
        if let Some(s) = active.as_ref() {
            if let Ok(mut bank) = s.previews.lock() {
                bank.revoke(&id);
            }
        }
    }
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteDevice {
    id: String,
    name: String,
    organization: String,
    organizations: Vec<String>,
    writable: bool,
    expires: i64,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoteStatus {
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    external_url: Option<String>,
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    external_restore_on_launch: Option<bool>,
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    external_restore_error: Option<String>,
    pending_code_id: Option<String>,
    url: Option<String>,
    devices: Vec<RemoteDevice>,
    restore_on_launch: bool,
    restore_error: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct PairingCode {
    id: String,
    code: String,
    expires: i64,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClientRequest {
    id: String,
    prompt: String,
    state: String,
    response: Option<String>,
    thread: Option<String>,
    device: String,
    thread_title: Option<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct ClientRequestState {
    id: uuid::Uuid,
    state: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(untagged)]
pub enum RemoteReply {
    Status(RemoteStatus),
    PairingCode(PairingCode),
    ClientInbox(Vec<ClientRequest>),
    ClientState(ClientRequestState),
}

#[tauri::command]
pub async fn remote_control(
    profile: State<'_, ProfileRoot>,
    remote: State<'_, Remote>,
    action: Action,
) -> Result<RemoteReply, String> {
    let root = profile.0.clone();
    let lock = Arc::clone(&remote.0);
    let host = remote
        .1
        .lock()
        .map_err(|_| "Remote service unavailable")?
        .clone();
    let value =
        tauri::async_runtime::spawn_blocking(move || control_session(host, &lock, root, action))
            .await
            .map_err(|e| e.to_string())??;
    serde_json::from_value(value).map_err(crate::err)
}
mod mcp;
mod oauth;
mod poppy;
#[cfg(test)]
mod rpc_tests;
