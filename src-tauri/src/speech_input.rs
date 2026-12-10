use std::sync::OnceLock;
use tauri::{Emitter, Manager};

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

#[cfg(target_os = "macos")]
extern "C" {
    fn t2e_speech_start(
        id: *const std::ffi::c_char,
        language: *const std::ffi::c_char,
        callback: extern "C" fn(*const std::ffi::c_char),
    );
    fn t2e_speech_stop(id: *const std::ffi::c_char, cancel: bool);
}

#[cfg(target_os = "macos")]
extern "C" fn receive(value: *const std::ffi::c_char) {
    if value.is_null() {
        return;
    }
    let bytes = unsafe { std::ffi::CStr::from_ptr(value) }.to_bytes();
    if let (Some(app), Ok(event)) = (
        APP.get(),
        serde_json::from_slice::<serde_json::Value>(bytes),
    ) {
        let _ = app.emit_to(tauri::EventTarget::webview("main"), "t2e:speech", event);
    }
}

fn validate(view: &tauri::Webview, id: &str) -> Result<(), String> {
    if view.label() != "main" || uuid::Uuid::parse_str(id).is_err() {
        return Err("음성 입력 요청을 확인할 수 없어요.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn speech_input_start(
    view: tauri::Webview,
    id: String,
    language: String,
) -> Result<(), String> {
    if crate::dev::isolated() {
        return Err("The microphone is disabled in isolated profiles.".into());
    }
    validate(&view, &id)?;
    #[cfg(target_os = "macos")]
    {
        APP.get_or_init(|| view.app_handle().clone());
        let id = std::ffi::CString::new(id).map_err(|_| "잘못된 음성 입력 요청이에요.")?;
        unsafe {
            let locale = match language.as_str() {
                "ko" => c"ko-KR",
                "en" => c"en-US",
                _ => return Err("Unsupported speech language.".into()),
            };
            t2e_speech_start(id.as_ptr(), locale.as_ptr(), receive);
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    Err("현재 음성 입력은 Mac 앱에서 지원해요.".into())
}

#[tauri::command]
pub fn speech_input_stop(view: tauri::Webview, id: String, cancel: bool) -> Result<(), String> {
    validate(&view, &id)?;
    #[cfg(target_os = "macos")]
    {
        let id = std::ffi::CString::new(id).map_err(|_| "잘못된 음성 입력 요청이에요.")?;
        unsafe {
            t2e_speech_stop(id.as_ptr(), cancel);
        }
    }
    Ok(())
}
