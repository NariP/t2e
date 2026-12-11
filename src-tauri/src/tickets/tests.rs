use super::*;
use crate::organizations::process::Processes;
use crate::workspace::model::{self, database};
use crate::workspace::tools::{self, Context};
use serde_json::json;

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    thread: String,
    sibling: String,
    third: String,
    foreign: String,
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn id(value: &Value) -> String {
    value["id"].as_str().unwrap().to_owned()
}

fn fixture() -> Fixture {
    let profile = tempfile::tempdir().unwrap();
    let folders = vec![tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let mut db = database(profile.path()).unwrap();
    let project = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[0].path(),"org":"personal"}),
    );
    let other = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[1].path(),"org":"personal"}),
    );
    let mut new = |space: &Value, title: &str| {
        id(&act(
            &mut db,
            json!({"kind":"newThread","space":space["id"],"title":title}),
        ))
    };
    let thread = new(&project, "Release plan");
    let sibling = new(&project, "Old draft");
    let third = new(&project, "Scratch");
    let foreign = new(&other, "Elsewhere");
    Fixture {
        profile,
        _folders: folders,
        db,
        thread,
        sibling,
        third,
        foreign,
    }
}

fn call(f: &Fixture, thread: &str, action: &str, args: Value) -> Value {
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    tools::call(
        &Context {
            db: &f.db,
            root: f.profile.path(),
            thread,
            options: &options,
            notify: &|_| {},
            read_only: true,
        },
        action,
        &args,
    )
}

fn archived(f: &Fixture, thread: &str) -> Option<bool> {
    f.db.query_row("SELECT archived FROM threads WHERE id=?", [thread], |r| {
        r.get(0)
    })
    .optional()
    .unwrap()
}

fn prepare(f: &Fixture, action: &str, ids: &[&String]) -> String {
    let made = call(
        f,
        &f.thread,
        "session_manage",
        json!({"action":action,"ids":ids}),
    );
    let ticket = made["ticket"].as_str().unwrap_or_else(|| panic!("{made}"));
    assert_eq!(
        made["show"],
        format!("```t2e-confirm\n{}\n```", json!({"ticket":ticket}))
    );
    assert!(made["instruction"].as_str().unwrap().contains("exactly"));
    ticket.to_owned()
}

#[test]
fn archiving_from_the_conversation_waits_for_the_card_and_runs_once() {
    let f = fixture();
    let root = f.profile.path();
    let processes = Processes::default();
    let ticket = prepare(&f, "archive", &[&f.sibling]);
    assert_eq!(
        archived(&f, &f.sibling),
        Some(false),
        "a ticket changes nothing"
    );
    let card = review(root, &ticket).unwrap();
    assert_eq!(card["ticket"], ticket);
    assert_eq!(card["kind"], "session.archive");
    assert_eq!(card["state"], "pending");
    assert_eq!(card["danger"], false);
    assert_eq!(card["confirmLabel"], "보관");
    assert!(card["title"].as_str().unwrap().contains("보관"));
    assert_eq!(card["rows"][0]["value"], "Old draft", "{card}");
    let created: i64 =
        f.db.query_row(
            "SELECT created FROM tickets WHERE ticket=?",
            [&ticket],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(card["expires"], created + 86_400);
    let done = commit(root, &processes, &ticket).unwrap();
    assert_eq!(done["state"], "done", "{done}");
    assert!(done["message"].as_str().unwrap().contains("보관했어요"));
    assert_eq!(archived(&f, &f.sibling), Some(true));
    act(
        &mut database(root).unwrap(),
        json!({"kind":"archiveThread","id":f.sibling,"archived":false}),
    );
    assert_eq!(commit(root, &processes, &ticket).unwrap(), done);
    assert_eq!(archived(&f, &f.sibling), Some(false), "a ticket runs once");
    let outcome = call(&f, &f.thread, "ticket", json!({"ticket":ticket}));
    assert_eq!(outcome["state"], "done");
    assert_eq!(outcome["result"]["ids"], json!([f.sibling]));
    assert!(call(&f, &f.sibling, "ticket", json!({"ticket":ticket}))["error"].is_string());
    assert!(review(root, "missing").is_err());
}

#[test]
fn deleting_takes_only_archived_conversations_of_the_same_project_and_is_dangerous() {
    let mut f = fixture();
    let root = f.profile.path().to_owned();
    for (action, target, why) in [
        ("archive", &f.thread, "itself"),
        ("archive", &f.foreign, "another project"),
        ("delete", &f.foreign, "another project"),
        ("delete", &f.sibling, "not archived"),
        ("rename", &f.sibling, "unknown action"),
    ] {
        let refused = call(
            &f,
            &f.thread,
            "session_manage",
            json!({"action":action,"ids":[target]}),
        );
        assert!(refused["error"].is_string(), "{why}: {refused}");
    }
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.sibling,"archived":true}),
    );
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.third,"archived":true}),
    );
    let ticket = prepare(&f, "delete", &[&f.sibling]);
    let card = review(&root, &ticket).unwrap();
    assert_eq!(card["danger"], true);
    assert_eq!(card["kind"], "session.delete");
    assert!(!card["warnings"].as_array().unwrap().is_empty());
    let processes = Processes::default();
    assert_eq!(commit(&root, &processes, &ticket).unwrap()["state"], "done");
    assert_eq!(archived(&f, &f.sibling), None);
    let changed = prepare(&f, "delete", &[&f.third]);
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.third,"archived":false}),
    );
    let error = commit(&root, &processes, &changed).unwrap_err();
    assert!(error.ends_with("다시 확인해 주세요."), "{error}");
    assert_eq!(archived(&f, &f.third), Some(false));
    assert_eq!(review(&root, &changed).unwrap()["state"], "pending");
}

#[test]
fn expired_tickets_and_archived_origins_ask_to_check_again() {
    let mut f = fixture();
    let root = f.profile.path().to_owned();
    let processes = Processes::default();
    let ticket = prepare(&f, "archive", &[&f.sibling]);
    f.db.execute(
        "UPDATE tickets SET expires=unixepoch()-1 WHERE ticket=?",
        [&ticket],
    )
    .unwrap();
    let error = commit(&root, &processes, &ticket).unwrap_err();
    assert!(error.ends_with("다시 확인해 주세요."), "{error}");
    assert_eq!(review(&root, &ticket).unwrap()["state"], "expired");
    let ticket = prepare(&f, "archive", &[&f.sibling]);
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.thread,"archived":true}),
    );
    let error = commit(&root, &processes, &ticket).unwrap_err();
    assert!(error.ends_with("다시 확인해 주세요."), "{error}");
    assert_eq!(archived(&f, &f.sibling), Some(false));
}

#[test]
fn cancelled_tickets_never_run_and_interrupted_runs_become_unconfirmed_failures() {
    let f = fixture();
    let root = f.profile.path();
    let processes = Processes::default();
    let ticket = prepare(&f, "archive", &[&f.sibling]);
    assert_eq!(cancel(root, &ticket).unwrap(), json!({"state":"cancelled"}));
    assert_eq!(
        commit(root, &processes, &ticket).unwrap()["state"],
        "cancelled"
    );
    assert_eq!(archived(&f, &f.sibling), Some(false));
    let other = prepare(&f, "archive", &[&f.sibling]);
    f.db.execute(
        "UPDATE tickets SET state='running',boot='an earlier launch' WHERE ticket=?",
        [&other],
    )
    .unwrap();
    let card = review(root, &other).unwrap();
    assert_eq!(card["state"], "failed");
    assert!(card["error"]
        .as_str()
        .unwrap()
        .contains("확인되지 않은 실행"));
    assert!(cancel(root, &other).is_err());
}

#[test]
fn a_replying_conversation_is_warned_about_and_kept_until_it_finishes() {
    let f = fixture();
    let root = f.profile.path();
    let processes = Processes::default();
    let lock = crate::workspace::thread_lock(root, &f.sibling).unwrap();
    lock.try_lock().unwrap();
    let ticket = prepare(&f, "archive", &[&f.sibling, &f.third]);
    let card = review(root, &ticket).unwrap();
    assert!(
        card["warnings"][0].as_str().unwrap().contains("Old draft"),
        "{card}"
    );
    let error = commit(root, &processes, &ticket).unwrap_err();
    assert!(error.ends_with("다시 확인해 주세요."), "{error}");
    assert_eq!(archived(&f, &f.third), Some(false));
    assert_eq!(review(root, &ticket).unwrap()["state"], "pending");
    drop(lock);
    assert_eq!(commit(root, &processes, &ticket).unwrap()["state"], "done");
    assert_eq!(archived(&f, &f.sibling), Some(true));
    assert_eq!(archived(&f, &f.third), Some(true));
}

#[test]
fn restoring_takes_only_archived_conversations() {
    let mut f = fixture();
    let root = f.profile.path().to_owned();
    assert!(call(
        &f,
        &f.thread,
        "session_manage",
        json!({"action":"restore","ids":[&f.sibling]})
    )["error"]
        .is_string());
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.sibling,"archived":true}),
    );
    let ticket = prepare(&f, "restore", &[&f.sibling]);
    assert_eq!(review(&root, &ticket).unwrap()["confirmLabel"], "복원");
    let done = commit(&root, &Processes::default(), &ticket).unwrap();
    assert_eq!(done["state"], "done", "{done}");
    assert_eq!(archived(&f, &f.sibling), Some(false));
}
