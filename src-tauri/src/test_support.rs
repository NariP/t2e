use crate::workspace::model;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::path::Path;
use tempfile::{tempdir, TempDir};

pub(crate) const NOW: i64 = 1_781_492_400;
pub(crate) const FAR: i64 = 4_102_444_800;

pub(crate) fn moment() -> chrono::DateTime<chrono::Utc> {
    chrono::DateTime::from_timestamp(NOW, 0).unwrap()
}

pub(crate) fn day() -> chrono::NaiveDate {
    moment().date_naive()
}

pub(crate) const PATIENCE: std::time::Duration = std::time::Duration::from_secs(30);
const GLANCE: std::time::Duration = std::time::Duration::from_millis(5);

pub(crate) fn until<T>(what: &str, mut read: impl FnMut() -> Option<T>) -> T {
    let limit = std::time::Instant::now() + PATIENCE;
    loop {
        if let Some(found) = read() {
            return found;
        }
        assert!(
            std::time::Instant::now() < limit,
            "still waiting for {what}"
        );
        std::thread::sleep(GLANCE);
    }
}

pub(crate) fn until_true(what: &str, mut ready: impl FnMut() -> bool) {
    until(what, || ready().then_some(()))
}

pub(crate) async fn until_async<T>(what: &str, mut read: impl FnMut() -> Option<T>) -> T {
    let limit = std::time::Instant::now() + PATIENCE;
    loop {
        if let Some(found) = read() {
            return found;
        }
        assert!(
            std::time::Instant::now() < limit,
            "still waiting for {what}"
        );
        tokio::time::sleep(GLANCE).await;
    }
}

struct LetGo(std::io::PipeWriter);
impl Drop for LetGo {
    fn drop(&mut self) {
        use std::io::Write;
        let _ = self.0.write_all(b"g");
    }
}

pub(crate) fn while_a_forked_child_has_not_started_its_program<T>(check: impl FnOnce() -> T) -> T {
    use std::{
        io::{Read, Write},
        os::unix::process::CommandExt,
    };
    let (mut forked, tell) = std::io::pipe().unwrap();
    let (wait, go) = std::io::pipe().unwrap();
    std::thread::scope(|scope| {
        let go = LetGo(go);
        scope.spawn(move || {
            let mut command = std::process::Command::new("/usr/bin/true");
            unsafe {
                command.pre_exec(move || {
                    (&tell).write_all(b"f")?;
                    (&wait).read_exact(&mut [0])
                });
            }
            assert!(command.status().unwrap().success());
        });
        forked.read_exact(&mut [0]).unwrap();
        let checked = check();
        drop(go);
        checked
    })
}

pub(crate) fn database_at(path: &Path) -> Connection {
    model::database(path).unwrap()
}

pub(crate) fn profile_database() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let db = database_at(dir.path());
    (dir, db)
}

pub(crate) fn legacy_database(path: &Path) -> Connection {
    let db = Connection::open(path.join("workspace.sqlite3")).unwrap();
    db.execute_batch(include_str!("../tests/fixtures/schema-v1.sql"))
        .unwrap();
    db
}

pub(crate) fn legacy_copy(path: &Path, source: &Connection, tables: &[&str]) -> Connection {
    let db = legacy_database(path);
    db.execute("ATTACH DATABASE ? AS source", [source.path().unwrap()])
        .unwrap();
    for table in tables {
        let mut query = db
            .prepare("SELECT name FROM pragma_table_info(?,'main')")
            .unwrap();
        let columns = query
            .query_map([table], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        let current_columns = columns
            .iter()
            .map(|column| match (*table, column.as_str()) {
                ("threads", "space") => "space_id",
                (
                    "messages"
                    | "deliveries"
                    | "thread_run_settings"
                    | "permissions"
                    | "background_commands"
                    | "run_jobs",
                    "thread",
                ) => "thread_id",
                ("tasks", "parent") => "parent_thread_id",
                ("tasks", "child") => "child_thread_id",
                ("bot_config" | "bot_renderer_settings", "bot") => "bot_id",
                ("journal", "project") => "project_id",
                ("journal", "source") => "source_message_id",
                ("wait_resumes", "followup") => "followup_id",
                ("run_origins" | "wait_group_items" | "wait_resumes" | "wait_roots", "job") => {
                    "job_id"
                }
                _ => column,
            })
            .collect::<Vec<_>>()
            .join(",");
        let legacy_columns = columns.join(",");
        db.execute(
            &format!("INSERT OR REPLACE INTO main.{table}({legacy_columns}) SELECT {current_columns} FROM source.{table}"),
            [],
        ).unwrap();
    }
    db.execute("DETACH DATABASE source", []).unwrap();
    db
}

pub(crate) fn folders(count: usize) -> Vec<TempDir> {
    (0..count).map(|_| tempdir().unwrap()).collect()
}

fn record(db: &mut Connection, action: Value) -> String {
    model::mutate(db, serde_json::from_value(action).unwrap()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

pub(crate) fn project(db: &mut Connection, path: &Path, org: &str) -> String {
    record(db, json!({"kind":"connectProject","path":path,"org":org}))
}

pub(crate) fn conversation(db: &mut Connection, space: &str, title: &str) -> String {
    record(db, json!({"kind":"newThread","space":space,"title":title}))
}

pub(crate) fn bot(db: &mut Connection, org: &str, name: &str) -> String {
    record(db, json!({"kind":"newBot","name":name,"org":org}))
}

#[test]
fn workspace_fixture_keeps_seeded_records_in_its_own_profile() {
    let (profile, mut db) = profile_database();
    let folder = tempfile::tempdir().unwrap();
    let project_id = project(&mut db, folder.path(), "fixture");
    let thread_id = conversation(&mut db, &project_id, "Draft");
    let bot_id = bot(&mut db, "fixture", "Reviewer");
    let reopened = crate::workspace::model::database(profile.path()).unwrap();
    let space: String = reopened
        .query_row(
            "SELECT space_id AS space FROM threads WHERE id=?1",
            [&thread_id],
            |row| row.get(0),
        )
        .unwrap();
    let org: String = reopened
        .query_row("SELECT org FROM spaces WHERE id=?1", [&bot_id], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(space, project_id);
    assert_eq!(org, "fixture");
    let (_other_profile, other) = profile_database();
    let count: u32 = other
        .query_row(
            "SELECT count(*) FROM threads WHERE id=?1",
            [&thread_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}
