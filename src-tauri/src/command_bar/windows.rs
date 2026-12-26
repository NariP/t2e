use super::{settings, Settings, LABEL};
use crate::{language::Language, profile::ProfileRoot};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const LIMIT: usize = 24;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowRef {
    pub app_name: String,
    pub bundle_id: String,
    pub window_title: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Visible {
    pub id: i64,
    pub pid: i32,
    pub app_name: String,
    pub bundle_id: String,
    pub window_title: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Visible {
    fn reference(&self) -> WindowRef {
        WindowRef {
            app_name: self.app_name.clone(),
            bundle_id: self.bundle_id.clone(),
            window_title: self.window_title.clone(),
        }
    }

    fn same_app(&self, picked: &WindowRef) -> bool {
        if picked.bundle_id.is_empty() {
            self.app_name == picked.app_name
        } else {
            self.bundle_id == picked.bundle_id
        }
    }
}

fn clean(text: &str) -> String {
    text.chars()
        .filter(|ch| !ch.is_control())
        .take(160)
        .collect()
}

pub(super) fn allowed(windows: Vec<Visible>) -> Vec<Visible> {
    windows
        .into_iter()
        .filter(|window| {
            !window.app_name.is_empty()
                && !crate::agent_desktop::is_blocked_app(&window.app_name, &window.bundle_id)
        })
        .map(|mut window| {
            window.app_name = clean(&window.app_name);
            window.bundle_id = clean(&window.bundle_id);
            window.window_title = clean(&window.window_title);
            window
        })
        .collect()
}

pub(super) fn chosen(visible: &[Visible], picked: &[WindowRef]) -> Vec<i64> {
    let mut ids = Vec::new();
    for want in picked {
        let app: Vec<&Visible> = visible.iter().filter(|w| w.same_app(want)).collect();
        let exact = app.iter().find(|w| w.window_title == want.window_title);
        let found = exact.or(if app.len() == 1 { app.first() } else { None });
        if let Some(window) = found.filter(|window| !ids.contains(&window.id)) {
            ids.push(window.id);
        }
    }
    ids
}

pub(super) fn attached(visible: &[Visible], picked: &[WindowRef]) -> Vec<WindowRef> {
    let ids = chosen(visible, picked);
    let mut list: Vec<WindowRef> = Vec::new();
    for window in visible {
        if !ids.is_empty() && !ids.contains(&window.id) {
            continue;
        }
        let reference = window.reference();
        if !list.contains(&reference) {
            list.push(reference);
        }
        if list.len() == LIMIT {
            break;
        }
    }
    list
}

#[cfg(target_os = "macos")]
mod native {
    use super::Visible;
    use std::ffi::{c_char, CStr, CString};

    extern "C" {
        fn t2e_window_list() -> *mut c_char;
        fn t2e_window_pick(request: *const c_char, done: extern "C" fn(*const c_char));
        fn t2e_free_ax(value: *mut c_char);
    }

    pub(super) fn list() -> Vec<Visible> {
        unsafe {
            let ptr = t2e_window_list();
            if ptr.is_null() {
                return Vec::new();
            }
            let value = serde_json::from_slice(CStr::from_ptr(ptr).to_bytes()).unwrap_or_default();
            t2e_free_ax(ptr);
            value
        }
    }

    pub(super) fn pick(request: &serde_json::Value, done: extern "C" fn(*const c_char)) {
        if let Ok(text) = CString::new(request.to_string()) {
            unsafe { t2e_window_pick(text.as_ptr(), done) };
        }
    }

    pub(super) fn ids(raw: *const c_char) -> Option<Vec<i64>> {
        if raw.is_null() {
            return None;
        }
        serde_json::from_slice(unsafe { CStr::from_ptr(raw) }.to_bytes()).ok()
    }
}

pub(super) fn visible() -> Vec<Visible> {
    #[cfg(target_os = "macos")]
    {
        allowed(native::list())
    }
    #[cfg(not(target_os = "macos"))]
    Vec::new()
}

pub(super) fn refresh(app: &AppHandle, preferences: &Settings) {
    let windows = if preferences.attach_frontmost_window {
        attached(&visible(), &preferences.windows)
    } else {
        Vec::new()
    };
    super::change_bar(app, |bar| {
        if let Some(source) = &mut bar.source {
            source.windows = windows;
        }
    });
}

#[cfg(target_os = "macos")]
static PICKING: std::sync::Mutex<Option<(AppHandle, Vec<Visible>)>> = std::sync::Mutex::new(None);

#[cfg(target_os = "macos")]
extern "C" fn picked(raw: *const std::ffi::c_char) {
    let ids = native::ids(raw);
    let handled = std::panic::catch_unwind(move || {
        let Some((app, windows)) = PICKING.lock().ok().and_then(|mut slot| slot.take()) else {
            return;
        };
        let Some(ids) = ids else { return };
        tauri::async_runtime::spawn_blocking(move || {
            let root = app.state::<ProfileRoot>();
            let picked: Vec<WindowRef> = windows
                .iter()
                .filter(|window| ids.contains(&window.id))
                .map(Visible::reference)
                .take(LIMIT)
                .collect();
            let saved = super::manage::update(&root, |settings| {
                settings.windows = picked;
                settings.attach_frontmost_window = true;
                settings.clone()
            });
            match saved {
                Ok(preferences) => refresh(&app, &preferences),
                Err(error) => eprintln!("command bar: {error}"),
            }
        });
    });
    if handled.is_err() {
        eprintln!("command bar: the window picker failed");
    }
}

#[tauri::command(async)]
pub fn command_bar_pick(
    view: tauri::Webview,
    app: AppHandle,
    root: tauri::State<'_, ProfileRoot>,
) -> Result<(), String> {
    if view.label() != LABEL {
        return Err(Language::read(&root.0)
            .text(
                "Run this from the Tii Overlay.",
                "티이 오버레이에서 실행해 주세요.",
            )
            .into());
    }
    #[cfg(target_os = "macos")]
    {
        let preferences = settings(&root)?;
        let windows = visible();
        if windows.is_empty() {
            return Err(Language::read(&root.0)
                .text(
                    "There is no window to pick on this screen.",
                    "고를 수 있는 창이 화면에 없어요.",
                )
                .to_owned());
        }
        let request = serde_json::json!({
            "windows": windows,
            "selected": chosen(&windows, &preferences.windows),
            "hint": Language::read(&root.0).text(
                "Click a window to pick it · Click again to drop it · Enter to finish · Esc to cancel",
                "창을 눌러 고르기 · 다시 누르면 빼기 · Enter 완료 · Esc 취소",
            ),
        });
        *PICKING.lock().map_err(crate::err)? = Some((app.clone(), windows));
        app.run_on_main_thread(move || native::pick(&request, picked))
            .map_err(crate::err)?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, root);
    Ok(())
}
