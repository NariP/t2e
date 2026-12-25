use super::*;
use serde_json::json;

fn waiting(path: &str) -> Result<Value, String> {
    Ok(json!({"ok":true,"waiting":path}))
}

fn message() -> Result<Value, String> {
    Ok(json!({"ok":true,"waitingMessage":{"to":"Sam","app":"example.chat","body":"See you at 7"}}))
}

#[test]
fn a_line_is_answered_once_and_only_by_its_own_button() {
    let file = "/home/fixture/setup.command";
    let mut offers = Offers::default();
    offers.observe("", "one", &Ok(json!({"ok":true,"opened":file})));
    assert!(offers.shown(Some("one")).is_none());
    offers.observe("", "one", &waiting(file));
    let line = offers.shown(Some("one")).unwrap();
    assert_eq!((line.name.as_str(), line.ran), ("setup.command", false));
    assert!(offers.shown(Some("two")).is_none() && offers.shown(None).is_none());
    offers.observe("", "one", &waiting(file));
    assert_eq!(offers.shown(Some("one")).unwrap().id, line.id);

    for (result, body) in [(waiting(file), None), (message(), Some("See you at 7"))] {
        offers.observe("org", "one", &result);
        let line = offers.shown(Some("one")).unwrap();
        assert_eq!(line.body.as_deref(), body);
        assert_eq!(offers.answer("other", true), Err(Gone));
        let pressed = offers.answer(&line.id, true).unwrap().unwrap();
        assert_eq!(Some(pressed.held), Held::by(&result));
        assert_eq!(offers.answer(&line.id, true), Err(Gone));
        assert_eq!(offers.answer(&line.id, false), Err(Gone));
        offers.settle(&line.id, true);
        assert!(offers.shown(Some("one")).unwrap().ran);
        assert_eq!(offers.answer(&line.id, true), Err(Gone));
    }
}

#[test]
fn a_line_leaves_when_it_is_declined_or_did_not_run() {
    let mut offers = Offers::default();
    offers.observe("org", "one", &message());
    let first = offers.shown(Some("one")).unwrap().id;
    assert_eq!(offers.answer(&first, false), Ok(None));
    assert!(offers.shown(Some("one")).is_none());

    offers.observe("org", "one", &message());
    let second = offers.shown(Some("one")).unwrap().id;
    offers.settle(&first, false);
    assert!(offers.shown(Some("one")).is_some());
    offers.settle(&second, false);
    assert!(offers.shown(Some("one")).is_none());
}

#[test]
fn the_newest_words_of_the_person_decide_and_the_next_run_learns_what_ran() {
    let (_temp, root, db, id) = crate::command_bar::tests::profile();
    assert!(conversation::latest_requests(&db, &id).unwrap().is_empty());
    for text in ["zeroth", "first", "second", "open setup.command"] {
        db.execute(
            "INSERT INTO messages(thread_id,role,body) VALUES(?,'user',?)",
            [&id, text],
        )
        .unwrap();
    }
    conversation::note_done(&root, &id, &Done::Opened("setup.command")).unwrap();
    assert_eq!(
        conversation::latest_requests(&db, &id).unwrap(),
        ["open setup.command", "second", "first"]
    );
    let (told, last): (bool, String) = db
        .query_row(
            "SELECT handoff,(SELECT body FROM messages WHERE thread_id=t.id ORDER BY id DESC LIMIT 1) FROM threads t WHERE id=?",
            [&id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert!(told);
    assert_eq!(last, "Opened: setup.command");
}

#[test]
fn a_line_that_did_not_run_is_explained_in_the_display_language() {
    let korean = |text: &str| text.chars().any(|c| ('가'..='힣').contains(&c));
    assert!(korean(&Gone.said(Language::Korean)) && !korean(&Gone.said(Language::English)));
    for held in [waiting("/home/fixture/setup.command"), message()] {
        let held = Held::by(&held).unwrap();
        for reason in [NotRun::Changed, NotRun::Failed(String::new())] {
            assert!(korean(&not_run(&held, &reason, Language::Korean)));
            assert!(!korean(&not_run(&held, &reason, Language::English)));
        }
    }
}

#[test]
fn what_is_kept_in_the_conversation_follows_the_display_language() {
    for (done, ko, en) in [
        (
            Done::Opened("notes.txt"),
            "바로 열었어요: notes.txt",
            "Opened: notes.txt",
        ),
        (
            Done::Waiting("setup.command"),
            "실행 버튼을 기다리고 있어요: setup.command",
            "Waiting for the run button: setup.command",
        ),
        (
            Done::Sent {
                to: "Sam",
                body: "See you at 7",
            },
            "Sam에게 보냈어요: See you at 7",
            "Sent to Sam: See you at 7",
        ),
    ] {
        assert_eq!(done.said(Language::Korean), ko);
        assert_eq!(done.said(Language::English), en);
    }
}
