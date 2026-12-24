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
        release("something else", &mut state, NOW, &call),
        Err(Unsent::Changed)
    );
    release("Sounds good, see you at 7", &mut state, NOW, &call).unwrap();
    assert_eq!(chat.pressed.get(), 1);
    assert_eq!(
        release("Sounds good, see you at 7", &mut state, NOW, &call),
        Err(Unsent::Changed)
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
            release("See you", &mut state, NOW, &|argv| chat.answer(argv)),
            Err(Unsent::Changed)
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
