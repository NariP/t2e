use crate::workspace::model;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::path::Path;
use tempfile::{tempdir, TempDir};

pub(crate) fn database_at(path: &Path) -> Connection {
    model::database(path).unwrap()
}

pub(crate) fn profile_database() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let db = database_at(dir.path());
    (dir, db)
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
            "SELECT space FROM threads WHERE id=?1",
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
