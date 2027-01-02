use crate::language::Language;
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
};

type Flag = Arc<AtomicBool>;
type Running = HashMap<String, Vec<Flag>>;
fn running() -> &'static Mutex<Running> {
    static ACTIVE: OnceLock<Mutex<Running>> = OnceLock::new();
    ACTIVE.get_or_init(Default::default)
}
type Current = (Flag, Language);
thread_local! {
    static CURRENT: RefCell<Option<Current>> = const { RefCell::new(None) };
    static ENDED: Cell<Option<RunEnd>> = const { Cell::new(None) };
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunEnd {
    Stopped,
    Interrupted,
}
pub(crate) fn take_end() -> Option<RunEnd> {
    ENDED.take()
}
pub(crate) fn end(why: RunEnd) {
    ENDED.set(Some(why));
}
pub fn stopped(language: Language) -> String {
    end(RunEnd::Stopped);
    language
        .text("The user stopped the task.", "사용자가 작업을 중단했어요.")
        .into()
}
pub(crate) struct Run(String, Flag, Option<Current>);
impl Run {
    pub(crate) fn begin(id: &str, language: Language) -> Result<Self, String> {
        let flag = Flag::default();
        running()
            .lock()
            .map_err(|_| "Runner state unavailable")?
            .entry(id.into())
            .or_default()
            .push(flag.clone());
        let previous = CURRENT.replace(Some((flag.clone(), language)));
        ENDED.set(None);
        Ok(Self(id.into(), flag, previous))
    }
}
impl Drop for Run {
    fn drop(&mut self) {
        CURRENT.replace(self.2.take());
        if let Ok(mut map) = running().lock() {
            if let Some(flags) = map.get_mut(&self.0) {
                flags.retain(|f| !Arc::ptr_eq(f, &self.1));
                if flags.is_empty() {
                    map.remove(&self.0);
                }
            }
        }
    }
}
pub(crate) fn check() -> Result<(), String> {
    let stop = CURRENT.with_borrow(|current| {
        current
            .as_ref()
            .filter(|(flag, _)| flag.load(Ordering::Acquire))
            .map(|(_, language)| *language)
    });
    match stop {
        Some(language) => Err(stopped(language)),
        None => Ok(()),
    }
}
pub(crate) fn stop_in(root: &std::path::Path, session_id: String) -> Result<(), String> {
    let running = stop_work_in(session_id.clone(), crate::language::Language::read(root));
    let mut db = super::database(root)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let cancelled = crate::jobs::cancel_waits(&tx, &session_id)?;
    hold_queue(&tx, &session_id)?;
    tx.commit().map_err(|e| e.to_string())?;
    let closed = super::tools::login_code::close(&db, &session_id);
    if cancelled {
        crate::jobs::notify_wakes(root);
    }
    if cancelled || closed {
        Ok(())
    } else {
        running
    }
}

pub fn stop_work(session_id: String) -> Result<(), String> {
    stop_work_in(session_id, crate::language::Language::English)
}
fn stop_work_in(session_id: String, language: crate::language::Language) -> Result<(), String> {
    let map = running().lock().map_err(|_| "Runner state unavailable")?;
    let flags = map
        .get(&session_id)
        .ok_or_else(|| language.text("No task is running.", "실행 중인 작업이 없어요."))?;
    for flag in flags {
        flag.store(true, Ordering::Release);
    }
    crate::jobs::wake_waiting_runs();
    Ok(())
}
fn hold_queue(db: &rusqlite::Connection, thread: &str) -> Result<(), String> {
    db.execute(
        "UPDATE followups SET state='held' WHERE thread_id=? AND state='ready'
         AND NOT EXISTS(SELECT 1 FROM wait_resumes w WHERE w.followup_id=followups.id)
         AND NOT EXISTS(SELECT 1 FROM async_results a WHERE a.followup_id=followups.id)",
        [thread],
    )
    .map(drop)
    .map_err(|e| e.to_string())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_user_stop_holds_queued_messages_but_not_internal_results() {
        use crate::workspace::model::{database, followups};
        let root = tempfile::tempdir().unwrap();
        let db = database(root.path()).unwrap();
        db.execute_batch(
            "INSERT INTO threads(id,space_id,title) VALUES('held','today','A'),('other','today','B')",
        )
        .unwrap();
        let opts: crate::workspace::Options =
            serde_json::from_value(serde_json::json!({"runner":"codex","model":""})).unwrap();
        followups::add(&db, "held", "Mine", opts.clone()).unwrap();
        let result = followups::add(&db, "held", "Background result", opts.clone()).unwrap();
        followups::add(&db, "other", "Elsewhere", opts).unwrap();
        db.execute(
            "INSERT INTO async_results(thread_id,kind,target,followup_id) VALUES('held','job','x',?)",
            [result["id"].as_i64()],
        )
        .unwrap();
        let _ = stop_in(root.path(), "held".into());
        let state = |text: &str| -> String {
            db.query_row("SELECT state FROM followups WHERE text=?", [text], |r| {
                r.get(0)
            })
            .unwrap()
        };
        assert_eq!(state("Mine"), "held");
        assert_eq!(state("Background result"), "ready");
        assert_eq!(state("Elsewhere"), "ready");
    }
    #[test]
    fn stopping_when_nothing_runs_says_so_in_the_display_language() {
        let refusal = |language: &str| {
            let root = tempfile::tempdir().unwrap();
            crate::profile::ProfileRoot(root.path().to_owned())
                .write("onboarding", &serde_json::json!({ "language": language }))
                .unwrap();
            stop_in(root.path(), "idle-thread".into()).unwrap_err()
        };
        assert_eq!(refusal("en"), "No task is running.");
        assert_eq!(refusal("ko"), "실행 중인 작업이 없어요.");
    }
    #[test]
    fn a_stopped_run_says_so_in_its_language_and_marks_why_it_ended() {
        use crate::language::Language;
        for (language, said) in [
            (Language::English, "The user stopped the task."),
            (Language::Korean, "사용자가 작업을 중단했어요."),
        ] {
            let _run = Run::begin("cancel-language", language).unwrap();
            assert_eq!(take_end(), None);
            stop_work("cancel-language".into()).unwrap();
            assert_eq!(check().unwrap_err(), said);
            assert_eq!(take_end(), Some(RunEnd::Stopped));
            assert_eq!(take_end(), None);
        }
    }
    #[test]
    fn a_new_run_forgets_how_the_previous_one_ended() {
        let language = crate::language::Language::English;
        let _ = stopped(language);
        let _run = Run::begin("cancel-forget", language).unwrap();
        assert_eq!(take_end(), None);
    }
    #[test]
    fn stopping_a_thread_does_not_affect_the_next_run() {
        let run = Run::begin("cancel-test", crate::language::Language::English).unwrap();
        assert!(stop_work("unrelated".into()).is_err());
        assert!(check().is_ok());
        stop_work("cancel-test".into()).unwrap();
        assert!(check().is_err());
        drop(run);
        let _next = Run::begin("cancel-test", crate::language::Language::English).unwrap();
        assert!(check().is_ok());
    }
}
