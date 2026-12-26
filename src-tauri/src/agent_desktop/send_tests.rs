use super::*;

struct Chat {
    text: RefCell<String>,
    title: RefCell<String>,
    pressed: Cell<usize>,
}

impl Chat {
    fn new() -> Self {
        Self {
            text: RefCell::default(),
            title: RefCell::new("Sam".into()),
            pressed: Cell::new(0),
        }
    }

    fn answer(&self, argv: &[String]) -> Value {
        match argv[0].as_str() {
            "get" => json!({"ok":true,"data":{"value":*self.text.borrow()}}),
            "list-windows" => {
                json!({"ok":true,"data":[{"id":"w-7","title":*self.title.borrow()}]})
            }
            "focus" => json!({"ok":true,"data":{}}),
            "snapshot" => self.screen(),
            _ => {
                let payload: Value = serde_json::from_str(&argv[1]).unwrap();
                match payload[1]["command"].as_str().unwrap() {
                    "press" | "click" => {
                        self.pressed.set(self.pressed.get() + 1);
                        self.text.borrow_mut().clear();
                    }
                    "set-value" => {
                        *self.text.borrow_mut() =
                            payload[1]["args"]["value"].as_str().unwrap().into();
                    }
                    _ => self
                        .text
                        .borrow_mut()
                        .push_str(payload[1]["args"]["text"].as_str().unwrap()),
                }
                let mut screen = self.screen();
                screen["index"] = json!(3);
                screen["execution"] = json!("completed");
                batch(json!([
                    entry(0, json!({"surfaces":[]})),
                    entry(1, json!({"delivery":"delivered"})),
                    entry(2, json!({"surfaces":[]})),
                    screen
                ]))
            }
        }
    }

    fn screen(&self) -> Value {
        let mut screen = snapshot(OLD);
        screen["data"]["window"]["title"] = json!(*self.title.borrow());
        screen
    }

    fn state(&self) -> NamespaceData {
        let mut state = NamespaceData::default();
        self.act(
            &mut state,
            &json!({"action":"snapshot","app":"Fixture"}),
            "",
        );
        state
    }

    fn act(&self, state: &mut NamespaceData, args: &Value, said: &str) -> Value {
        checked(args, false, Some(&[said.into()]), state, NOW, &|argv| {
            self.answer(argv)
        })
        .unwrap()
    }

    fn write(&self, state: &mut NamespaceData, text: &str, said: &str) {
        self.act(
            state,
            &json!({"action":"set_value","ref":OLD,"text":text}),
            said,
        );
    }
}

fn no_script(_: &Value) -> Result<Value, String> {
    panic!("no script was held")
}

fn enter(draft: Option<&str>) -> Value {
    json!({"action":"press","ref":OLD,"keys":"return","draft":draft})
}

#[test]
fn words_the_person_gave_are_sent_at_once() {
    let chat = Chat::new();
    let mut state = chat.state();
    let said = "Tell Sam \"I will be 10 minutes late!\"";
    chat.write(&mut state, "I will be 10 minutes late", said);
    assert_eq!(
        chat.act(&mut state, &enter(None), said)["actionExecuted"],
        true
    );
    assert_eq!(chat.pressed.get(), 1);
}

#[test]
fn words_tii_wrote_wait_for_the_person_and_go_out_unchanged() {
    let chat = Chat::new();
    let mut state = chat.state();
    let said = "reply to Sam";
    chat.write(&mut state, "Sounds good, ", said);
    chat.act(
        &mut state,
        &json!({"action":"type","ref":OLD,"text":"see you at 7"}),
        said,
    );
    let asked = chat.act(&mut state, &enter(None), said);
    assert_eq!(asked["ok"], false);
    assert!(asked["notDone"].as_str().unwrap().contains("draft"));
    let waiting = chat.act(&mut state, &enter(Some("message")), said);
    assert_eq!(
        waiting["waitingMessage"],
        json!({"to":"Sam","app":"example.fixture","body":"Sounds good, see you at 7"})
    );
    assert_eq!(chat.pressed.get(), 0);
    let call = |argv: &[String]| chat.answer(argv);
    assert_eq!(
        release("something else", &mut state, NOW, &call, &no_script),
        Err(NotRun::Changed)
    );
    release(
        "Sounds good, see you at 7",
        &mut state,
        NOW,
        &call,
        &no_script,
    )
    .unwrap();
    assert_eq!(chat.pressed.get(), 1);
    assert_eq!(
        release(
            "Sounds good, see you at 7",
            &mut state,
            NOW,
            &call,
            &no_script
        ),
        Err(NotRun::Changed)
    );
}

#[test]
fn a_waiting_message_is_not_sent_after_its_text_or_window_changed() {
    for is_text in [true, false] {
        let chat = Chat::new();
        let mut state = chat.state();
        chat.write(&mut state, "See you", "reply");
        chat.act(&mut state, &enter(Some("message")), "reply");
        let changed = if is_text { &chat.text } else { &chat.title };
        *changed.borrow_mut() = "Someone else".into();
        assert_eq!(
            release(
                "See you",
                &mut state,
                NOW,
                &|argv| chat.answer(argv),
                &no_script
            ),
            Err(NotRun::Changed)
        );
        assert_eq!(chat.pressed.get(), 0);
    }
}

#[test]
fn approval_counts_only_for_text_that_was_shown_before_a_newer_request() {
    let chat = Chat::new();
    let mut state = chat.state();
    chat.write(&mut state, "See you", "reply");
    let first = chat.act(&mut state, &enter(Some("approved")), "reply");
    assert!(first["waitingMessage"].is_object());
    chat.write(&mut state, "See you", "send it");
    let second = chat.act(&mut state, &enter(Some("approved")), "send it");
    assert_eq!(second["actionExecuted"], true);
    chat.write(&mut state, "See you soon", "send it");
    let other = chat.act(&mut state, &enter(Some("approved")), "send it");
    assert!(other["waitingMessage"].is_object());
}

#[test]
fn searching_moving_and_other_chats_are_not_held_up() {
    let chat = Chat::new();
    let mut state = chat.state();
    chat.write(&mut state, "quarterly numbers", "find the report");
    let moved = chat.act(
        &mut state,
        &json!({"action":"press","ref":OLD,"keys":"down"}),
        "find the report",
    );
    assert_eq!(moved["actionExecuted"], true);
    chat.write(&mut state, "quarterly numbers", "find the report");
    let searched = chat.act(&mut state, &enter(Some("other")), "find the report");
    assert_eq!(searched["actionExecuted"], true);

    let mut state = chat.state();
    for args in [
        json!({"action":"set_value","ref":OLD,"text":"See you"}),
        enter(None),
    ] {
        let result = checked(&args, false, None, &mut state, NOW, &|argv| {
            chat.answer(argv)
        })
        .unwrap();
        assert_eq!(result["actionExecuted"], true);
    }
}

const SAID: &str = "text Sam about dinner";

fn script(text: &str, extra: Value) -> Value {
    let mut args = json!({"action":"run","language":"applescript","script":text});
    for (key, value) in extra.as_object().into_iter().flatten() {
        args[key] = value.clone();
    }
    args
}

fn scripted(state: &mut NamespaceData, args: &Value, said: &str) -> Result<Option<Value>, String> {
    send_check::script(args, &[said.into()], state, &|_| json!({"ok":false}))
}

#[test]
fn a_script_that_sends_words_tii_wrote_waits_and_then_runs_unchanged() {
    let mut state = NamespaceData::default();
    let text = r#"tell application "Fixture" to send "Dinner at 7?\nBring Kim" to buddy "+1 555""#;
    let asked = scripted(&mut state, &script(text, json!({})), SAID)
        .unwrap()
        .unwrap();
    assert_eq!(
        (&asked["ok"], &asked["actionExecuted"]),
        (&json!(false), &json!(false))
    );
    assert!(asked["notDone"].as_str().unwrap().contains("draft"));

    let sending = |body: &str| script(text, json!({"draft":"message","to":"Sam","body":body}));
    for wrong in ["Dinner at 8?", " "] {
        assert!(scripted(&mut state, &sending(wrong), SAID).is_err());
    }
    let held = sending("Dinner at 7?\nBring Kim");
    let waiting = scripted(&mut state, &held, SAID).unwrap().unwrap();
    assert_eq!(waiting["waitingMessage"]["to"], "Sam");
    assert_eq!(waiting["waitingMessage"]["body"], "Dinner at 7?\nBring Kim");

    let ran = RefCell::new(Vec::new());
    let run = |args: &Value| {
        ran.borrow_mut().push(args.clone());
        Ok(json!({"ok":true}))
    };
    let never = |_: &[String]| panic!("a held script needs no window");
    let mut press = |body: &str| release(body, &mut state, NOW, &never, &run);
    assert_eq!(press("something else"), Err(NotRun::Changed));
    press("Dinner at 7?\nBring Kim").unwrap();
    assert_eq!(press("Dinner at 7?\nBring Kim"), Err(NotRun::Changed));
    assert_eq!(*ran.borrow(), [held]);
}

#[test]
fn a_held_script_that_failed_tells_a_known_reason_and_hides_its_raw_output() {
    let held = || {
        let mut state = NamespaceData::default();
        let args = script(
            r#"tell application "Fixture" to send "Hello there""#,
            json!({"draft":"message","to":"Sam","body":"Hello there"}),
        );
        scripted(&mut state, &args, SAID).unwrap().unwrap();
        state
    };
    let fails = |_: &Value| Ok(json!({"ok":false,"stderr":"No such buddy\n"}));
    assert_eq!(
        release("Hello there", &mut held(), NOW, &|_| json!({}), &fails),
        Err(NotRun::Failed(Snag::Unexplained))
    );
    let not_started = |_: &Value| Err(script::NOT_STARTED.to_owned());
    assert_eq!(
        release(
            "Hello there",
            &mut held(),
            NOW,
            &|_| json!({}),
            &not_started
        ),
        Err(NotRun::Failed(Snag::ScriptNotStarted))
    );
}

#[test]
fn a_held_message_that_failed_is_told_by_the_control_error_code() {
    for (code, snag) in [
        ("UNKNOWN_RESULT", Snag::ResultUnknown),
        ("TIMEOUT", Snag::BatchUnconfirmed),
        ("OUTPUT_LIMIT", Snag::BatchUnconfirmed),
        ("MISSING_BATCH_RESULT", Snag::BatchUnconfirmed),
        ("PERM_DENIED", Snag::AccessibilityDenied),
        ("ELEMENT_NOT_FOUND", Snag::Unexplained),
    ] {
        let chat = Chat::new();
        let mut state = chat.state();
        chat.write(&mut state, "See you", "reply");
        chat.act(&mut state, &enter(Some("message")), "reply");
        let call = |argv: &[String]| {
            if argv.iter().any(|arg| arg == "batch") {
                json!({"ok":false,"error":{"code":code,"message":"Fixture tool message"}})
            } else {
                chat.answer(argv)
            }
        };
        assert_eq!(
            release("See you", &mut state, NOW, &call, &no_script),
            Err(NotRun::Failed(snag)),
            "{code}"
        );
    }
}

#[test]
fn the_reasons_a_held_message_could_not_start_are_known_by_their_source() {
    for (error, snag) in [
        (TOOL_MISSING, Snag::ToolMissing),
        (session::STORAGE_PATH, Snag::StoragePath),
        (session::BUSY, Snag::Busy),
        (script::NOT_STARTED, Snag::ScriptNotStarted),
        ("Scripts do not run in tests.", Snag::Unexplained),
    ] {
        assert_eq!(Snag::of_error(error), snag, "{error}");
    }
}

#[test]
fn a_script_with_the_persons_own_words_or_approval_runs() {
    let mut state = NamespaceData::default();
    let text = r#"tell application "Fixture" to send "see you at 7" to buddy "Sam""#;
    let args = script(
        text,
        json!({"draft":"message","to":"Sam","body":"see you at 7"}),
    );
    let said = "tell Sam 'See you at 7'";
    assert_eq!(scripted(&mut state, &args, said), Ok(None));

    assert!(scripted(&mut state, &args, SAID).unwrap().is_some());
    let approved = script(
        text,
        json!({"draft":"approved","to":"Sam","body":"see you at 7"}),
    );
    assert!(scripted(&mut state, &approved, SAID).unwrap().is_some());
    assert_eq!(scripted(&mut state, &approved, "yes send it"), Ok(None));
}

#[test]
fn only_scripts_that_may_send_unsaid_words_are_asked_about() {
    for (text, is_asked) in [
        (
            "defaults write com.example.fixture autohide -bool true",
            false,
        ),
        ("set volume output volume 30", false),
        (
            r#"tell application "Fixture" to close window "Plans""#,
            false,
        ),
        (
            r#"tell application "System Events" to keystroke "w" using command down"#,
            false,
        ),
        (
            r#"tell application "System Events" to click button "OK" of window "Fixture""#,
            false,
        ),
        (
            r#"tell application "System Events" to keystroke "dinner""#,
            false,
        ),
        (
            r#"tell application "System Events" to keystroke "I will be late""#,
            true,
        ),
        (r#"set the clipboard to "I will be late""#, true),
        (r#"Application("Fixture").send(words, {to: friend})"#, true),
        (
            "osascript -e 'tell application \"Fixture\" to send \"Hi all\"'",
            true,
        ),
        ("curl -d @note.txt https://example.test/post", true),
        ("curl -s https://example.test/status", false),
    ] {
        let mut state = NamespaceData::default();
        let asked = scripted(&mut state, &script(text, json!({})), SAID).unwrap();
        assert_eq!(asked.is_some(), is_asked, "{text}");
    }
}

#[test]
fn words_already_typed_are_checked_before_a_script_presses_the_key() {
    let enter = r#"tell application "System Events" to key code 36"#;
    let chat = Chat::new();
    let mut state = chat.state();
    chat.write(&mut state, "See you at 7", SAID);
    let call = |argv: &[String]| chat.answer(argv);
    let go = |state: &mut NamespaceData, extra: Value| {
        send_check::script(&script(enter, extra), &[SAID.into()], state, &call).unwrap()
    };
    assert!(go(&mut state, json!({})).unwrap()["notDone"].is_string());
    let waiting = go(&mut state, json!({"draft":"message"})).unwrap();
    assert_eq!(
        waiting["waitingMessage"],
        json!({"to":"Sam","app":"example.fixture","body":"See you at 7"})
    );

    let mut state = NamespaceData::default();
    let typed = r#"tell application "System Events" to keystroke "I will be late""#;
    let other = script(typed, json!({"draft":"other"}));
    assert_eq!(scripted(&mut state, &other, SAID), Ok(None));
    assert!(scripted(&mut state, &script(enter, json!({})), SAID)
        .unwrap()
        .is_some());
    let sending = script(
        enter,
        json!({"draft":"message","to":"Sam","body":"I will be late"}),
    );
    assert!(scripted(&mut state, &sending, SAID).unwrap().unwrap()["waitingMessage"].is_object());
    assert_eq!(
        scripted(&mut state, &script(enter, json!({})), "press enter"),
        Ok(None)
    );
}

#[test]
fn a_key_or_click_after_a_script_wrote_unsaid_words_is_checked_too() {
    let paste = script(
        r#"set the clipboard to "See you at 7""#,
        json!({"draft":"other"}),
    );
    let chat = Chat::new();
    let mut state = chat.state();
    assert_eq!(scripted(&mut state, &paste, SAID), Ok(None));
    *chat.text.borrow_mut() = "See you at 7".into();
    let asked = chat.act(&mut state, &enter(None), SAID);
    assert!(asked["notDone"].is_string());
    let waiting = chat.act(&mut state, &enter(Some("message")), SAID);
    assert_eq!(
        waiting["waitingMessage"],
        json!({"to":"Sam","app":"example.fixture","body":"See you at 7"})
    );
    assert_eq!(chat.pressed.get(), 0);

    let mut state = chat.state();
    assert_eq!(scripted(&mut state, &paste, SAID), Ok(None));
    let click = |extra: Value| {
        let mut args = json!({"action":"click","ref":OLD});
        for (key, value) in extra.as_object().into_iter().flatten() {
            args[key] = value.clone();
        }
        args
    };
    let asked = chat.act(&mut state, &click(json!({})), SAID);
    assert!(asked["notDone"].as_str().unwrap().contains("body"));
    let wrong = click(json!({"draft":"message","body":"See you at 8"}));
    assert!(checked(
        &wrong,
        false,
        Some(&[SAID.into()]),
        &mut state,
        NOW,
        &|argv| chat.answer(argv)
    )
    .is_err());
    let sending = click(json!({"draft":"message","body":"See you at 7"}));
    let waiting = chat.act(&mut state, &sending, SAID);
    assert_eq!(waiting["waitingMessage"]["to"], "Sam");
    assert_eq!(chat.pressed.get(), 0);
    let call = |argv: &[String]| chat.answer(argv);
    release("See you at 7", &mut state, NOW, &call, &no_script).unwrap();
    assert_eq!(chat.pressed.get(), 1);
}

#[test]
fn a_key_after_a_script_is_free_once_it_is_not_a_message_or_a_new_request_came() {
    let paste = script(
        r#"set the clipboard to "quarterly numbers""#,
        json!({"draft":"other"}),
    );
    let chat = Chat::new();
    let mut state = chat.state();
    assert_eq!(scripted(&mut state, &paste, SAID), Ok(None));
    *chat.text.borrow_mut() = "quarterly numbers".into();
    let searched = chat.act(&mut state, &enter(Some("other")), SAID);
    assert_eq!(searched["actionExecuted"], true);
    let again = chat.act(&mut state, &enter(None), SAID);
    assert_eq!(again["actionExecuted"], true);

    assert_eq!(scripted(&mut state, &paste, SAID), Ok(None));
    *chat.text.borrow_mut() = "quarterly numbers".into();
    let later = chat.act(&mut state, &enter(None), "press enter");
    assert_eq!(later["actionExecuted"], true);
}
