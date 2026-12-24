use super::*;
use crate::command_bar::{conversation::Follow, shortcuts::Opened, Work};
use crate::profile::ProfileRoot;
use crate::workspace::model::{self, OVERLAY_SPACE};
use std::cell::RefCell;

const NOTES: &str = "/home/fixture/notes.txt";

fn setup() -> (tempfile::TempDir, ProfileRoot, rusqlite::Connection, String) {
    let temp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(temp.path().to_path_buf()).unwrap();
    let mut db = model::database(&root.0).unwrap();
    let id = crate::test_support::conversation(&mut db, OVERLAY_SPACE, "Midrun");
    (temp, root, db, id)
}

#[test]
fn only_one_plain_opening_is_accepted_from_the_light_model() {
    let files = [json!({"name":"notes.txt","path":NOTES,"kind":"txt"})];
    let pick = |reply: &str| chosen(reply, &files);
    assert_eq!(
        pick(r#" {"action":"launch","app":"Fixture"} "#),
        Some(json!({"action":"launch","app":"Fixture","observe":"none"}))
    );
    assert_eq!(
        pick(&json!({"action":"open","path":NOTES}).to_string()),
        Some(json!({"action":"open","path":NOTES}))
    );
    assert_eq!(
        pick(r#"{"action":"find","name":"plan"}"#),
        Some(json!({"action":"find","name":"plan","open":true}))
    );
    for refused in [
        r#"{"action":"none"}"#,
        r#"{"action":"click","ref":"@e1"}"#,
        r#"{"action":"run","script":"ls"}"#,
        r#"{"action":"launch","app":" "}"#,
        r#"{"action":"launch","app":"Fixture","activate":false}"#,
        r#"{"action":"open","path":"/home/fixture/unlisted.txt"}"#,
        r#"Sure: {"action":"launch","app":"Fixture"}"#,
        "",
    ] {
        assert_eq!(pick(refused), None, "{refused}");
    }
}

#[test]
fn a_request_sent_during_a_run_opens_beside_it_or_is_left_to_the_runner() {
    let (_temp, root, db, id) = setup();
    let turn = |text: &str| Turn {
        id: id.clone(),
        request: "beside".into(),
        text: text.into(),
    };
    let asked = RefCell::new(0);
    let reply = RefCell::new(Ok(r#"{"action":"launch","app":"Fixture"}"#.to_owned()));
    let decide = |prompt: String| {
        assert!(prompt.contains("ONLY to open"));
        *asked.borrow_mut() += 1;
        reply.borrow().clone()
    };
    let works = RefCell::new(true);
    let act = |_: &Value| Ok(json!({"ok":*works.borrow()}));
    let go = |text: &str, remember: bool| {
        open_beside(&root, &turn(text), &[], remember, 10, &decide, &act)
            .unwrap()
            .map(|aside| match aside {
                Aside::Opened(name) => name,
                Aside::Waiting => "waiting".into(),
            })
    };
    let bodies = || -> Vec<String> {
        db.prepare("SELECT role||': '||body FROM messages WHERE thread_id=? ORDER BY id")
            .unwrap()
            .query_map([&id], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };

    assert_eq!(go("open fixture", true).as_deref(), Some("Fixture"));
    assert_eq!(
        bodies(),
        ["user: open fixture", "assistant: 바로 열었어요: Fixture"]
    );
    assert_eq!(
        shortcuts::recall(&db, "openfixture").unwrap(),
        Some(Opened::App("Fixture".into()))
    );
    let told: bool = db
        .query_row("SELECT handoff FROM threads WHERE id=?", [&id], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(told, "the next run is told what was opened without it");
    assert_eq!(go("open fixture", true).as_deref(), Some("Fixture"));
    assert_eq!(*asked.borrow(), 1, "a remembered request asks no model");

    let said = bodies().len();
    *works.borrow_mut() = false;
    assert!(
        go("open another", true).is_none(),
        "a failed opening goes to the runner"
    );
    *works.borrow_mut() = true;
    *reply.borrow_mut() = Ok(r#"{"action":"none"}"#.into());
    assert!(go("close fixture", true).is_none());
    *reply.borrow_mut() = Err("late".into());
    assert!(go("open late", true).is_none());
    assert_eq!(
        bodies().len(),
        said,
        "nothing is recorded for the runner's work"
    );

    *reply.borrow_mut() = Ok(r#"{"action":"launch","app":"Fixture"}"#.into());
    assert!(go("open quietly", false).is_some());
    assert!(shortcuts::recall(&db, "open quietly").unwrap().is_none());
}

#[test]
fn a_file_that_runs_code_waits_beside_the_run_and_is_never_remembered() {
    let (_temp, root, db, id) = setup();
    let turn = |text: &str| Turn {
        id: id.clone(),
        request: "beside".into(),
        text: text.into(),
    };
    let decide = |_: String| Ok(r#"{"action":"find","name":"setup"}"#.to_owned());
    let path = "/home/fixture/setup.command";
    let go = |text: &str, result: Value| {
        let act = |_: &Value| Ok(result.clone());
        open_beside(&root, &turn(text), &[], true, 10, &decide, &act).unwrap()
    };
    assert_eq!(
        go("set it up", json!({"ok":true,"waiting":path})),
        Some(Aside::Waiting)
    );
    assert_eq!(
        go(
            "setup.command",
            json!({"ok":true,"opened":path,"runsCode":true})
        ),
        Some(Aside::Opened("setup.command".into()))
    );
    for text in ["set it up", "setup.command"] {
        assert!(shortcuts::recall(&db, text).unwrap().is_none());
    }
    let said: String = db
        .query_row(
            "SELECT group_concat(body,'|') FROM messages WHERE role='assistant' AND thread_id=?",
            [&id],
            |row| row.get(0),
        )
        .unwrap();
    assert!(said.starts_with("Waiting for the run button: setup.command|"));
}

#[test]
fn a_request_handed_to_a_live_run_is_followed_until_it_lands() {
    let (_temp, root, db, id) = setup();
    let turn = Turn {
        id: id.clone(),
        request: "unused".into(),
        text: "and then this".into(),
    };
    let options = Options::builtin(crate::onboarding::RunnerId::Claude);
    let next = conversation::queue(&root, turn, options.clone()).unwrap();
    let follow = || conversation::follow(&db, &next).unwrap();
    assert_eq!(follow(), Follow::Waiting, "without a live run it waits");
    let set = |state: &str| {
        db.execute(
            "UPDATE followups SET state=? WHERE request=?",
            [state, &next.request],
        )
        .unwrap();
    };
    set("sending");
    assert_eq!(follow(), Follow::Waiting);
    set("failed");
    assert_eq!(follow(), Follow::Lost);
    db.execute("DELETE FROM followups WHERE request=?", [&next.request])
        .unwrap();
    assert_eq!(follow(), Follow::Taken);
    let ran = Turn {
        id: id.clone(),
        request: next.request.clone(),
        text: "and then this".into(),
    };
    crate::jobs::with_options(&root.0, &ran, &options, false, || Ok(())).unwrap();
    assert_eq!(
        follow(),
        Follow::Waiting,
        "one that ran by itself is shown as its own run"
    );
    let _ = Work { ..next };
}
