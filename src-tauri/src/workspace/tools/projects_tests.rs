use super::*;
use crate::profile::ProfileRoot;
use crate::workspace::model::{self, database};
use rusqlite::Connection;
use std::cell::RefCell;

struct Fixture {
    dir: tempfile::TempDir,
    _proj_a: tempfile::TempDir,
    _proj_b: tempfile::TempDir,
    _proj_hidden: tempfile::TempDir,
    db: Connection,
    today_thread: String,
    proj_a_id: String,
    proj_b_id: String,
    proj_hidden_id: String,
    proj_a_thread: String,
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    ProfileRoot(dir.path().to_path_buf())
        .write(
            "preferences",
            &json!({"privacy": {"enabled": true, "organizations": ["secret"]}}),
        )
        .unwrap();
    let proj_a = tempfile::tempdir().unwrap();
    let proj_b = tempfile::tempdir().unwrap();
    let proj_hidden = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let today_thread = act(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Today"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_a_id = act(
        &mut db,
        json!({"kind":"connectProject","path":proj_a.path(),"org":"work"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_b_id = act(
        &mut db,
        json!({"kind":"connectProject","path":proj_b.path(),"org":"personal"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_hidden_id = act(
        &mut db,
        json!({"kind":"connectProject","path":proj_hidden.path(),"org":"secret"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let proj_a_thread = act(
        &mut db,
        json!({"kind":"newThread","space":proj_a_id,"title":"Work chat"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    Fixture {
        dir,
        _proj_a: proj_a,
        _proj_b: proj_b,
        _proj_hidden: proj_hidden,
        db,
        today_thread,
        proj_a_id,
        proj_b_id,
        proj_hidden_id,
        proj_a_thread,
    }
}

fn run(
    f: &Fixture,
    thread: &str,
    read_only: bool,
    args: Value,
    events: &RefCell<Vec<(String, String, String)>>,
) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let scope = super::super::scope(&f.db, thread)?;
    let notify = |effect: Effect| match effect {
        Effect::Start {
            thread,
            request,
            text,
            ..
        } => {
            events.borrow_mut().push((
                "start".into(),
                thread.to_owned(),
                format!("{request}:{text}"),
            ));
        }
        Effect::Drain(thread) => {
            events
                .borrow_mut()
                .push(("drain".into(), thread.to_owned(), String::new()));
        }
        Effect::Routines => {}
    };
    call(
        &Context {
            db: &f.db,
            root: f.dir.path(),
            thread,
            options: &options,
            notify: &notify,
            read_only,
        },
        &scope,
        &args,
    )
}

#[test]
fn start_validates_scope_privacy_and_provider_then_emits_start_effect() {
    let f = fixture();
    let events = RefCell::new(vec![]);

    assert!(run(
        &f,
        &f.today_thread,
        true,
        json!({"projectId": f.proj_a_id, "provider": "claude", "prompt": "Build"}),
        &events,
    )
    .is_err());

    assert!(run(
        &f,
        &f.today_thread,
        false,
        json!({"projectId": f.proj_hidden_id, "provider": "claude", "prompt": "Build"}),
        &events,
    )
    .is_err());

    assert!(run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"projectId": f.proj_b_id, "provider": "codex", "prompt": "Build"}),
        &events,
    )
    .is_err());

    assert!(run(
        &f,
        &f.today_thread,
        false,
        json!({"projectId": f.proj_a_id, "provider": "unknown", "prompt": "Build"}),
        &events,
    )
    .is_err());

    assert!(events.borrow().is_empty());

    let started = run(
        &f,
        &f.today_thread,
        false,
        json!({
            "projectId": f.proj_a_id,
            "provider": "codex",
            "prompt": "Run tests and fix failures",
            "model": "gpt-5.4",
            "effort": "high"
        }),
        &events,
    )
    .unwrap();
    let sid = started["sessionId"].as_str().unwrap().to_owned();
    assert_eq!(started["started"], true);
    assert_eq!(started["queued"], false);
    assert_eq!(events.borrow().len(), 1);
    assert_eq!(events.borrow()[0].0, "start");
    assert_eq!(events.borrow()[0].1, sid);

    let reused = run(
        &f,
        &f.today_thread,
        false,
        json!({
            "projectId": f.proj_a_id,
            "sessionId": sid,
            "provider": "claude",
            "prompt": "Follow up"
        }),
        &events,
    )
    .unwrap();
    assert_eq!(reused["sessionId"], sid);
    assert_eq!(reused["started"], true);
    assert_eq!(events.borrow().len(), 2);

    f.db.execute(
        "INSERT INTO deliveries VALUES('req-busy',?,'Working','submitted')",
        [&sid],
    )
    .unwrap();
    let queued = run(
        &f,
        &f.today_thread,
        false,
        json!({
            "projectId": f.proj_a_id,
            "sessionId": sid,
            "provider": "claude",
            "prompt": "While busy"
        }),
        &events,
    )
    .unwrap();
    assert_eq!(queued["started"], false);
    assert_eq!(queued["queued"], true);
    assert_eq!(events.borrow()[2].0, "drain");
}

#[test]
fn connect_and_disconnect_require_single_use_approval_and_guard_active_or_self_projects() {
    let f = fixture();
    let events = RefCell::new(vec![]);
    let fresh = tempfile::tempdir().unwrap();
    let canonical = fresh.path().canonicalize().unwrap();

    assert!(run(
        &f,
        &f.today_thread,
        false,
        json!({"action": "connect", "path": "/nonexistent/folder", "org": "work"}),
        &events,
    )
    .is_err());

    let connect_args = json!({
        "action": "connect",
        "path": canonical,
        "name": "Custom App",
        "org": "work"
    });
    let asked = run(&f, &f.today_thread, false, connect_args.clone(), &events).unwrap();
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(asked["approvalRequired"]["operation"], "create");

    let mut approved = connect_args;
    approved["confirmToken"] = json!(token);
    let done = run(&f, &f.today_thread, false, approved.clone(), &events).unwrap();
    let new_id = done["connected"]["id"].as_str().unwrap().to_owned();
    assert_eq!(done["connected"]["name"], "Custom App");
    assert_eq!(done["connected"]["org"], "work");
    assert!(run(&f, &f.today_thread, false, approved, &events).is_err());

    assert!(run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "disconnect", "projectId": f.proj_a_id}),
        &events,
    )
    .is_err());
    assert!(run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"action": "disconnect", "projectId": new_id}),
        &events,
    )
    .is_err());
    assert!(run(
        &f,
        &f.proj_a_thread,
        false,
        json!({"projectId": new_id, "provider": "claude", "prompt": "Cross project"}),
        &events,
    )
    .is_err());

    let busy_thread = model::new_thread(&f.db, &new_id, "Busy").unwrap();
    f.db.execute(
        "INSERT INTO deliveries VALUES('req-active',?,'Running','submitted')",
        [&busy_thread],
    )
    .unwrap();
    assert!(run(
        &f,
        &f.today_thread,
        false,
        json!({"action": "disconnect", "projectId": new_id}),
        &events,
    )
    .is_err());
    f.db.execute("DELETE FROM deliveries WHERE request='req-active'", [])
        .unwrap();

    let disc_args = json!({"action": "disconnect", "projectId": new_id});
    let disc_ask = run(&f, &f.today_thread, false, disc_args.clone(), &events).unwrap();
    let disc_token = disc_ask["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(disc_ask["approvalRequired"]["operation"], "delete");

    let mut disc_ok = disc_args;
    disc_ok["confirmToken"] = json!(disc_token);
    let disconnected = run(&f, &f.today_thread, false, disc_ok.clone(), &events).unwrap();
    assert_eq!(disconnected["disconnected"]["id"], new_id);
    let connected_flag: i64 =
        f.db.query_row("SELECT connected FROM spaces WHERE id=?", [&new_id], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(connected_flag, 0);
    assert!(run(&f, &f.today_thread, false, disc_ok, &events).is_err());
}
