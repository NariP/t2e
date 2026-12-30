use crate::agent_desktop::{NotRun, Snag};
use serde_json::Value;
use std::sync::Mutex;

#[derive(Default)]
struct Needed(Option<String>);

impl Needed {
    fn observe(&mut self, session: &str, result: &Result<Value, String>) {
        let is_denied = result
            .as_ref()
            .is_ok_and(crate::agent_desktop::permission_denied);
        if is_denied {
            self.0 = Some(session.into());
        }
    }

    fn observe_pressed(&mut self, session: &str, done: &Result<(), NotRun>) {
        if matches!(done, Err(NotRun::Failed(Snag::AccessibilityDenied))) {
            self.0 = Some(session.into());
        }
    }

    fn shown(&self, session: Option<&str>) -> bool {
        self.0.is_some() && self.0.as_deref() == session
    }
}

static NEEDED: Mutex<Needed> = Mutex::new(Needed(None));

pub(crate) fn observe(session: &str, result: &Result<Value, String>) {
    if let Ok(mut needed) = NEEDED.lock() {
        needed.observe(session, result);
    }
}

pub(super) fn observe_pressed(session: &str, done: &Result<(), NotRun>) {
    if let Ok(mut needed) = NEEDED.lock() {
        needed.observe_pressed(session, done);
    }
}

pub(crate) fn shown(session: Option<&str>) -> bool {
    NEEDED.lock().is_ok_and(|needed| needed.shown(session))
}

pub(crate) fn clear() {
    if let Ok(mut needed) = NEEDED.lock() {
        needed.0 = None;
    }
}

#[cfg(test)]
pub(crate) fn alone() -> std::sync::MutexGuard<'static, ()> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    ONE_AT_A_TIME
        .lock()
        .unwrap_or_else(|held| held.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_refused_permission_shows_only_in_its_own_conversation_and_stays_until_cleared() {
        let denied = Ok(json!({"ok":false,"error":{"code":"PERM_DENIED"}}));
        let mut needed = Needed::default();
        needed.observe("one", &Ok(json!({"ok":true})));
        needed.observe("one", &Err("The app control result is unknown.".into()));
        assert!(!needed.shown(Some("one")));
        needed.observe("one", &denied);
        assert!(needed.shown(Some("one")));
        assert!(!needed.shown(Some("two")) && !needed.shown(None));
        needed.observe(
            "one",
            &Ok(json!({"ok":true,"opened":"/home/fixture/notes.txt"})),
        );
        assert!(needed.shown(Some("one")));
        needed.observe("two", &denied);
        assert!(needed.shown(Some("two")) && !needed.shown(Some("one")));
        needed.0 = None;
        assert!(!needed.shown(Some("two")) && !needed.shown(None));
    }
}
