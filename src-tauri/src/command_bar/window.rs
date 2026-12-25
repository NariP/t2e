use super::{hide, notify, settings, CommandBar, FrontWindow, Mode, Settings, Shortcut, LABEL};
use crate::profile::ProfileRoot;
use tauri::{AppHandle, Manager};

#[cfg(target_os = "macos")]
use std::{
    ffi::{c_char, c_void, CStr},
    sync::OnceLock,
};

#[cfg(target_os = "macos")]
static APP: OnceLock<AppHandle> = OnceLock::new();

pub(super) fn app() -> Option<AppHandle> {
    #[cfg(target_os = "macos")]
    return APP.get().cloned();
    #[cfg(not(target_os = "macos"))]
    None
}

#[cfg(target_os = "macos")]
const OPENED_APP_FRONTS_WITHIN: std::time::Duration = std::time::Duration::from_secs(3);

#[cfg(target_os = "macos")]
static ATTACHED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(target_os = "macos")]
extern "C" {
    fn t2e_command_bar_attach(owner: *mut c_void, callback: extern "C" fn(i32)) -> bool;
    fn t2e_command_bar_present(mode: i32);
    fn t2e_command_bar_fit(height: f64);
    fn t2e_command_bar_drag();
    fn t2e_command_bar_glass() -> bool;
    fn t2e_command_bar_back(card: *const f64, menu: *const f64);
    fn t2e_command_bar_shortcut(shortcut: i32, callback: extern "C" fn(i32)) -> i32;
    fn t2e_command_bar_frontmost() -> *mut c_char;
    fn t2e_free_ax(value: *mut c_char);
}

#[cfg(target_os = "macos")]
extern "C" fn event(kind: i32) {
    let handled = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| handle_event(kind)));
    if handled.is_err() {
        eprintln!("command bar: the shortcut handler failed");
    }
}

#[cfg(target_os = "macos")]
fn handle_event(kind: i32) {
    let Some(app) = APP.get() else { return };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || match kind {
        0 => open_now(&handle, true),
        1 | 2 => {
            let state = handle.state::<CommandBar>();
            let Ok(mut bar) = state.0.lock() else { return };
            if bar.mode != Mode::Input {
                return;
            }
            if bar.keeps_keys(
                kind == 1,
                crate::agent_desktop::acted_within(OPENED_APP_FRONTS_WITHIN),
            ) {
                drop(bar);
                present(&handle, Mode::Input);
                return;
            }
            bar.rest();
            drop(bar);
            present(&handle, Mode::Hud);
            notify(&handle);
        }
        _ => {}
    });
}

#[cfg(target_os = "macos")]
fn capture() -> Option<FrontWindow> {
    unsafe {
        let ptr = t2e_command_bar_frontmost();
        if ptr.is_null() {
            return None;
        }
        let value = serde_json::from_slice::<FrontWindow>(CStr::from_ptr(ptr).to_bytes()).ok();
        t2e_free_ax(ptr);
        value.and_then(FrontWindow::sanitized)
    }
}

#[cfg(target_os = "macos")]
fn attach(app: &AppHandle, root: &ProfileRoot) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    APP.get_or_init(|| app.clone());
    if ATTACHED.load(Ordering::Acquire) {
        return Ok(());
    }
    let host = if let Some(host) = app.get_webview_window(LABEL) {
        host
    } else {
        use tauri::{WebviewUrl, WebviewWindowBuilder};
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html?bar=1".into()))
            .on_navigation(|url| crate::browser::shell_navigation(url, cfg!(debug_assertions)))
            .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
            .title("Tii Overlay")
            .inner_size(640.0, 204.0)
            .visible(false)
            .focused(false)
            .accept_first_mouse(true)
            .decorations(false)
            .transparent(true)
            .data_store_identifier(root.webview_id())
            .build()
            .map_err(crate::err)?
    };
    let owner = host.ns_window().map_err(crate::err)?;
    if !unsafe { t2e_command_bar_attach(owner, event) } {
        return Err("티이 오버레이의 화면을 준비하지 못했어요.".into());
    }
    ATTACHED.store(true, Ordering::Release);
    Ok(())
}

#[cfg(target_os = "macos")]
fn open_now(app: &AppHandle, toggle: bool) {
    let state = app.state::<CommandBar>();
    let Ok(mut bar) = state.0.lock() else { return };
    if toggle && bar.mode == Mode::Input {
        drop(bar);
        hide(app);
        return;
    }
    let root = app.state::<ProfileRoot>();
    let source = settings(&root)
        .ok()
        .filter(|settings| settings.attach_frontmost_window)
        .and_then(|_| capture());
    bar.generation = bar.generation.wrapping_add(1);
    let generation = bar.generation;
    bar.source = source.clone();
    bar.mode = Mode::Input;
    let mode = bar.mode;
    drop(bar);
    if let Err(error) = attach(app, &root) {
        eprintln!("command bar: {error}");
        hide(app);
        return;
    }
    present(app, mode);
    notify(app);
    if let Some(source) = source {
        let app = app.clone();
        let root = root.0.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Ok(preferences) = settings(&ProfileRoot(root.clone())) {
                super::windows::refresh(&app, &preferences);
            }
            let id = crate::agent_desktop::front_window_id(&root, &source);
            if let Ok(mut bar) = app.state::<CommandBar>().0.lock() {
                if bar.generation == generation && bar.mode == Mode::Input {
                    if let Some(source) = &mut bar.source {
                        source.window_id = id;
                    }
                }
            }
            notify(&app);
        });
    }
}

pub(super) fn open(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || open_now(&handle, true));
    }
}

pub(super) fn input(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || open_now(&handle, false));
    }
}

pub(super) fn present(app: &AppHandle, mode: Mode) {
    #[cfg(target_os = "macos")]
    {
        fn code(mode: Mode) -> i32 {
            match mode {
                Mode::Hidden => 0,
                Mode::Input => 1,
                Mode::Hud => 2,
                Mode::Approval => 3,
                Mode::Done | Mode::Error => 4,
            }
        }
        let mode = code(mode);
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let state = handle.state::<CommandBar>();
            if state.0.lock().is_ok_and(|bar| code(bar.mode) == mode) {
                unsafe { t2e_command_bar_present(mode) };
            }
        });
    }
}

pub(super) type Surface = [f64; 4];

pub(super) fn surface(rect: Option<Surface>) -> Surface {
    rect.filter(|rect| rect.iter().all(|side| side.is_finite()))
        .map(|rect| rect.map(|side| side.clamp(0.0, 640.0)))
        .unwrap_or_default()
}

pub(super) fn glass() -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { t2e_command_bar_glass() }
    }
    #[cfg(not(target_os = "macos"))]
    false
}

pub(super) fn fit(app: &AppHandle, height: f64, card: Surface, menu: Surface) {
    #[cfg(target_os = "macos")]
    {
        let height = height.clamp(40.0, 420.0);
        let _ = app.run_on_main_thread(move || unsafe {
            t2e_command_bar_fit(height);
            t2e_command_bar_back(card.as_ptr(), menu.as_ptr());
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, height, card, menu);
}

pub(super) fn drag(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.run_on_main_thread(|| unsafe { t2e_command_bar_drag() });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

pub(super) fn preload(app: &AppHandle, settings: &Settings) {
    #[cfg(target_os = "macos")]
    {
        let code = shortcut_code(
            settings.enabled,
            crate::dev::isolated(),
            std::env::var_os("T2E_PROFILE_ROOT").is_some(),
            settings.shortcut,
        );
        if code == 0 {
            return;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let root = handle.state::<ProfileRoot>();
            if let Err(error) = attach(&handle, &root) {
                eprintln!("command bar: {error}");
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, settings);
}

fn shortcut_code(enabled: bool, isolated: bool, explicit_profile: bool, shortcut: Shortcut) -> i32 {
    if !enabled || isolated || explicit_profile {
        return 0;
    }
    match shortcut {
        Shortcut::OptionSpace => 1,
        Shortcut::OptionShiftSpace => 2,
    }
}

pub(super) fn shortcut(app: &AppHandle, settings: &Settings) {
    #[cfg(target_os = "macos")]
    {
        APP.get_or_init(|| app.clone());
        let code = shortcut_code(
            settings.enabled,
            crate::dev::isolated(),
            std::env::var_os("T2E_PROFILE_ROOT").is_some(),
            settings.shortcut,
        );
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let status = unsafe { t2e_command_bar_shortcut(code, event) };
            if let Ok(mut bar) = handle.state::<CommandBar>().0.lock() {
                bar.shortcut_error = (status != 0).then(|| {
                    super::in_language(
                        &handle.state::<crate::profile::ProfileRoot>(),
                        "다른 앱이 단축키를 사용 중이에요. 티이 오버레이에서 단축키를 바꿔 주세요.",
                        "Another app uses this shortcut. Change it in the Tii Overlay menu.",
                    )
                });
            }
            notify(&handle);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glass_backing_ignores_rects_that_are_missing_or_not_numbers() {
        assert_eq!(surface(None), [0.0; 4]);
        assert_eq!(surface(Some([12.0, 8.0, f64::NAN, 40.0])), [0.0; 4]);
        assert_eq!(
            surface(Some([12.0, 8.0, 440.0, 9000.0])),
            [12.0, 8.0, 440.0, 640.0]
        );
    }

    #[test]
    fn global_shortcut_is_registered_only_for_normal_enabled_profiles() {
        assert_eq!(shortcut_code(true, false, false, Shortcut::OptionSpace), 1);
        assert_eq!(shortcut_code(false, false, false, Shortcut::OptionSpace), 0);
        assert_eq!(shortcut_code(true, true, false, Shortcut::OptionSpace), 0);
        assert_eq!(shortcut_code(true, false, true, Shortcut::OptionSpace), 0);
    }
}
