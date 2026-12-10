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
    sync::{Arc, Mutex},
};
use tauri::{Manager, State};

#[derive(Default)]
pub struct Remote(Arc<Mutex<Option<Active>>>, Mutex<Option<Resume>>);
pub(super) type Resume = Arc<dyn Fn(String) + Send + Sync>;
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
        organization: String,
        writable: bool,
    },
    RevokePreview {
        id: uuid::Uuid,
    },
    Revoke {
        id: String,
    },
}

fn connect(resume: Resume, root: &Path) -> Result<Active, String> {
    if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("A test profile uses an isolated Tailscale transport.".into());
    }
    let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .map_err(|e| format!("Could not open loopback listener: {e}"))?;
    socket.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = socket.local_addr().map_err(|e| e.to_string())?.port();
    let proxy = serve::Proxy::open(port)?;
    let previews = previews::Shared::default();
    let router = http::with_resume(
        root.to_owned(),
        proxy.origin.clone(),
        previews.clone(),
        resume,
    );
    let listener = tokio::net::TcpListener::from_std(socket).map_err(|e| e.to_string())?;
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    Ok(Active {
        proxy,
        task,
        previews,
    })
}
fn control(
    resume: Option<Resume>,
    lock: &Mutex<Option<Active>>,
    root: PathBuf,
    action: Action,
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
        Action::ClientInbox { org } => return clients::inbox(&db, &org, store::unix_now()),
        Action::AcceptClientRequest { org, id } => {
            return clients::accept(&mut db, &org, id, store::unix_now())
        }
        Action::RespondClientRequest { org, id, text } => {
            return clients::respond(&mut db, &org, id, &text, store::unix_now())
        }
        Action::RestoreOnLaunch { enabled } => preference::set(&db, enabled, session.is_some())?,
        Action::Status => (),
        Action::Enable => {
            if session.is_none() {
                store::invalidate_codes(&db)?;
                *session = Some(connect(
                    resume.ok_or("Remote service is unavailable in an isolated host")?,
                    &root,
                )?);
            }
        }
        Action::Disable => {
            preference::set(&db, false, false)?;
            session.take();
            store::invalidate_codes(&db)?;
        }
        Action::Issue {
            organization,
            writable,
        } => {
            if session.is_none() {
                return Err("Enable a private Tailscale connection first".into());
            }
            let directory = ProfileRoot(root)
                .read("organizations")
                .map_err(|e| e.to_string())?;
            let valid = directory
                .as_ref()
                .and_then(|d| d["organizations"].as_array())
                .map(|items| items.iter().any(|o| o["id"] == organization))
                .unwrap_or(organization == "personal");
            if !valid {
                return Err("Select an existing organization".into());
            }
            let (code, expires) =
                store::issue(&mut db, &organization, writable, store::unix_now())?;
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
pub(crate) fn restore_on_launch(
    db: &rusqlite::Connection,
    enabled: Option<bool>,
) -> Result<bool, String> {
    if let Some(enabled) = enabled {
        preference::set(db, enabled, false)?;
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
    if let Ok(mut saved) = app.state::<Remote>().1.lock() {
        *saved = Some(resume.clone());
    }
    let isolated = crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some();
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
            match connect(resume, &root) {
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
#[tauri::command]
pub async fn remote_control(
    profile: State<'_, ProfileRoot>,
    remote: State<'_, Remote>,
    action: Action,
) -> Result<Value, String> {
    let root = profile.0.clone();
    let lock = Arc::clone(&remote.0);
    let resume = remote
        .1
        .lock()
        .map_err(|_| "Remote service unavailable")?
        .clone();
    tauri::async_runtime::spawn_blocking(move || control(resume, &lock, root, action))
        .await
        .map_err(|e| e.to_string())?
}
