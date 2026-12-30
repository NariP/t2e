use super::*;
use crate::agent_desktop::Snag;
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
fn a_pressed_action_refused_for_accessibility_shows_the_settings_line_in_its_conversation() {
    let _alone = permission::alone();
    permission::clear();
    let pressed = {
        let mut offers = Offers::default();
        offers.observe("org", "one", &message());
        let id = offers.shown(Some("one")).unwrap().id;
        offers.answer(&id, true).unwrap().unwrap()
    };
    let others: [fn() -> Result<(), NotRun>; 4] = [
        || Ok(()),
        || Err(NotRun::Changed),
        || Err(NotRun::Failed(Snag::Busy)),
        || Err(NotRun::Failed(Snag::Unexplained)),
    ];
    for other in others {
        let done = pressed.run_with(&|held| {
            assert_eq!(held.name(), "Sam");
            other()
        });
        assert_eq!(done, other());
        assert!(!permission::shown(Some("one")));
    }
    let denied = || Err(NotRun::Failed(Snag::AccessibilityDenied));
    assert_eq!(pressed.run_with(&|_| denied()), denied());
    assert!(permission::shown(Some("one")));
    assert!(!permission::shown(Some("two")) && !permission::shown(None));
    permission::clear();
}

#[test]
fn a_line_that_did_not_run_is_explained_in_the_display_language() {
    let korean = |text: &str| text.chars().any(|c| ('가'..='힣').contains(&c));
    assert!(korean(&Gone.said(Language::Korean)) && !korean(&Gone.said(Language::English)));
    for held in [waiting("/home/fixture/setup.command"), message()] {
        let held = Held::by(&held).unwrap();
        for reason in [NotRun::Changed, NotRun::Failed(Snag::Unexplained)] {
            assert!(korean(&not_run(&held, &reason, Language::Korean)));
            assert!(!korean(&not_run(&held, &reason, Language::English)));
        }
    }
}

#[test]
fn why_a_held_message_was_not_sent_is_told_in_the_display_language() {
    let held = Held::by(&message()).unwrap();
    let lead_ko = "보냈는지 확인하지 못했어요. 받는 창을 확인해 주세요.";
    let lead_en = "Could not confirm that it was sent. Check the window.";
    for (snag, ko, en) in [
        (
            Snag::ToolMissing,
            "Mac 앱 제어 도구가 앱에 없어요. 앱을 다시 빌드해 주세요.",
            "The Mac app control tool is missing from the app. Rebuild the app.",
        ),
        (
            Snag::StoragePath,
            "앱 제어 저장 경로 오류",
            "The app control storage path is invalid.",
        ),
        (
            Snag::Busy,
            "다른 Mac 앱 제어 요청이 진행 중이에요.",
            "Another Mac app control request is in progress.",
        ),
        (
            Snag::ScriptNotStarted,
            "스크립트를 실행하지 못했어요.",
            "Could not run the script.",
        ),
        (
            Snag::ResultUnknown,
            "앱 제어 결과를 확인하지 못했어요. 상태를 새로 읽고 확인하세요. 자동 재시도하지 마세요.",
            "The app control result is unknown. Read the current state again to check. Do not retry automatically.",
        ),
        (
            Snag::BatchUnconfirmed,
            "앱 제어 배치에서 결과를 확인하지 못했어요.",
            "Could not confirm the result of the app control batch.",
        ),
        (
            Snag::AccessibilityDenied,
            "Mac 앱 제어를 쓰려면 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 티투이를 켜 주세요.",
            "Enable T2E in System Settings → Privacy & Security → Accessibility to control Mac apps.",
        ),
    ] {
        let reason = NotRun::Failed(snag);
        assert_eq!(
            not_run(&held, &reason, Language::Korean),
            format!("{lead_ko} ({ko})")
        );
        let english = not_run(&held, &reason, Language::English);
        assert_eq!(english, format!("{lead_en} {en}"));
        assert!(english.len() <= 200 && english.ends_with('.'));
    }
    let unexplained = NotRun::Failed(Snag::Unexplained);
    assert_eq!(not_run(&held, &unexplained, Language::Korean), lead_ko);
    assert_eq!(not_run(&held, &unexplained, Language::English), lead_en);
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
