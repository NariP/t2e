mod assets;
#[cfg(test)]
mod client_tests;
mod clients;
mod dashboard;
pub mod deploy;
mod http;
#[cfg(all(test, unix))]
#[path = "../examples/support/phone_journey.rs"]
mod phone_journey;
mod preference;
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
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{Manager, State};

#[derive(Clone, Default)]
pub struct Remote(Arc<Mutex<Option<Active>>>, Arc<Mutex<Option<Host>>>);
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
            session.take();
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
struct Active {
    previews: previews::Shared,
    proxy: serve::Proxy,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Active {
    fn drop(&mut self) {
        self.task.abort();
    }
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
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
fn connect(host: Host, root: &Path) -> Result<Active, String> {
    connect_with(host, root, isolated_profile())
}
fn connect_with(host: Host, root: &Path, isolated: bool) -> Result<Active, String> {
    let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .map_err(|e| format!("Could not open loopback listener: {e}"))?;
    socket.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = socket.local_addr().map_err(|e| e.to_string())?.port();
    let proxy = if isolated {
        serve::Proxy::loopback(port)
    } else {
        serve::Proxy::open(port)?
    };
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
    Ok(Active {
        proxy,
        task,
        previews,
    })
}
fn control(
    host: Option<Host>,
    lock: &Mutex<Option<Active>>,
    root: PathBuf,
    action: Action,
) -> Result<Value, String> {
    control_with(host, lock, root, action, isolated_profile())
}
fn control_with(
    host: Option<Host>,
    lock: &Mutex<Option<Active>>,
    root: PathBuf,
    action: Action,
    isolated: bool,
) -> Result<Value, String> {
    let mut session = lock.lock().map_err(|_| "Remote session unavailable")?;
    if session
        .as_mut()
        .is_some_and(|a| a.task.is_finished() || !a.proxy.active())
    {
        session.take();
    }
    let mut db = database(&root)?;
    match action {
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
                store::invalidate_codes(&db)?;
                *session = Some(connect_with(
                    host.ok_or("Remote service is unavailable in an isolated host")?,
                    &root,
                    isolated,
                )?);
            }
        }
        Action::Disable => {
            preference::set(&db, false, false)?;
            session.take();
            store::invalidate_codes(&db)?;
        }
        Action::Issue {
            organizations,
            organization,
            writable,
        } => {
            if session.is_none() {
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
    let (restore, error) = preference::read(&db)?;
    Ok(
        json!({"pendingCodeId":store::pending_code(&db,store::unix_now())?,"url":session.as_ref().map(|s|s.proxy.origin.clone()),"devices":store::devices(&db)?,"restoreOnLaunch":restore,"restoreError":error}),
    )
}
pub(crate) fn is_enabled() -> bool {
    let shared = Remote::shared();
    let Ok(mut session) = shared.0.lock() else {
        return false;
    };
    if session
        .as_mut()
        .is_some_and(|a| a.task.is_finished() || !a.proxy.active())
    {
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
    control(host, &shared.0, root.to_path_buf(), action).map(|_| ())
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
    let isolated = isolated_profile();
    if isolated || !root.join("workspace.sqlite3").is_file() {
        return;
    }
    let root = root.to_owned();
    let lock = app.state::<Remote>().0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| -> Result<(), String> {
            let db = database(&root)?;
            let mut active = lock.lock().map_err(|_| "Remote session unavailable")?;
            if active.is_some() || !preference::should_restore(&db, isolated)? {
                return Ok(());
            }
            store::invalidate_codes(&db)?;
            match connect(host, &root) {
                Ok(session) => {
                    *active = Some(session);
                    preference::set(&db, true, true)?;
                }
                Err(error) => preference::failed(&db, &error)?,
            }
            Ok(())
        })();
        if result.is_err() {
            eprintln!("Could not restore the private remote connection");
        }
    });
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
#[tauri::command]
pub async fn remote_control(
    profile: State<'_, ProfileRoot>,
    remote: State<'_, Remote>,
    action: Action,
) -> Result<Value, String> {
    let root = profile.0.clone();
    let lock = Arc::clone(&remote.0);
    let host = remote
        .1
        .lock()
        .map_err(|_| "Remote service unavailable")?
        .clone();
    tauri::async_runtime::spawn_blocking(move || control(host, &lock, root, action))
        .await
        .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod rpc_tests;
