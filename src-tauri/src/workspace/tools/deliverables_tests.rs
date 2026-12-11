use super::*;
use crate::workspace::model::{self, database};
use rusqlite::Connection;
use std::{cell::RefCell, path::PathBuf};

struct Fixture {
    profile: tempfile::TempDir,
    project_dir: tempfile::TempDir,
    other_dir: tempfile::TempDir,
    db: Connection,
    thread: String,
    other_thread: String,
    today: String,
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn fixture() -> Fixture {
    let profile = tempfile::tempdir().unwrap();
    let project_dir = tempfile::tempdir().unwrap();
    let other_dir = tempfile::tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let p1 = act(
        &mut db,
        json!({"kind":"connectProject","path":project_dir.path(),"org":"personal"}),
    );
    let p2 = act(
        &mut db,
        json!({"kind":"connectProject","path":other_dir.path(),"org":"personal"}),
    );
    let thread = act(
        &mut db,
        json!({"kind":"newThread","space":p1["id"],"title":"Outputs"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let other_thread = act(
        &mut db,
        json!({"kind":"newThread","space":p2["id"],"title":"Other"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let today = act(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Today"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    Fixture {
        profile,
        project_dir,
        other_dir,
        db,
        thread,
        other_thread,
        today,
    }
}

fn run_policy(
    f: &Fixture,
    thread: &str,
    read_only: bool,
    isolated: bool,
    args: Value,
    trashed: &RefCell<Vec<PathBuf>>,
) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread,
        options: &options,
        notify: &|_| {},
        read_only,
    };
    let scope = super::super::scope(&f.db, thread)?;
    call_with_policy(&ctx, &scope, &args, isolated, &mut |path| {
        trashed.borrow_mut().push(path.to_path_buf());
        std::fs::remove_file(path).map_err(error)
    })
}

#[test]
fn requires_project_conversation_and_lists_and_reviews_in_read_only() {
    let f = fixture();
    let trashed = RefCell::new(vec![]);
    let non_project = run_policy(&f, &f.today, true, false, json!({}), &trashed);
    assert_eq!(
        non_project.unwrap_err(),
        "Project outputs belong to a project conversation."
    );

    let report = f.project_dir.path().join("report.md");
    std::fs::write(&report, "# Output\n").unwrap();
    std::fs::write(f.project_dir.path().join("notes.rs"), "fn main() {}").unwrap();
    std::fs::write(f.other_dir.path().join("elsewhere.md"), "other").unwrap();

    let listed = run_policy(&f, &f.thread, true, false, json!({}), &trashed).unwrap();
    let items = listed["outputs"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["name"], "report.md");
    assert_eq!(items[0]["kind"], "document");

    let reviewed = run_policy(
        &f,
        &f.thread,
        true,
        false,
        json!({"action":"review","output":items[0]}),
        &trashed,
    )
    .unwrap();
    assert_eq!(reviewed["output"]["name"], "report.md");
    assert_eq!(reviewed["trashable"], false);
    assert!(trashed.borrow().is_empty());
    assert!(report.exists());

    assert!(run_policy(
        &f,
        &f.thread,
        true,
        false,
        json!({"action":"review","name":"../escape.md"}),
        &trashed
    )
    .is_err());
    assert!(run_policy(
        &f,
        &f.other_thread,
        true,
        false,
        json!({"action":"review","output":items[0]}),
        &trashed
    )
    .is_err());
}

#[test]
fn trash_refuses_read_only_and_isolated_and_requires_matching_single_use_approval() {
    let f = fixture();
    let trashed = RefCell::new(vec![]);
    let report = f.project_dir.path().join("deck.pdf");
    std::fs::write(&report, "%PDF-1.4\n").unwrap();
    let item =
        run_policy(&f, &f.thread, true, false, json!({}), &trashed).unwrap()["outputs"][0].clone();

    assert!(run_policy(
        &f,
        &f.thread,
        true,
        false,
        json!({"action":"trash","output":item}),
        &trashed
    )
    .unwrap_err()
    .contains("read-only"));

    assert!(run_policy(
        &f,
        &f.thread,
        false,
        true,
        json!({"action":"trash","output":item}),
        &trashed
    )
    .unwrap_err()
    .contains("isolated"));

    let asked = run_policy(
        &f,
        &f.thread,
        false,
        false,
        json!({"action":"trash","output":item}),
        &trashed,
    )
    .unwrap();
    assert_eq!(asked["approvalRequired"]["operation"], "delete");
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(trashed.borrow().is_empty());
    assert!(report.exists());

    let other_file = f.project_dir.path().join("other.txt");
    std::fs::write(&other_file, "other").unwrap();
    assert!(run_policy(
        &f,
        &f.thread,
        false,
        false,
        json!({"action":"trash","name":"other.txt","confirmToken":token}),
        &trashed
    )
    .is_err());
    assert!(trashed.borrow().is_empty());

    let done = run_policy(
        &f,
        &f.thread,
        false,
        false,
        json!({"action":"trash","output":item,"confirmToken":token}),
        &trashed,
    )
    .unwrap();
    assert_eq!(done["trashed"]["name"], "deck.pdf");
    assert_eq!(trashed.borrow().len(), 1);
    assert!(!report.exists());

    assert!(run_policy(
        &f,
        &f.thread,
        false,
        false,
        json!({"action":"trash","output":item,"confirmToken":token}),
        &trashed
    )
    .is_err());
}

#[test]
fn trash_rejects_expired_token_and_changed_file() {
    let f = fixture();
    let trashed = RefCell::new(vec![]);
    let report = f.project_dir.path().join("notes.txt");
    std::fs::write(&report, "v1").unwrap();
    let item =
        run_policy(&f, &f.thread, true, false, json!({}), &trashed).unwrap()["outputs"][0].clone();
    let asked = run_policy(
        &f,
        &f.thread,
        false,
        false,
        json!({"action":"trash","output":item}),
        &trashed,
    )
    .unwrap();
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    f.db.execute(
        "UPDATE project_output_approvals SET expires=unixepoch()-1 WHERE token=?",
        [&token],
    )
    .unwrap();
    assert!(run_policy(
        &f,
        &f.thread,
        false,
        false,
        json!({"action":"trash","output":item,"confirmToken":token}),
        &trashed
    )
    .is_err());
    assert!(trashed.borrow().is_empty());

    let asked2 = run_policy(
        &f,
        &f.thread,
        false,
        false,
        json!({"action":"trash","output":item}),
        &trashed,
    )
    .unwrap();
    let token2 = asked2["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    std::fs::write(&report, "v2 modified").unwrap();
    assert!(run_policy(
        &f,
        &f.thread,
        false,
        false,
        json!({"action":"trash","output":item,"confirmToken":token2}),
        &trashed
    )
    .is_err());
    assert!(trashed.borrow().is_empty());
}
