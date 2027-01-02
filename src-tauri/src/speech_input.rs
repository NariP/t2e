use std::sync::{Mutex, OnceLock};
use tauri::{Emitter, Manager};
use uuid::Uuid;

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static ACTIVE_SESSION: Mutex<Recording> = Mutex::new(Recording(None));

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Session {
    id: Uuid,
    label: &'static str,
}

#[derive(Default)]
struct Recording(Option<Session>);

impl Recording {
    fn start(&mut self, session: Session) -> Result<Option<Session>, String> {
        if self.0.is_some_and(|old| old.id == session.id) {
            return Err("This speech input request is already in use.".into());
        }
        Ok(self.0.replace(session))
    }

    fn release(&mut self, label: &str) -> Option<Session> {
        self.0.take_if(|session| session.label == label)
    }

    fn route(&mut self, id: Uuid, terminal: bool) -> Option<&'static str> {
        let session = self.0.filter(|session| session.id == id)?;
        if terminal {
            self.0 = None;
        }
        Some(session.label)
    }
}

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
    let Ok(event) = serde_json::from_slice::<serde_json::Value>(bytes) else {
        return;
    };
    let Some(id) = event["id"].as_str().and_then(|id| Uuid::parse_str(id).ok()) else {
        return;
    };
    let terminal = matches!(
        event["state"].as_str(),
        Some("done" | "error" | "cancelled")
    );
    let label = ACTIVE_SESSION
        .lock()
        .ok()
        .and_then(|mut state| state.route(id, terminal));
    if let (Some(app), Some(label)) = (APP.get(), label) {
        let _ = app.emit_to(tauri::EventTarget::webview(label), "t2e:speech", event);
    }
}

fn validate(label: &str, id: &str) -> Result<Session, String> {
    let label = match label {
        "main" => "main",
        "command-bar" => "command-bar",
        _ => return Err("This speech input request comes from an unknown window.".into()),
    };
    let id = Uuid::parse_str(id).map_err(|_| "The speech input request ID is not valid.")?;
    Ok(Session { id, label })
}

#[cfg(target_os = "macos")]
fn native_stop(session: Session, cancel: bool) {
    if let Ok(id) = std::ffi::CString::new(session.id.to_string()) {
        unsafe { t2e_speech_stop(id.as_ptr(), cancel) };
    }
}

fn cancelled(session: Session) -> serde_json::Value {
    serde_json::json!({"id":session.id.to_string(),"state":"cancelled","text":"","message":""})
}

#[cfg(target_os = "macos")]
fn cancel(session: Session) {
    native_stop(session, true);
    if let Some(app) = APP.get() {
        let _ = app.emit_to(
            tauri::EventTarget::webview(session.label),
            "t2e:speech",
            cancelled(session),
        );
    }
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
    let session = validate(view.label(), &id)?;
    #[cfg(target_os = "macos")]
    {
        let locale = match language.as_str() {
            "ko" => c"ko-KR",
            "en" => c"en-US",
            _ => return Err("Unsupported speech language.".into()),
        };
        APP.get_or_init(|| view.app_handle().clone());
        let id = std::ffi::CString::new(session.id.to_string()).map_err(crate::err)?;
        let mut active = ACTIVE_SESSION.lock().map_err(crate::err)?;
        if let Some(old) = active.start(session)? {
            cancel(old);
        }
        unsafe { t2e_speech_start(id.as_ptr(), locale.as_ptr(), receive) };
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    Err("Speech input works only in the Mac app.".into())
}

#[tauri::command]
pub fn speech_input_stop(view: tauri::Webview, id: String, cancel: bool) -> Result<(), String> {
    let session = validate(view.label(), &id)?;
    #[cfg(target_os = "macos")]
    {
        let active = ACTIVE_SESSION.lock().map_err(crate::err)?;
        if active.0 == Some(session) {
            native_stop(session, cancel);
        }
    }
    Ok(())
}

pub fn cancel_window(label: &str) {
    #[cfg(target_os = "macos")]
    if let Some(session) = ACTIVE_SESSION
        .lock()
        .ok()
        .and_then(|mut active| active.release(label))
    {
        cancel(session);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_composers_can_start_speech_and_late_events_cannot_reach_a_new_owner() {
        let main = validate("main", &Uuid::new_v4().to_string()).unwrap();
        let bar = validate("command-bar", &Uuid::new_v4().to_string()).unwrap();
        assert_eq!(
            validate("desktop-pet", &main.id.to_string()).unwrap_err(),
            "This speech input request comes from an unknown window."
        );
        assert_eq!(
            validate("command-bar", "invalid").unwrap_err(),
            "The speech input request ID is not valid."
        );
        let mut active = Recording::default();
        assert_eq!(active.start(main).unwrap(), None);
        assert!(active
            .start(Session {
                id: main.id,
                label: bar.label
            })
            .is_err());
        assert_eq!(active.start(bar).unwrap(), Some(main));
        assert_eq!(active.route(main.id, true), None);
        assert_eq!(active.route(bar.id, false), Some(bar.label));
        assert_eq!(active.route(bar.id, true), Some(bar.label));
        assert_eq!(active.route(bar.id, false), None);
    }

    #[test]
    fn closing_a_window_ends_only_its_own_recording_and_tells_that_window() {
        let main = validate("main", &Uuid::new_v4().to_string()).unwrap();
        let mut active = Recording::default();
        active.start(main).unwrap();
        assert_eq!(active.release("command-bar"), None);
        assert_eq!(active.release("main"), Some(main));
        assert_eq!(active.release("main"), None);
        let notice = cancelled(main);
        assert_eq!(notice["id"], main.id.to_string());
        assert_eq!(notice["state"], "cancelled");
    }
}
