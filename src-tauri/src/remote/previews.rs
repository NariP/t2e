use crate::browser;
use std::{
    collections::HashMap,
    fs::OpenOptions,
    io::Read,
    net::{Ipv4Addr, Ipv6Addr},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;
const LIMIT: usize = 8 * 1024 * 1024;
pub(crate) type Shared = Arc<Mutex<Bank>>;
#[derive(Clone)]
pub(crate) struct Payload {
    pub bytes: Arc<[u8]>,
    pub mime: &'static str,
}
fn media_type(name: &str, bytes: &[u8]) -> Option<&'static str> {
    let mime = crate::storage::media::mime(name)?;
    let matches = match mime {
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "video/mp4" | "video/quicktime" | "audio/mp4" => {
            bytes.get(4..8) == Some(b"ftyp") && bytes.len() >= 12
        }
        "video/webm" => bytes.starts_with(b"\x1a\x45\xdf\xa3"),
        "audio/mpeg" => bytes.starts_with(b"ID3") || matches!(bytes,[0xff,b,..] if *b & 0xe0==0xe0),
        "audio/wav" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE"),
        "audio/ogg" => bytes.starts_with(b"OggS"),
        "audio/flac" => bytes.starts_with(b"fLaC"),
        _ => false,
    };
    matches.then_some(mime)
}
impl Payload {
    pub fn file(path: &Path) -> Result<Self, String> {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Select a file")?;
        if name.starts_with('.') {
            return Err("Choose a document or image".into());
        }
        let mut raw = OpenOptions::new()
            .read(true)
            .custom_flags(
                rustix::fs::OFlags::NOFOLLOW.bits() as i32
                    | rustix::fs::OFlags::NONBLOCK.bits() as i32,
            )
            .open(path)
            .map_err(|_| "Cannot open the selected regular file")?;
        let meta = raw.metadata().map_err(|_| "Cannot inspect selected file")?;
        if !meta.is_file() || meta.len() > LIMIT as u64 {
            return Err("Choose a regular file of at most 8 MiB".into());
        }
        let mut bytes = Vec::new();
        (&mut raw)
            .take((LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| "Could not read the selected file")?;
        if bytes.len() > LIMIT {
            return Err("Selected file grew beyond 8 MiB".into());
        }
        let ext = path
            .extension()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let mime = match ext.as_str() {
            "png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "image/png",
            "jpg" | "jpeg" if bytes.starts_with(b"\xff\xd8\xff") => "image/jpeg",
            "pdf" if bytes.starts_with(b"%PDF-") => "application/pdf",
            "txt" | "md" | "csv" | "html" | "htm" | "json"
                if std::str::from_utf8(&bytes).is_ok() && !bytes.contains(&0) =>
            {
                "text/plain; charset=utf-8"
            }
            _ => media_type(name, &bytes).ok_or("Unsupported preview format")?,
        };
        Ok(Self {
            bytes: bytes.into(),
            mime,
        })
    }
}
struct Snapshot {
    project: Option<serde_json::Value>,
    org: String,
    expires: i64,
    payload: Payload,
}
#[derive(Default)]
pub(crate) struct Bank(HashMap<Uuid, Snapshot>);
impl Bank {
    pub fn publish(
        &mut self,
        org: &str,
        payload: Payload,
        minutes: u16,
        now: i64,
    ) -> Result<Uuid, String> {
        if !(1..=60).contains(&minutes) || org.trim().is_empty() || payload.bytes.len() > LIMIT {
            return Err("Choose an organization and a duration of 1–60 minutes".into());
        }
        self.0.retain(|_, s| s.expires > now);
        if self.0.len() >= 32
            || self
                .0
                .values()
                .map(|s| s.payload.bytes.len())
                .sum::<usize>()
                + payload.bytes.len()
                > 32 * 1024 * 1024
        {
            return Err("Preview limit reached. Revoke an active link or wait for expiry".into());
        }
        let id = Uuid::new_v4();
        self.0.insert(
            id,
            Snapshot {
                org: org.into(),
                project: None,
                expires: now + i64::from(minutes) * 60,
                payload,
            },
        );
        Ok(id)
    }
    pub fn get(&mut self, id: &Uuid, org: &str, now: i64) -> Result<Payload, String> {
        self.0.retain(|_, s| s.expires > now);
        self.0
            .get(id)
            .filter(|s| s.org == org)
            .map(|s| s.payload.clone())
            .ok_or("Preview unavailable".into())
    }
    pub fn revoke(&mut self, id: &Uuid) {
        self.0.remove(id);
    }
}
pub(super) fn local_site(raw: &str) -> bool {
    let Ok(url) = browser::web_url(raw) else {
        return false;
    };
    match url.host() {
        Some(url::Host::Ipv4(ip)) => ip == Ipv4Addr::LOCALHOST,
        Some(url::Host::Ipv6(ip)) => ip == Ipv6Addr::LOCALHOST,
        Some(url::Host::Domain("localhost")) => true,
        _ => false,
    }
}
#[cfg(target_os = "macos")]
fn snapshot(view: tauri::Webview) -> Result<Payload, String> {
    use std::{sync::mpsc, time::Duration};
    let original = view.url().map_err(|_| "No active local site")?;
    if !local_site(original.as_str()) {
        return Err("Select an open loopback site".into());
    }
    let (tx, rx) = mpsc::sync_channel(1);
    view.with_webview(move |native| unsafe {
        let wk: &objc2_web_kit::WKWebView = &*native.inner().cast();
        let callback = block2::RcBlock::new(
            move |data: *mut objc2_foundation::NSData, error: *mut objc2_foundation::NSError| {
                let result = if !error.is_null() || data.is_null() {
                    Err("Could not capture this local page")
                } else {
                    let bytes = &*data;
                    if bytes.len() > LIMIT {
                        Err("Local page snapshot exceeds 8 MiB")
                    } else {
                        Ok(bytes.to_vec())
                    }
                };
                let _ = tx.try_send(result);
            },
        );
        wk.createPDFWithConfiguration_completionHandler(None, &callback);
    })
    .map_err(|_| "Local browser tab unavailable")?;
    let bytes = rx
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| "Local site capture timed out")??;
    if view.url().map_err(|_| "Local tab closed")? != original || !bytes.starts_with(b"%PDF-") {
        return Err("Local site changed during capture".into());
    }
    Ok(Payload {
        bytes: bytes.into(),
        mime: "application/pdf",
    })
}
#[cfg(not(target_os = "macos"))]
fn snapshot(_: tauri::Webview) -> Result<Payload, String> {
    Err("Local site snapshots require macOS".into())
}
#[derive(serde::Serialize)]
pub struct Link {
    id: Uuid,
    url: String,
    minutes: u16,
}
#[tauri::command]
pub async fn remote_share_preview(
    app: AppHandle,
    remote: State<'_, super::Remote>,
    org: String,
    minutes: u16,
    tab: Option<Uuid>,
) -> Result<Option<Link>, String> {
    if !(1..=60).contains(&minutes) {
        return Err("Choose a duration from 1 to 60 minutes".into());
    }
    let store = browser::scope(&app, &org)?;
    let (origin, bank) = {
        let active = remote.0.lock().map_err(|_| "Remote service unavailable")?;
        let s = active
            .as_ref()
            .ok_or("Turn on private remote access first")?;
        (s.proxy.origin.clone(), s.previews.clone())
    };
    let payload = if let Some(id) = tab {
        let view = app
            .get_webview(&browser::tab_label(store, id))
            .ok_or("This site tab is closed")?;
        tauri::async_runtime::spawn_blocking(move || snapshot(view))
            .await
            .map_err(|e| e.to_string())??
    } else {
        if std::env::var_os("T2E_PROFILE_ROOT").is_some() {
            return Err("Desktop file selection is disabled in an isolated profile".into());
        }
        let Some(file) = rfd::AsyncFileDialog::new()
            .add_filter(
                "Preview",
                &[
                    "txt", "md", "csv", "json", "html", "pdf", "png", "jpg", "jpeg",
                ],
            )
            .pick_file()
            .await
        else {
            return Ok(None);
        };
        let path = file.path().to_owned();
        tauri::async_runtime::spawn_blocking(move || Payload::file(&path))
            .await
            .map_err(|e| e.to_string())??
    };
    let active = remote.0.lock().map_err(|_| "Remote service unavailable")?;
    if active
        .as_ref()
        .is_none_or(|s| !Arc::ptr_eq(&s.previews, &bank))
    {
        return Err("Remote session changed. Share the snapshot again".into());
    }
    let id = bank
        .lock()
        .map_err(|_| "Preview service unavailable")?
        .publish(&org, payload, minutes, super::store::unix_now())?;
    Ok(Some(Link {
        id,
        url: format!("{origin}/api/preview/{id}"),
        minutes,
    }))
}

fn project_org(root: &std::path::Path, project: &str) -> Result<String, String> {
    let db = crate::workspace::model::database(root)?;
    let org: String = db
        .query_row(
            "SELECT org FROM spaces WHERE id=? AND kind='project' AND connected=1",
            [project],
            |r| r.get(0),
        )
        .map_err(|_| "Choose a connected project")?;
    crate::today::dialogue::privacy(root, &org)?;
    Ok(org)
}

#[tauri::command(async)]
pub fn preview_create(
    root: State<crate::profile::ProfileRoot>,
    remote: State<super::Remote>,
    project_id: String,
    path: String,
) -> Result<serde_json::Value, String> {
    let active = remote.0.lock().map_err(|_| "Remote service unavailable")?;
    let service = active.as_ref().ok_or("먼저 원격 연결을 켜 주세요.")?;
    create(
        &root.0,
        &service.previews,
        &service.proxy.origin,
        &project_id,
        &path,
    )
}
pub(super) fn create(
    root: &Path,
    shared: &Shared,
    origin: &str,
    project_id: &str,
    path: &str,
) -> Result<serde_json::Value, String> {
    use crate::storage::{outputs, project_host};
    let org = project_org(root, project_id)?;
    let folder = project_host::project_folder(root, project_id)?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let item = outputs::describe(&folder, Path::new(path))?;
    let file = outputs::checked_path(&folder, &item)?;
    let payload = Payload::file(&file)?;
    outputs::checked_path(&folder, &item)?;
    let kind = match payload.mime.split_once('/') {
        Some(("application", "pdf")) => "pdf",
        Some((kind, _)) => kind,
        None => return Err("Unsupported preview format".into()),
    };
    let now = super::store::unix_now();
    let mut bank = shared.lock().map_err(|_| "Preview service unavailable")?;
    let id = bank.publish(&org, payload, 15, now)?;
    let data = serde_json::json!({"id":id,"projectId":project_id,"source":path,"name":file.file_name().and_then(|s|s.to_str()),"kind":kind,"modified":now,"size":item.bytes,"files":[path],"warnings":[],"url":format!("{origin}/api/preview/{id}")});
    bank.0.get_mut(&id).ok_or("Preview unavailable")?.project = Some(data.clone());
    Ok(data)
}
#[tauri::command(async)]
pub fn preview_list(
    root: State<crate::profile::ProfileRoot>,
    remote: State<super::Remote>,
    project_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let org = project_org(&root.0, &project_id)?;
    let active = remote.0.lock().map_err(|_| "Remote service unavailable")?;
    let Some(service) = active.as_ref() else {
        return Ok(Vec::new());
    };
    list(&service.previews, &org, &project_id)
}
pub(super) fn list(
    shared: &Shared,
    org: &str,
    project_id: &str,
) -> Result<Vec<serde_json::Value>, String> {
    let bank = shared.lock().map_err(|_| "Preview service unavailable")?;
    let mut rows: Vec<_> = bank
        .0
        .values()
        .filter(|s| s.org == org && s.expires > super::store::unix_now())
        .filter_map(|s| s.project.as_ref())
        .filter(|r| r["projectId"] == project_id)
        .cloned()
        .collect();
    rows.sort_by_key(|v| std::cmp::Reverse(v["modified"].as_i64()));
    Ok(rows)
}
#[tauri::command(async)]
pub fn preview_open(
    root: State<crate::profile::ProfileRoot>,
    remote: State<super::Remote>,
    project_id: String,
    id: Uuid,
) -> Result<serde_json::Value, String> {
    let org = project_org(&root.0, &project_id)?;
    let active = remote.0.lock().map_err(|_| "Remote service unavailable")?;
    let service = active.as_ref().ok_or("Remote access is off")?;
    open(&service.previews, &org, &project_id, id)
}
pub(super) fn open(
    shared: &Shared,
    org: &str,
    project_id: &str,
    id: Uuid,
) -> Result<serde_json::Value, String> {
    let bank = shared.lock().map_err(|_| "Preview service unavailable")?;
    let snapshot = bank
        .0
        .get(&id)
        .filter(|s| s.expires > super::store::unix_now() && s.org == org)
        .ok_or("Preview expired or unavailable")?;
    let data = snapshot
        .project
        .as_ref()
        .filter(|p| p["projectId"] == project_id)
        .ok_or("Choose a preview in this project")?;
    Ok(serde_json::json!({"preview":data,"url":data["url"],"expires":snapshot.expires}))
}

pub(super) fn remove(shared: &Shared, orgs: &[String], id: Uuid) -> Result<(), String> {
    let mut bank = shared.lock().map_err(|_| "Preview service unavailable")?;
    let snapshot = bank.0.get(&id).ok_or("Preview unavailable")?;
    if !orgs.contains(&snapshot.org) || snapshot.project.is_none() {
        return Err("Outside device scope".into());
    }
    bank.revoke(&id);
    Ok(())
}
