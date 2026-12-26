use crate::profile::ProfileRoot;
use crate::workspace::model::{self, database};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

fn call_tool(
    db: &Connection,
    root: &std::path::Path,
    thread: &str,
    read_only: bool,
    args: Value,
) -> Value {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    crate::workspace::tools::call(
        &crate::workspace::tools::Context {
            db,
            root,
            thread,
            options: &options,
            notify: &|_| {},
            read_only,
        },
        "project_reconnect",
        &args,
    )
}

#[test]
fn lists_pending_imported_projects_without_touching_saved_path_and_hides_private_orgs() {
    let dir = tempfile::tempdir().unwrap();
    let profile = ProfileRoot(dir.path().to_path_buf());
    profile
        .write(
            "preferences",
            &json!({"privacy": {"enabled": true, "organizations": ["secret"]}}),
        )
        .unwrap();
    let mut db = database(dir.path()).unwrap();
    let today_thread = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Today"}))
            .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let visible_id = "migrated-proj-visible";
    let hidden_id = "migrated-proj-secret";
    let approved_id = "migrated-proj-done";
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path,connected) VALUES(?1,'project','Old App','work','/nonexistent/old/path',0)",
        [visible_id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO imported_project_folders(project_id,approved) VALUES(?1,0)",
        [visible_id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path,connected) VALUES(?1,'project','Hidden App','secret','/nonexistent/secret/path',0)",
        [hidden_id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO imported_project_folders(project_id,approved) VALUES(?1,0)",
        [hidden_id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path,connected) VALUES(?1,'project','Done App','work','/nonexistent/done/path',1)",
        [approved_id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO imported_project_folders(project_id,approved) VALUES(?1,1)",
        [approved_id],
    )
    .unwrap();

    let listed = call_tool(&db, dir.path(), &today_thread, false, json!({}));
    assert_eq!(
        listed["projects"],
        json!([{
            "id": visible_id,
            "name": "Old App",
            "org": "work",
            "savedPath": "/nonexistent/old/path"
        }])
    );
    let hidden_err = call_tool(
        &db,
        dir.path(),
        &today_thread,
        false,
        json!({"org":"secret"}),
    );
    assert!(hidden_err.get("error").is_some());
}

#[test]
fn reconnecting_imported_project_requires_approval_and_preserves_project_and_threads() {
    let dir = tempfile::tempdir().unwrap();
    let new_dir = tempfile::tempdir().unwrap();
    let canonical = new_dir.path().canonicalize().unwrap();
    let mut db = database(dir.path()).unwrap();
    let today_thread = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Today"}))
            .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_id = "migrated-proj-1";
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path,connected) VALUES(?1,'project','Moved App','personal','/nonexistent/moved/app',0)",
        [proj_id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO imported_project_folders(project_id,approved) VALUES(?1,0)",
        [proj_id],
    )
    .unwrap();
    let old_thread = "thread-inside-migrated";
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES(?1,?2,'History')",
        params![old_thread, proj_id],
    )
    .unwrap();

    let readonly = call_tool(
        &db,
        dir.path(),
        &today_thread,
        true,
        json!({"id": proj_id, "path": canonical}),
    );
    assert!(readonly.get("error").is_some());

    let missing_dir = call_tool(
        &db,
        dir.path(),
        &today_thread,
        false,
        json!({"id": proj_id, "path": "/nonexistent/target/folder"}),
    );
    assert!(missing_dir.get("error").is_some());

    let args = json!({"id": proj_id, "path": canonical});
    let asked = call_tool(&db, dir.path(), &today_thread, false, args.clone());
    let title = asked["approvalRequired"]["title"].as_str().unwrap();
    assert!(
        title.starts_with("Reconnect imported project · "),
        "{title}"
    );
    let details = asked["approvalRequired"]["details"].as_str().unwrap();
    assert!(
        details.starts_with("Organization: ")
            && details.contains("\nPrevious path: ")
            && details.contains("\nNew folder: "),
        "{details}"
    );
    crate::language::pretend_system_language(crate::language::Language::Korean);
    let korean = call_tool(&db, dir.path(), &today_thread, false, args.clone());
    let title = korean["approvalRequired"]["title"].as_str().unwrap();
    assert!(title.starts_with("이관 프로젝트 다시 연결 · "), "{title}");
    let details = korean["approvalRequired"]["details"].as_str().unwrap();
    assert!(
        details.starts_with("조직: ")
            && details.contains("\n이전 경로: ")
            && details.contains("\n새 폴더: "),
        "{details}"
    );
    crate::language::pretend_system_language(crate::language::Language::English);
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(asked["approvalRequired"]["operation"], "update");
    let state_before: (i64, i64) = db
        .query_row(
            "SELECT s.connected, f.approved FROM spaces s JOIN imported_project_folders f ON f.project_id=s.id WHERE s.id=?",
            [proj_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(state_before, (0, 0));

    let other_dir = tempfile::tempdir().unwrap();
    let mismatched = call_tool(
        &db,
        dir.path(),
        &today_thread,
        false,
        json!({"id": proj_id, "path": other_dir.path().canonicalize().unwrap(), "confirmToken": token}),
    );
    assert!(mismatched.get("error").is_some());

    let mut approved = args.clone();
    approved["confirmToken"] = json!(token);
    let done = call_tool(&db, dir.path(), &today_thread, false, approved.clone());
    assert_eq!(
        done["reconnected"],
        json!({
            "id": proj_id,
            "name": "Moved App",
            "org": "personal",
            "path": canonical.to_str().unwrap()
        })
    );
    let state_after: (String, i64, i64) = db
        .query_row(
            "SELECT s.path, s.connected, f.approved FROM spaces s JOIN imported_project_folders f ON f.project_id=s.id WHERE s.id=?",
            [proj_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(state_after, (canonical.to_str().unwrap().to_owned(), 1, 1));
    let kept_space: String = db
        .query_row(
            "SELECT space_id AS space FROM threads WHERE id=?",
            [old_thread],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(kept_space, proj_id);

    let reused = call_tool(&db, dir.path(), &today_thread, false, approved);
    assert!(reused.get("error").is_some());
}
