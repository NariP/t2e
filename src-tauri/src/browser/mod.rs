pub mod billing;
pub mod chrome_import;
pub mod forms;
mod isolated;
pub mod login;
pub mod page;
pub mod page_script;
use crate::profile::ProfileRoot;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    path::Path,
    sync::{LazyLock, Mutex, OnceLock},
};
use tauri::{
    webview::{NewWindowResponse, WebviewBuilder},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl,
};
use uuid::Uuid;

pub(crate) fn login_code(
    org: &str,
    tab: Uuid,
    mut args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let app = app_handle().ok_or("Browser unavailable")?;
    let view = app
        .get_webview(&tab_label(scope(&app, org)?, tab))
        .ok_or("Login tab unavailable")?;
    let url = view.url().map_err(|_| "Login page unavailable")?;
    if url.scheme() != "https" {
        return Err("HTTPS required".into());
    }
    let payload = args.to_string();
    crate::workspace::tools::login_code::wipe(&mut args);
    let result = isolated::evaluate(
        &view,
        include_str!("../../../integrations/browser-engine/src/login-code.mjs"),
        payload,
    )?;
    if result["status"] == "ready" && result["address"] != url.origin().ascii_serialization() {
        return Err("Login tab changed".into());
    }
    Ok(result)
}

const PREFIX: &str = "t2e-site-";

fn scope_id(root: &Path, org: &str) -> Result<[u8; 16], String> {
    if org.trim().is_empty() || org.len() > 180 || org.chars().any(char::is_control) {
        return Err("Choose a browser organization".into());
    }
    let mut hash = Sha256::new();
    hash.update(b"t2e-website-store\0");
    hash.update(root.as_os_str().as_encoded_bytes());
    hash.update([0]);
    hash.update(org.as_bytes());
    Ok(hash.finalize()[..16].try_into().expect("SHA-256 digest"))
}
pub(crate) fn tab_label(scope: [u8; 16], tab: Uuid) -> String {
    format!(
        "{PREFIX}{}-{}",
        Uuid::from_bytes(scope).simple(),
        tab.simple()
    )
}
pub fn shell_navigation(url: &url::Url, development: bool) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    (url.host_str() == Some("localhost") && url.scheme() == "tauri" && url.port().is_none())
        || (url.host_str() == Some("tauri.localhost")
            && url.scheme() == "http"
            && url.port().is_none())
        || (development && url.origin().ascii_serialization() == "http://127.0.0.1:1431")
}
pub fn window_navigation(url: &url::Url, development: bool) -> bool {
    shell_navigation(url, development) || crate::organizations::pages::is_address(url)
}
fn safari_version() -> Option<String> {
    plist::Value::from_file("/Applications/Safari.app/Contents/Info.plist")
        .ok()?
        .as_dictionary()?
        .get("CFBundleShortVersionString")?
        .as_string()
        .map(str::to_owned)
}
fn safari_agent(version: Option<&str>) -> String {
    let version = version
        .filter(|v| {
            !v.is_empty() && v.len() <= 16 && v.bytes().all(|c| c.is_ascii_digit() || c == b'.')
        })
        .unwrap_or("26.0");
    format!("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{version} Safari/605.1.15")
}
pub(crate) fn web_url(raw: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(raw).map_err(|_| "Enter a complete HTTP(S) address")?;
    if raw.len() > 8192
        || !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || matches!(url.host_str(), Some("ipc.localhost" | "tauri.localhost"))
        || url.origin().ascii_serialization() == "http://127.0.0.1:1431"
    {
        return Err("Choose a website address without embedded credentials".into());
    }
    Ok(url)
}
#[derive(Clone, Copy, Deserialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}
impl Bounds {
    fn rect(self) -> Result<tauri::Rect, String> {
        let Self {
            x,
            y,
            width,
            height,
        } = self;
        if ![x, y, width, height]
            .iter()
            .all(|n| n.is_finite() && *n >= 0.0 && *n <= 32768.0)
            || width < 16.0
            || height < 16.0
        {
            return Err("Browser area is outside the window".into());
        }
        Ok(tauri::Rect {
            position: LogicalPosition::new(x, y).into(),
            size: LogicalSize::new(width, height).into(),
        })
    }
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Hide,
    Show {
        org: String,
        tab: Uuid,
        url: String,
        bounds: Bounds,
        #[serde(default)]
        hidden: bool,
    },
    Navigate {
        org: String,
        tab: Uuid,
        url: String,
    },
    Back {
        org: String,
        tab: Uuid,
    },
    Forward {
        org: String,
        tab: Uuid,
    },
    Reload {
        org: String,
        tab: Uuid,
    },
    Sound {
        org: String,
        tab: Uuid,
        on: bool,
    },
    Close {
        org: String,
        tab: Uuid,
    },
}
static SOUND: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);
fn keeps_own_sound(org: &str) -> bool {
    org.contains(':')
}
fn has_sound(org: &str, label: &str) -> bool {
    keeps_own_sound(org) || SOUND.lock().is_ok_and(|on| on.contains(label))
}
fn remember_sound(label: &str, on: bool) {
    if let Ok(mut tabs) = SOUND.lock() {
        if on {
            tabs.insert(label.to_owned());
        } else {
            tabs.remove(label);
        }
    }
}
#[cfg(target_os = "macos")]
fn set_muted(view: &Webview, muted: bool) -> Result<(), String> {
    view.with_webview(move |native| unsafe {
        let wk: &objc2_web_kit::WKWebView = &*native.inner().cast();
        let action = objc2::sel!(_setPageMuted:);
        let supported: bool = objc2::msg_send![wk, respondsToSelector: action];
        if supported {
            let state = usize::from(muted);
            let _: () = objc2::msg_send![wk, _setPageMuted: state];
        }
    })
    .map_err(|e| e.to_string())
}
#[cfg(not(target_os = "macos"))]
fn set_muted(_: &Webview, _: bool) -> Result<(), String> {
    Ok(())
}
fn hide(app: &AppHandle) -> Result<(), String> {
    for (name, view) in app.webviews() {
        if name.starts_with(PREFIX) {
            view.hide().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
pub(crate) fn sub_space(org: &str) -> Result<Option<String>, String> {
    let Some((name, rest)) = org.split_once(':') else {
        return Ok(None);
    };
    let invalid = || "Choose a login profile".to_owned();
    if name.is_empty()
        || name.len() > 32
        || !name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    {
        return Err(invalid());
    }
    let (owner, profile) = rest.split_once(':').ok_or_else(invalid)?;
    if profile.is_empty() || profile.len() > 256 || profile.contains(':') {
        return Err(invalid());
    }
    let owner = percent_encoding::percent_decode_str(owner)
        .decode_utf8()
        .map_err(|_| "Invalid organization")?;
    if owner.is_empty() || owner.contains(':') {
        return Err(invalid());
    }
    Ok(Some(owner.into_owned()))
}
pub(crate) fn scope(app: &AppHandle, org: &str) -> Result<[u8; 16], String> {
    let root = app.state::<ProfileRoot>();
    if let Some(owner) = sub_space(org)? {
        scope(app, &owner)?;
        return scope_id(&root.0, org);
    }
    let directory = root.read("organizations").map_err(|e| e.to_string())?;
    let found = directory
        .as_ref()
        .and_then(|v| v["organizations"].as_array())
        .map_or(org == "personal", |rows| {
            rows.iter().any(|row| row["id"] == org)
        });
    if !found {
        return Err("This organization is unavailable".into());
    }
    scope_id(&root.0, org)
}
fn display(
    app: &AppHandle,
    org: &str,
    tab: Uuid,
    raw: &str,
    bounds: Bounds,
    hidden: bool,
) -> Result<(), String> {
    let rect = bounds.rect()?;
    let store = scope(app, org)?;
    let label = tab_label(store, tab);
    let url = web_url(raw)?;
    if !hidden {
        hide(app)?;
    }
    let view = if let Some(v) = app.get_webview(&label) {
        v
    } else {
        if app
            .webviews()
            .keys()
            .filter(|s| s.starts_with(PREFIX))
            .count()
            >= 32
        {
            return Err("Close a browser tab before opening another".into());
        }
        let event_org = org.to_owned();
        let title_org = org.to_owned();
        let popup_org = org.to_owned();
        let main = app.clone();
        let builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
            .focused(!hidden)
            .user_agent(&safari_agent(safari_version().as_deref()))
            .data_store_identifier(store)
            .on_navigation(|url| web_url(url.as_str()).is_ok())
            .on_document_title_changed(move |view, title| {
                let _ = view.emit_to(
                    "main",
                    "t2e:browser-title",
                    json!({"org":title_org,"id":tab,"title":title}),
                );
            })
            .on_new_window(move |url, _| {
                if web_url(url.as_str()).is_ok() {
                    let _ = main.emit_to(
                        "main",
                        "t2e:browser-popup",
                        json!({"org":popup_org,"url":url.as_str()}),
                    );
                }
                NewWindowResponse::Deny
            })
            .on_page_load(move |view, payload| {
                if web_url(payload.url().as_str()).is_ok() {
                    let _ = view.emit_to(
                        "main",
                        "t2e:browser-address",
                        json!({"org":event_org,"tab":tab,"url":payload.url().as_str()}),
                    );
                }
            });
        app.get_window("main")
            .ok_or("Desktop window is unavailable")?
            .add_child(builder, rect.position, rect.size)
            .map_err(|e| e.to_string())?
    };
    set_muted(&view, !has_sound(org, &label))?;
    view.set_bounds(rect)
        .and_then(|_| if hidden { view.hide() } else { view.show() })
        .map_err(|e| e.to_string())
}
fn history(view: Webview, back: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return view
        .with_webview(move |native| unsafe {
            let wk: &objc2_web_kit::WKWebView = &*native.inner().cast();
            if back {
                wk.goBack();
            } else {
                wk.goForward();
            }
        })
        .map_err(|e| e.to_string());
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (view, back);
        Err("Browser history requires macOS".into())
    }
}
pub(crate) fn apply(app: &AppHandle, request: Request) -> Result<(), String> {
    let (org, tab) = match &request {
        Request::Hide => return hide(app),
        Request::Show {
            org,
            tab,
            url,
            bounds,
            hidden,
        } => return display(app, org, *tab, url, *bounds, *hidden),
        Request::Navigate { org, tab, .. }
        | Request::Back { org, tab }
        | Request::Forward { org, tab }
        | Request::Reload { org, tab }
        | Request::Sound { org, tab, .. }
        | Request::Close { org, tab } => (org, *tab),
    };
    let label = tab_label(scope(app, org)?, tab);
    let Some(view) = app.get_webview(&label) else {
        return if matches!(request, Request::Close { .. }) {
            Ok(())
        } else {
            Err("This tab is closed".into())
        };
    };
    match request {
        Request::Navigate { url, .. } => view.navigate(web_url(&url)?),
        Request::Back { .. } => return history(view, true),
        Request::Forward { .. } => return history(view, false),
        Request::Reload { .. } => view.reload(),
        Request::Sound { org, tab, on } => {
            set_muted(&view, !on)?;
            remember_sound(&label, on);
            view.emit_to(
                "main",
                "t2e:browser-sound",
                json!({"org":org,"id":tab,"sound":on}),
            )
        }
        Request::Close { .. } => {
            remember_sound(&label, false);
            view.close()
        }
        _ => unreachable!(),
    }
    .map_err(|e| e.to_string())
}
static APP: OnceLock<AppHandle> = OnceLock::new();
pub fn attach(app: AppHandle) {
    let _ = APP.set(app);
}
pub(crate) fn app_handle() -> Option<AppHandle> {
    APP.get().cloned()
}
pub(crate) fn default_bounds() -> Bounds {
    Bounds {
        x: 0.0,
        y: 0.0,
        width: 1024.0,
        height: 768.0,
    }
}
pub(crate) fn list_tabs(app: &AppHandle, org: &str) -> Result<Vec<serde_json::Value>, String> {
    let prefix = format!("{PREFIX}{}-", Uuid::from_bytes(scope(app, org)?).simple());
    let mut tabs = Vec::new();
    for (label, view) in app.webviews() {
        let Some(id_part) = label.strip_prefix(&prefix) else {
            continue;
        };
        let Ok(tab) = Uuid::parse_str(id_part) else {
            continue;
        };
        let url = view
            .url()
            .ok()
            .map(|u| serde_json::Value::String(u.to_string()))
            .unwrap_or(serde_json::Value::Null);
        tabs.push((tab.to_string(), url));
    }
    tabs.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(tabs
        .into_iter()
        .map(|(tab_id, url)| json!({"tabId": tab_id, "url": url}))
        .collect())
}
#[tauri::command]
pub async fn browser_control(app: AppHandle, request: Request) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || apply(&app, request))
        .await
        .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests;
