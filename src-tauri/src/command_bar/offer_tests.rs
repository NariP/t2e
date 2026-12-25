use super::*;
use serde_json::json;
use std::cell::RefCell;

fn waiting(path: &Path) -> Result<Value, String> {
    Ok(json!({"ok":true,"waiting":path}))
}

#[test]
fn an_offered_file_runs_once_and_only_from_its_own_line() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("setup.command");
    std::fs::write(&file, "fixture").unwrap();
    let launched = RefCell::new(Vec::new());
    let launch = |path: &Path| {
        launched.borrow_mut().push(path.to_owned());
        Ok(())
    };
    let mut offers = Offers::default();
    offers.observe("", "one", &Ok(json!({"ok":true,"opened":file})));
    assert!(offers.shown(Some("one")).is_none());
    offers.observe("", "one", &waiting(&file));
    let line = offers.shown(Some("one")).unwrap();
    assert_eq!((line.name.as_str(), line.ran), ("setup.command", false));
    assert!(offers.shown(Some("two")).is_none() && offers.shown(None).is_none());
    offers.observe("", "one", &waiting(&file));
    assert_eq!(offers.shown(Some("one")).unwrap().id, line.id);

    assert!(offers.answer("other", true, &launch).is_err());
    assert!(launched.borrow().is_empty());
    assert_eq!(
        offers.answer(&line.id, true, &launch).unwrap(),
        Answered::Opened {
            session: "one".into(),
            name: "setup.command".into()
        }
    );
    assert!(offers.shown(Some("one")).unwrap().ran);
    assert!(offers.answer(&line.id, true, &launch).is_err());
    assert_eq!(*launched.borrow(), [file]);
}

#[test]
fn a_declined_or_changed_file_is_not_run() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("setup.command");
    std::fs::write(&file, "fixture").unwrap();
    let never = |_: &Path| -> Result<(), String> { panic!("must not run") };
    let mut offers = Offers::default();
    offers.observe("", "one", &waiting(&file));
    let id = offers.shown(Some("one")).unwrap().id;
    assert_eq!(offers.answer(&id, false, &never).unwrap(), Answered::Closed);
    assert!(offers.shown(Some("one")).is_none());

    offers.observe("", "one", &waiting(&file));
    let id = offers.shown(Some("one")).unwrap().id;
    std::fs::write(&file, "something else").unwrap();
    assert!(offers.answer(&id, true, &never).is_err());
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
fn a_message_is_handed_over_once_and_leaves_the_line_when_it_was_not_sent() {
    let never = |_: &Path| -> Result<(), String> { panic!("a message opens nothing") };
    let waiting = || {
        Ok(
            json!({"ok":true,"waitingMessage":{"to":"Sam","app":"example.chat","body":"See you at 7"}}),
        )
    };
    let mut offers = Offers::default();
    offers.observe("org", "one", &waiting());
    let line = offers.shown(Some("one")).unwrap();
    assert_eq!(line.body.as_deref(), Some("See you at 7"));
    let Answered::Send(message) = offers.answer(&line.id, true, &never).unwrap() else {
        panic!("a message is sent");
    };
    assert_eq!((message.org.as_str(), message.to.as_str()), ("org", "Sam"));
    assert!(offers.answer(&line.id, true, &never).is_err());
    offers.sent(&line.id, true);
    assert!(offers.shown(Some("one")).unwrap().ran);

    offers.observe("org", "one", &waiting());
    let next = offers.shown(Some("one")).unwrap().id;
    offers.sent(&line.id, false);
    assert!(offers.shown(Some("one")).is_some());
    offers.sent(&next, false);
    assert!(offers.shown(Some("one")).is_none());
}

#[test]
fn a_message_that_was_not_sent_is_explained_in_the_display_language() {
    let korean = |text: &str| text.chars().any(|c| ('가'..='힣').contains(&c));
    for unsent in [Unsent::Changed, Unsent::Failed(String::new())] {
        assert!(korean(&not_sent(&unsent, "ko")));
        assert!(!korean(&not_sent(&unsent, "en")));
    }
    let failed = || Refused::Failed("파일을 열지 못했어요.".into());
    for refused in [|| Refused::Gone, || Refused::Changed, failed] {
        assert!(korean(&refused().said("ko")));
        assert!(!korean(&refused().said("en")));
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
        assert_eq!(done.said("ko"), ko);
        assert_eq!(done.said("en"), en);
    }
}
