use super::*;
use crate::profile::ProfileRoot;
use crate::workspace::model::{self, database};
use rusqlite::{params, Connection};
use std::sync::Mutex;

static SELECTION_LOCK: Mutex<()> = Mutex::new(());

fn setup() -> (tempfile::TempDir, Connection, String) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let thread = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Migration"}))
            .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    (dir, db, thread)
}

fn seed_backup(dir: &Path) {
    let db = Connection::open(dir.join("workspace.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE workspace_entities(kind TEXT,id TEXT,body TEXT,PRIMARY KEY(kind,id));",
    )
    .unwrap();
    for (kind, id, body) in [
        (
            "project",
            "p1",
            json!({"id":"p1","org":"acme","name":"Sample","path":"/synthetic/work"}),
        ),
        (
            "session",
            "s1",
            json!({"id":"s1","projectId":"p1","title":"Draft","archived":false}),
        ),
        (
            "message",
            "s1/0000000000",
            json!({"id":"m1","role":"user","text":"Local note"}),
        ),
        (
            "message",
            "s1/0000000001",
            json!({"id":"m2","role":"assistant","text":"Fixture answer"}),
        ),
    ] {
        db.execute(
            "INSERT INTO workspace_entities VALUES(?,?,?)",
            params![kind, id, body.to_string()],
        )
        .unwrap();
    }
}

fn run(db: &Connection, root: &Path, thread: &str, read_only: bool, args: Value) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    call(
        &Context {
            db,
            root,
            thread,
            options: &options,
            notify: &|_| {},
            read_only,
        },
        &args,
    )
}

#[test]
fn status_and_id_page_work_in_read_only_and_preview_apply_require_approval() {
    let _guard = SELECTION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (dir, db, thread) = setup();
    ProfileRoot(dir.path().to_path_buf())
        .write(
            "organizations",
            &json!({"organizations":[{"id":"personal","name":"Personal"},{"id":"work","name":"Work"}]}),
        )
        .unwrap();
    let backup = tempfile::tempdir().unwrap();
    seed_backup(backup.path());

    let initial = run(&db, dir.path(), &thread, true, json!({})).unwrap();
    assert_eq!(initial, json!({"report": null}));
    let initial_page = run(
        &db,
        dir.path(),
        &thread,
        true,
        json!({"action": "id_page", "kind": "message"}),
    )
    .unwrap();
    assert_eq!(initial_page, json!({"rows": [], "next": null}));
    let uninit = tempfile::tempdir().unwrap();
    assert!(run(
        &db,
        uninit.path(),
        &thread,
        true,
        json!({"action": "id_page", "kind": "message"})
    )
    .is_err());

    assert!(run(
        &db,
        dir.path(),
        &thread,
        true,
        json!({"action": "preview", "path": backup.path()})
    )
    .is_err());

    let previewed = run(
        &db,
        dir.path(),
        &thread,
        false,
        json!({"action": "preview", "path": backup.path()}),
    )
    .unwrap();
    let ticket = previewed["ticket"].as_str().unwrap().to_owned();
    assert_eq!(previewed["counts"]["message"], 2);
    assert_eq!(previewed["organizations"], json!(["acme"]));

    let apply_args = json!({
        "action": "apply",
        "ticket": ticket,
        "organizations": {"acme": "work"}
    });
    assert!(run(&db, dir.path(), &thread, true, apply_args.clone()).is_err());

    let asked = run(&db, dir.path(), &thread, false, apply_args.clone()).unwrap();
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(asked["approvalRequired"]["operation"], "create");

    let mismatched = run(
        &db,
        dir.path(),
        &thread,
        false,
        json!({
            "action": "apply",
            "ticket": ticket,
            "organizations": {"acme": "personal"},
            "confirmToken": token
        }),
    );
    assert!(mismatched.is_err());

    let mut approved = apply_args;
    approved["confirmToken"] = json!(token);
    let turn = model::Turn {
        id: thread.clone(),
        request: "approved-migration".into(),
        text: "import".into(),
    };
    let mut applied = Value::Null;
    crate::jobs::with_slot(
        dir.path(),
        &turn,
        crate::onboarding::RunnerId::Codex,
        false,
        || {
            let other = crate::storage::maintenance::execution(dir.path(), "other")?;
            assert!(run(&db, dir.path(), &thread, false, approved.clone()).is_err());
            drop(other);
            applied = run(&db, dir.path(), &thread, false, approved.clone())?;
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(applied["applied"], true);
    assert_eq!(applied["added"]["project"], 1);
    assert_eq!(applied["added"]["session"], 1);
    assert_eq!(applied["added"]["message"], 2);

    assert!(run(&db, dir.path(), &thread, false, approved).is_err());

    let status_after = run(&db, dir.path(), &thread, true, json!({"action": "status"})).unwrap();
    assert_eq!(status_after["report"]["added"]["message"], 2);

    let page = run(
        &db,
        dir.path(),
        &thread,
        true,
        json!({"action": "id_page", "kind": "message"}),
    )
    .unwrap();
    assert_eq!(page["rows"].as_array().unwrap().len(), 2);
    assert_eq!(page["rows"][0][0], "s1/0000000000");
    assert_eq!(page["rows"][1][0], "s1/0000000001");
    assert!(page["next"].is_null());

    let page2 = run(
        &db,
        dir.path(),
        &thread,
        true,
        json!({"action": "id_page", "kind": "message", "after": "s1/0000000000"}),
    )
    .unwrap();
    assert_eq!(page2["rows"].as_array().unwrap().len(), 1);
    assert_eq!(page2["rows"][0][0], "s1/0000000001");
}

#[test]
fn cancel_clears_staged_preview_and_refuses_read_only() {
    let _guard = SELECTION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (dir, db, thread) = setup();
    let backup = tempfile::tempdir().unwrap();
    seed_backup(backup.path());

    let previewed = run(
        &db,
        dir.path(),
        &thread,
        false,
        json!({"action": "preview", "path": backup.path()}),
    )
    .unwrap();
    let ticket = previewed["ticket"].as_str().unwrap().to_owned();

    assert!(run(
        &db,
        dir.path(),
        &thread,
        true,
        json!({"action": "cancel", "ticket": ticket})
    )
    .is_err());

    let cancelled = run(
        &db,
        dir.path(),
        &thread,
        false,
        json!({"action": "cancel", "ticket": ticket}),
    )
    .unwrap();
    assert_eq!(cancelled, json!({"ticket": ticket, "cancelled": true}));

    let ask_after_cancel = run(
        &db,
        dir.path(),
        &thread,
        false,
        json!({"action": "apply", "ticket": ticket, "organizations": {"acme": "personal"}}),
    )
    .unwrap();
    let token = ask_after_cancel["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let apply_after_cancel = run(
        &db,
        dir.path(),
        &thread,
        false,
        json!({
            "action": "apply",
            "ticket": ticket,
            "organizations": {"acme": "personal"},
            "confirmToken": token
        }),
    );
    assert!(apply_after_cancel.is_err());
}
