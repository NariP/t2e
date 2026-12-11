use super::*;
use crate::workspace::model::{self, database};
use crate::workspace::tools::Effect;
use rusqlite::Connection;
use serde_json::json;
use std::cell::RefCell;
use tempfile::tempdir;

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    source: String,
    target: String,
    foreign: String,
    user_message: i64,
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn fixture() -> Fixture {
    let profile = tempdir().unwrap();
    let folders = vec![tempdir().unwrap(), tempdir().unwrap()];
    let mut db = database(profile.path()).unwrap();
    let work = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[0].path(),"org":"work"}),
    );
    let personal = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[1].path(),"org":"personal"}),
    );
    let new = |db: &mut Connection, space: &Value, title: &str| {
        act(
            db,
            json!({"kind":"newThread","space":space["id"],"title":title}),
        )["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let source = new(&mut db, &work, "Release plan");
    let target = new(&mut db, &work, "Contract review");
    let foreign = new(&mut db, &personal, "Personal notes");
    db.execute(
        "INSERT INTO messages(thread,role,body) VALUES(?,'user','Ask Contract review when we ship')",
        [&source],
    )
    .unwrap();
    let user_message = db.last_insert_rowid();
    db.execute(
        "INSERT INTO messages(thread,role,body) VALUES(?,'assistant','Checking')",
        [&source],
    )
    .unwrap();
    Fixture {
        profile,
        _folders: folders,
        db,
        source,
        target,
        foreign,
        user_message,
    }
}

fn run(
    f: &Fixture,
    thread: &str,
    args: Value,
    read_only: bool,
    drained: &RefCell<Vec<String>>,
) -> Value {
    let root = f.profile.path().to_path_buf();
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    super::super::call(
        &Context {
            db: &f.db,
            root: &root,
            thread,
            options: &options,
            notify: &|effect| {
                if let Effect::Drain(id) = effect {
                    drained.borrow_mut().push(id.to_owned());
                }
            },
            read_only,
        },
        "session_inquiry",
        &args,
    )
}

#[test]
fn find_lists_same_org_conversations_ranks_hints_and_verifies_user_messages() {
    let f = fixture();
    let drained = RefCell::new(vec![]);
    let found = run(
        &f,
        &f.source,
        json!({"operation":"find","messageId":f.user_message,"targetHint":"contract"}),
        true,
        &drained,
    );
    assert_eq!(found["recommended"], f.target);
    let ids: Vec<&str> = found["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [f.target.as_str()]);
    assert!(!ids.contains(&f.foreign.as_str()));
    assert!(!ids.contains(&f.source.as_str()));
    let bad_message = run(
        &f,
        &f.source,
        json!({"operation":"find","messageId":f.user_message + 1,"targetHint":"contract"}),
        true,
        &drained,
    );
    assert!(bad_message["error"].is_string());
}

#[test]
fn ask_queues_same_org_inquiry_deduplicates_retries_and_tracks_status() {
    let f = fixture();
    let drained = RefCell::new(vec![]);
    let first = run(
        &f,
        &f.source,
        json!({
            "operation": "ask",
            "targetId": f.target,
            "messageId": f.user_message,
            "instruction": "When do we ship?",
            "requestId": "req-ask-1"
        }),
        false,
        &drained,
    );
    assert_eq!(first["id"], "req-ask-1");
    assert_eq!(first["target"], f.target);
    assert_eq!(first["state"], "queued");
    assert_eq!(*drained.borrow(), [f.target.as_str()]);
    let retry = run(
        &f,
        &f.source,
        json!({
            "operation": "ask",
            "targetId": f.target,
            "instruction": "When do we ship?",
            "requestId": "req-ask-1"
        }),
        false,
        &drained,
    );
    assert_eq!(retry["id"], "req-ask-1");
    let queue_count: i64 =
        f.db.query_row(
            "SELECT count(*) FROM followups WHERE thread=?",
            [&f.target],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(queue_count, 1);
    let status = run(&f, &f.source, json!({"operation":"status"}), true, &drained);
    assert_eq!(status["inquiries"][0]["request"], "req-ask-1");
    assert_eq!(status["inquiries"][0]["action"], "ask");
    assert_eq!(status["inquiries"][0]["state"], "ready");
}

#[test]
fn notify_records_message_without_draining_and_cancel_stops_waiting_inquiry() {
    let f = fixture();
    let drained = RefCell::new(vec![]);
    let asked = run(
        &f,
        &f.source,
        json!({"operation":"ask","targetId":f.target,"instruction":"Check API","requestId":"req-cancel"}),
        false,
        &drained,
    );
    assert_eq!(asked["state"], "queued");
    let cancelled = run(
        &f,
        &f.source,
        json!({"operation":"cancel","id":"req-cancel"}),
        false,
        &drained,
    );
    assert_eq!(cancelled["state"], "cancelled");
    let queue_count: i64 =
        f.db.query_row(
            "SELECT count(*) FROM followups WHERE thread=?",
            [&f.target],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(queue_count, 0);
    assert!(run(
        &f,
        &f.target,
        json!({"operation":"cancel","id":"req-cancel"}),
        false,
        &drained,
    )["error"]
        .is_string());

    drained.borrow_mut().clear();
    let noted = run(
        &f,
        &f.source,
        json!({"operation":"notify","targetId":f.target,"instruction":"Build green","requestId":"req-note"}),
        false,
        &drained,
    );
    assert_eq!(noted["state"], "done");
    assert!(drained.borrow().is_empty());
    let body: String =
        f.db.query_row(
            "SELECT body FROM messages WHERE thread=? ORDER BY id DESC LIMIT 1",
            [&f.target],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(body, "Build green");
}

#[test]
fn read_only_conversations_can_find_and_read_status_but_not_mutate() {
    let f = fixture();
    let drained = RefCell::new(vec![]);
    assert!(
        run(&f, &f.source, json!({"operation":"find"}), true, &drained)["candidates"].is_array()
    );
    assert!(
        run(&f, &f.source, json!({"operation":"status"}), true, &drained)["inquiries"].is_array()
    );
    for op in ["ask", "notify", "cancel"] {
        let out = run(
            &f,
            &f.source,
            json!({"operation":op,"targetId":f.target,"instruction":"x","id":"y"}),
            true,
            &drained,
        );
        assert!(out["error"].is_string(), "{op}");
    }
}
