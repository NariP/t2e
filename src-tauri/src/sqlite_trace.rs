use rusqlite::{
    trace::{TraceEvent, TraceEventCodes},
    Connection,
};
use std::{
    cell::RefCell,
    collections::HashSet,
    fs::{File, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::{Mutex, OnceLock},
};

thread_local! {
    static CAPTURE: RefCell<Option<Vec<String>>> = const { RefCell::new(None) };
}

pub(crate) fn capture(action: impl FnOnce()) -> Vec<String> {
    CAPTURE.with_borrow_mut(|capture| *capture = Some(Vec::new()));
    action();
    CAPTURE.with_borrow_mut(|capture| capture.take().unwrap())
}

pub(crate) fn attach(db: &Connection) {
    db.trace_v2(
        TraceEventCodes::SQLITE_TRACE_STMT,
        Some(|event| record(&event)),
    );
}

pub(crate) fn record(event: &TraceEvent<'_>) {
    let TraceEvent::Stmt(stmt, text) = event else {
        return;
    };
    if text.starts_with("--") {
        return;
    }
    let sql = stmt.sql();
    CAPTURE.with_borrow_mut(|capture| {
        if let Some(rows) = capture {
            rows.push(sql.to_string());
        }
    });
    static TRACE: OnceLock<Option<Mutex<TraceFile>>> = OnceLock::new();
    if let Some(trace) = TRACE.get_or_init(|| {
        std::env::var_os("T2E_SQL_TRACE_DIR").map(|directory| {
            let path = PathBuf::from(directory).join(format!("{}.jsonl", std::process::id()));
            let file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .unwrap();
            Mutex::new(TraceFile {
                file,
                seen: HashSet::new(),
            })
        })
    }) {
        let mut trace = trace.lock().unwrap();
        if trace.seen.insert(sql.to_string()) {
            writeln!(trace.file, "{}", serde_json::to_string(&sql).unwrap()).unwrap();
        }
    }
}

struct TraceFile {
    file: File,
    seen: HashSet<String>,
}
