use crate::workspace::model::database;
use rusqlite::Connection;
use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

pub const WORKSPACE: &str = "t2e:workspace-changed";
pub const READY: &str = "t2e:changes-ready";
const EVERY: Duration = Duration::from_millis(250);
const RETRY: Duration = Duration::from_secs(5);
static ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn is_active() -> bool {
    ACTIVE.load(Ordering::Relaxed)
}

#[tauri::command(async)]
pub fn change_events_active() -> bool {
    is_active()
}

pub trait Publish {
    fn publish(&self, event: &str);
}

impl<R: tauri::Runtime> Publish for tauri::AppHandle<R> {
    fn publish(&self, event: &str) {
        use tauri::Emitter;
        let _ = self.emit(event, ());
    }
}

pub struct Watch {
    db: Connection,
    version: i64,
}

fn version(db: &Connection) -> Result<i64, String> {
    db.query_row("PRAGMA data_version", [], |r| r.get(0))
        .map_err(|e| e.to_string())
}

impl Watch {
    pub fn open(root: &Path) -> Result<Self, String> {
        let db = database(root)?;
        let version = version(&db)?;
        Ok(Self { db, version })
    }
    pub fn check(&mut self, out: &impl Publish) -> Result<bool, String> {
        let now = version(&self.db)?;
        if now == self.version {
            return Ok(false);
        }
        self.version = now;
        out.publish(WORKSPACE);
        Ok(true)
    }
}

pub fn start<R: tauri::Runtime>(app: &tauri::AppHandle<R>, root: &Path) {
    let app = app.clone();
    let root = root.to_owned();
    std::thread::spawn(move || loop {
        let Ok(mut watch) = Watch::open(&root) else {
            std::thread::sleep(RETRY);
            continue;
        };
        ACTIVE.store(true, Ordering::Relaxed);
        app.publish(READY);
        while watch.check(&app).is_ok() {
            std::thread::sleep(EVERY);
        }
        ACTIVE.store(false, Ordering::Relaxed);
        std::thread::sleep(RETRY);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Recorder(RefCell<Vec<String>>);
    impl Publish for Recorder {
        fn publish(&self, event: &str) {
            self.0.borrow_mut().push(event.to_owned());
        }
    }
    impl Recorder {
        fn take(&self) -> Vec<String> {
            std::mem::take(&mut *self.0.borrow_mut())
        }
    }

    fn rename(db: &mut Connection, title: &str) {
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        tx.execute("UPDATE spaces SET name=? WHERE id='today'", [title])
            .unwrap();
        tx.execute("UPDATE spaces SET memory=? WHERE id='today'", [title])
            .unwrap();
        tx.commit().unwrap();
    }

    #[test]
    fn performance_contract_one_change_event_per_committed_transaction_and_none_while_idle() {
        let dir = tempfile::tempdir().unwrap();
        let mut watch = Watch::open(dir.path()).unwrap();
        let mut writer = database(dir.path()).unwrap();
        let out = Recorder::default();
        for _ in 0..20 {
            watch.check(&out).unwrap();
        }
        assert_eq!(out.take(), Vec::<String>::new());
        rename(&mut writer, "first");
        watch.check(&out).unwrap();
        watch.check(&out).unwrap();
        assert_eq!(out.take(), vec![WORKSPACE.to_owned()]);
        rename(&mut writer, "second");
        rename(&mut writer, "third");
        watch.check(&out).unwrap();
        assert_eq!(out.take(), vec![WORKSPACE.to_owned()]);
        let tx = writer
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        tx.execute("UPDATE spaces SET name='never' WHERE id='today'", [])
            .unwrap();
        tx.rollback().unwrap();
        watch.check(&out).unwrap();
        assert_eq!(out.take(), Vec::<String>::new());
    }

    #[test]
    fn performance_contract_writes_from_another_process_connection_are_seen() {
        let dir = tempfile::tempdir().unwrap();
        let mut watch = Watch::open(dir.path()).unwrap();
        let out = Recorder::default();
        let other = crate::sqlite::open(dir.path().join("workspace.sqlite3")).unwrap();
        other
            .execute("UPDATE spaces SET name='outside' WHERE id='today'", [])
            .unwrap();
        assert!(watch.check(&out).unwrap());
        assert!(!watch.check(&out).unwrap());
        assert_eq!(out.take(), vec![WORKSPACE.to_owned()]);
    }

    #[test]
    fn ready_constant_and_active_flag_default_false_in_isolated_tests() {
        assert_eq!(READY, "t2e:changes-ready");
        assert!(!change_events_active());
    }
}
