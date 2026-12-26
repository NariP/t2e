use std::{
    cell::RefCell,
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
thread_local! { static CURRENT: RefCell<Option<Flag>> = const { RefCell::new(None) }; }
pub(crate) struct Run(String, Flag, Option<Flag>);
impl Run {
    pub(crate) fn begin(id: &str) -> Result<Self, String> {
        let flag = Flag::default();
        running()
            .lock()
            .map_err(|_| "Runner state unavailable")?
            .entry(id.into())
            .or_default()
            .push(flag.clone());
        let previous = CURRENT.replace(Some(flag.clone()));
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
    if CURRENT.with_borrow(|f| f.as_ref().is_some_and(|f| f.load(Ordering::Acquire))) {
        return Err("사용자가 작업을 중단했어요.".into());
    }
    Ok(())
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
    fn stopping_a_thread_does_not_affect_the_next_run() {
        let run = Run::begin("cancel-test").unwrap();
        assert!(stop_work("unrelated".into()).is_err());
        assert!(check().is_ok());
        stop_work("cancel-test".into()).unwrap();
        assert!(check().is_err());
        drop(run);
        let _next = Run::begin("cancel-test").unwrap();
        assert!(check().is_ok());
    }
}
