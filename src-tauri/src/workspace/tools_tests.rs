use super::*;
use crate::workspace::model::{self, database};
use tempfile::tempdir;

fn options() -> crate::workspace::Options {
    serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap()
}
fn call(db: &Connection, thread: &str, action: &str, args: &Value) -> Value {
    let root = db.path().map(std::path::PathBuf::from).unwrap();
    super::call(
        &Context {
            db,
            root: root.parent().unwrap(),
            thread,
            options: &options(),
        },
        action,
        args,
    )
}

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    thread: String,
    sibling: String,
    foreign: String,
}
fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}
fn text(value: &Value) -> String {
    value.as_str().unwrap().to_owned()
}
fn fixture() -> Fixture {
    let profile = tempdir().unwrap();
    let folders = vec![tempdir().unwrap(), tempdir().unwrap()];
    let mut db = database(profile.path()).unwrap();
    let project = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[0].path(),"org":"personal"}),
    );
    let other = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[1].path(),"org":"personal"}),
    );
    let new = |db: &mut Connection, space: &Value, title: &str| {
        text(
            &act(
                db,
                json!({"kind":"newThread","space":space["id"],"title":title}),
            )["id"],
        )
    };
    let thread = new(&mut db, &project, "Release plan");
    let sibling = new(&mut db, &project, "Contract review");
    let foreign = new(&mut db, &other, "Private notes");
    for (id, role, body) in [
        (&thread, "user", "Plan the release"),
        (&thread, "assistant", "Drafted the plan"),
        (&sibling, "user", "Check the contract"),
        (&sibling, "assistant", "Two clauses need a second look"),
        (&foreign, "user", "Keep this elsewhere"),
    ] {
        db.execute(
            "INSERT INTO messages(thread,role,body) VALUES(?,?,?)",
            params![id, role, body],
        )
        .unwrap();
    }
    Fixture {
        profile,
        _folders: folders,
        db,
        thread,
        sibling,
        foreign,
    }
}
#[test]
fn sessions_lists_only_conversations_of_the_same_project() {
    let f = fixture();
    let listed = call(&f.db, &f.thread, "sessions", &json!({}));
    let rows = listed["sessions"].as_array().unwrap();
    let ids: Vec<_> = rows.iter().map(|r| text(&r["id"])).collect();
    assert!(ids.contains(&f.thread) && ids.contains(&f.sibling));
    assert!(!ids.contains(&f.foreign));
    assert_eq!(listed["total"], 2);
    let found = call(&f.db, &f.thread, "sessions", &json!({"query":"contract"}));
    assert_eq!(found["sessions"][0]["id"], json!(f.sibling));
    assert_eq!(
        found["sessions"][0]["lastReply"],
        "Two clauses need a second look"
    );
    f.db.execute("UPDATE threads SET archived=1 WHERE id=?", [&f.sibling])
        .unwrap();
    assert_eq!(call(&f.db, &f.thread, "sessions", &json!({}))["total"], 1);
    assert_eq!(
        call(
            &f.db,
            &f.thread,
            "sessions",
            &json!({"includeArchived":true})
        )["total"],
        2
    );
}
#[test]
fn history_reads_this_project_in_pages_and_refuses_another_project() {
    let f = fixture();
    let own = call(
        &f.db,
        &f.thread,
        "conversation_history",
        &json!({"limit":1}),
    );
    assert_eq!(own["messages"][0]["text"], "Plan the release");
    assert_eq!(own["messages"][0]["role"], "user");
    assert!(own["messages"][0]["id"].is_i64());
    assert_eq!(own["total"], 2);
    assert_eq!(own["nextOffset"], 1);
    let latest = call(
        &f.db,
        &f.thread,
        "session_messages",
        &json!({"sessionId":f.sibling,"latest":true,"limit":1}),
    );
    assert_eq!(
        latest["messages"][0]["text"],
        "Two clauses need a second look"
    );
    let refused = call(
        &f.db,
        &f.thread,
        "conversation_history",
        &json!({"sessionId":f.foreign}),
    );
    assert!(refused["error"].is_string());
    assert!(refused.get("messages").is_none());
}
#[test]
fn memory_is_saved_and_read_back_within_the_project() {
    let f = fixture();
    let saved = call(
        &f.db,
        &f.thread,
        "memory_save",
        &json!({"title":"Release day","content":"Ship on Thursdays","kind":"decision"}),
    );
    let id = saved["id"].as_i64().unwrap();
    let listed = call(
        &f.db,
        &f.thread,
        "memory_list",
        &json!({"query":"thursdays"}),
    );
    assert_eq!(listed["memories"][0]["id"], id);
    assert_eq!(listed["memories"][0]["kind"], "decision");
    let full = call(&f.db, &f.thread, "memory_list", &json!({"id":id}));
    assert_eq!(full["content"], "Release day\nShip on Thursdays");
    assert_eq!(
        call(&f.db, &f.foreign, "memory_list", &json!({}))["memories"],
        json!([])
    );
    assert!(call(&f.db, &f.foreign, "memory_list", &json!({"id":id}))["error"].is_string());
    assert!(call(
        &f.db,
        &f.thread,
        "memory_save",
        &json!({"title":"x","content":"y","kind":"secret"})
    )["error"]
        .is_string());
}
#[test]
fn an_unconnected_action_says_which_actions_work() {
    let f = fixture();
    let reply = call(&f.db, &f.thread, "terminal", &json!({"action":"open"}));
    let message = reply["error"].as_str().unwrap();
    for name in AVAILABLE {
        assert!(message.contains(name));
    }
}
#[test]
fn wait_for_parks_the_conversation_until_the_other_one_finishes() {
    let f = fixture();
    let parked = call(
        &f.db,
        &f.thread,
        "wait_for",
        &json!({"kind":"session","target":f.sibling,"reason":"Contract answer","timeoutMinutes":30}),
    );
    assert_eq!(parked["waiting"], true);
    let waiting: i64 = f
        .db
        .query_row(
            "SELECT count(*) FROM run_jobs j JOIN wait_resumes w ON w.job=j.id WHERE j.thread=? AND json_extract(j.record,'$.state')='waiting'",
            [&f.thread],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(waiting, 1);
    for refused in [
        json!({"kind":"session","target":f.thread,"reason":"Myself"}),
        json!({"kind":"session","reason":"No target"}),
        json!({"kind":"time","reason":"Too long","timeoutMinutes":721}),
        json!({"kind":"moon","target":"x","reason":"Unknown"}),
        json!({"kind":"time","reason":"","timeoutMinutes":5}),
    ] {
        assert!(call(&f.db, &f.thread, "wait_for", &refused)["error"].is_string());
    }
    assert!(call(
        &f.db,
        &f.thread,
        "wait_for",
        &json!({"kind":"time","reason":"Deploy","timeoutMinutes":5})
    )["waiting"]
        .as_bool()
        .unwrap());
    let _ = &f.profile;
}
