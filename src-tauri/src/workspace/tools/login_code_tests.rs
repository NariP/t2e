use super::*;
use crate::workspace::model::{database, decisions};
use std::{fs, path::Path};

fn setup() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    let db = database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,name,kind,org,path,connected) VALUES('sp','Project','project','mint','',1);INSERT INTO threads(id,space_id,title) VALUES('one','sp','First'),('two','sp','Second');").unwrap();
    root
}
fn speak(root: &Path, code: &str) {
    crate::profile::ProfileRoot(root.into())
        .write("onboarding", &json!({"language": code}))
        .unwrap();
}
fn request(db: &Connection, root: &Path, args: Value) -> Value {
    let opts = serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    call(
        &Context {
            db,
            root,
            thread: "one",
            options: &opts,
            notify: &|_| {},
            read_only: false,
        },
        "ask_secret",
        &args,
    )
}
#[test]
fn login_code_rejects_raw_values_before_opening_a_card() {
    let root = setup();
    let db = database(root.path()).unwrap();
    let result = request(
        &db,
        root.path(),
        json!({"service":"Password","kind":"secret","name":"비밀번호","value":"invalid","target":{"kind":"terminal","id":"missing"}}),
    );
    assert_eq!(
        result["error"],
        "Check the input fields and the length of each value."
    );
    assert_eq!(decisions::pending(&db, None, None).unwrap(), json!([]));
}

pub(crate) fn no_secret(dir: &Path, secret: &str) {
    for file in fs::read_dir(dir).unwrap() {
        let file = file.unwrap();
        let kind = file.file_type().unwrap();
        let path = file.path();
        if kind.is_dir() {
            no_secret(&path, secret);
        } else if kind.is_file() {
            let bytes = fs::read(&path).unwrap_or_else(|e| panic!("Cannot scan {path:?}: {e}"));
            assert!(
                !bytes.windows(secret.len()).any(|v| v == secret.as_bytes()),
                "Value retained in {path:?}"
            );
        }
    }
}
fn wait_card(db: &Connection) -> Value {
    crate::test_support::until("an open card", || {
        let rows = decisions::pending(db, None, Some("one")).unwrap();
        (rows[0]["state"] == "pending").then(|| rows[0].clone())
    })
}
#[test]
fn login_code_waits_without_writes_and_answers_once_without_recording_values() {
    let root = setup();
    let db = database(root.path()).unwrap();
    let secret = "7Q4X19";
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        let path = root.path();
        let task = scope.spawn(move || {
            let db = database(path).unwrap();
            let opts =
                serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
            let ctx = Context {
                db: &db,
                root: path,
                thread: "one",
                options: &opts,
                notify: &|_| {},
                read_only: false,
            };
            login_code::wait(
                &ctx,
                "login-code:test-card",
                "Example (문자) 인증번호",
                "https://fixture.test",
                Some(6),
                300,
                move |code| {
                    tx.send(code == Some(secret)).unwrap();
                    true
                },
            )
            .unwrap()
        });
        let card = wait_card(&db);
        let id = card["id"].as_str().unwrap();
        assert_eq!(card["kind"], "loginCode");
        assert!(decisions::answer(&db, "two", id, secret).is_err());
        assert!(decisions::answer(&db, "one", id, "not-valid!").is_err());
        db.execute(
            "UPDATE threads SET title='still working' WHERE id='two'",
            [],
        )
        .unwrap();
        decisions::answer(&db, "one", id, secret).unwrap();
        assert!(decisions::answer(&db, "one", id, secret).is_err());
        assert!(rx.recv().unwrap());
        let result = task.join().unwrap();
        assert_eq!(result, json!({"status":"filled"}));
        assert!(!result.to_string().contains(secret));
    });
    no_secret(root.path(), secret);
}

#[test]
fn login_code_expires_resends_once_and_does_not_survive_restart() {
    let root = setup();
    let db = database(root.path()).unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &db,
        root: root.path(),
        thread: "one",
        options: &opts,
        notify: &|_| {},
        read_only: false,
    };
    let id = "login-code:expired";
    let result = login_code::wait(&ctx, id, "Login", "https://fixture.test", None, 0, |v| {
        assert!(v.is_none());
        false
    })
    .unwrap();
    assert_eq!(result["status"], "expired");
    assert!(decisions::answer(&db, "one", id, "7Q4X19").is_err());
    assert_eq!(
        decisions::pending(&db, None, None).unwrap()[0]["state"],
        "expired"
    );
    decisions::answer(&db, "one", id, "@resend").unwrap();
    assert!(decisions::answer(&db, "one", id, "@resend").is_err());
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM followups WHERE text LIKE '%ask_secret%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
    db.execute("UPDATE thread_decisions SET state='pending',options=json_set(options,'$.code.expiresAt',9999999999999) WHERE id=?",[id]).unwrap();
    crate::workspace::model::recover_after_restart(root.path()).unwrap();
    let card = &decisions::pending(&db, None, None).unwrap()[0];
    assert_eq!(card["state"], "expired");
    assert_eq!(card["options"]["code"]["expiresAt"], 0);
    assert!(card["options"].get("resume").is_none());
    no_secret(root.path(), "7Q4X19");
}

#[test]
fn login_code_cancel_and_changed_target_are_final() {
    for (answer, status) in [("@cancel", "cancelled"), ("7Q4X19", "changed")] {
        let root = setup();
        let db = database(root.path()).unwrap();
        std::thread::scope(|scope| {
            let path = root.path();
            let task = scope.spawn(move || {
                let db = database(path).unwrap();
                let opts =
                    serde_json::from_value(json!({"runner":"codex","model":"","effort":null}))
                        .unwrap();
                let ctx = Context {
                    db: &db,
                    root: path,
                    thread: "one",
                    options: &opts,
                    notify: &|_| {},
                    read_only: false,
                };
                login_code::wait(
                    &ctx,
                    "login-code:cancel",
                    "Login",
                    "https://fixture.test",
                    None,
                    5,
                    |value| {
                        assert_eq!(value.is_none(), answer == "@cancel");
                        false
                    },
                )
                .unwrap()
            });
            let row = wait_card(&db);
            let id = row["id"].as_str().unwrap();
            assert!(decisions::answer(&db, "one", id, "@resend").is_err());
            decisions::answer(&db, "one", id, answer).unwrap();
            assert_eq!(task.join().unwrap(), json!({"status":status}));
            assert_eq!(decisions::pending(&db, None, None).unwrap(), json!([]));
            assert!(decisions::answer(&db, "one", id, answer).is_err());
        });
        no_secret(root.path(), "7Q4X19");
    }
}

#[test]
fn private_fields_preserve_special_characters_and_leave_no_records() {
    for values in [
        vec!["  a$&'?!-9 "],
        vec!["@cancel", "@retry", "@resend"],
        vec!["921725", "8139274"],
        vec!["4111222233334444", "09/39", "823"],
        vec!["872943927182", "4718"],
    ] {
        let root = setup();
        let db = database(root.path()).unwrap();
        let fields: Vec<_> = values
            .iter()
            .enumerate()
            .map(|(i, _)| json!({"name":format!("Requested {i}"),"label":format!("Actual {i}"),"length":null}))
            .collect();
        let id = format!("login-code:{}", uuid::Uuid::new_v4());
        let opts =
            serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
        let notify = |_: Effect<'_>| {
            let card = decisions::pending(&db, None, Some("one")).unwrap();
            if card[0]["state"] == "pending" {
                assert_eq!(card[0]["options"]["code"]["fields"], json!(fields));
                assert!(decisions::answer(&db, "one", &id, "[]").is_err());
                decisions::answer(&db, "one", &id, &json!(values).to_string()).unwrap();
            }
        };
        let ctx = Context {
            db: &db,
            root: root.path(),
            thread: "one",
            options: &opts,
            notify: &notify,
            read_only: false,
        };
        let specs: Vec<_> = fields
            .iter()
            .enumerate()
            .map(|(i, f)| json!({"name":f["name"],"selector":format!("#f{i}")}))
            .collect();
        let request=serde_json::from_value(json!({"service":"Example","name":"Private","kind":"secret","target":{"kind":"chrome","tabId":"one"},"fields":specs})).unwrap();
        let result = login_code::browser(&ctx, "mint", &request, &id, "Example", 5, |mut args| {
            assert_eq!(args["ticket"], id);
            match args["action"].as_str() {
                Some("code_prepare") => {
                    assert_eq!(args["fields"].as_array().unwrap().len(), values.len());
                    Ok(json!({"status":"ready","address":"https://fixture.test","fields":fields}))
                }
                Some("code_fill") => {
                    assert!(args["values"] == json!(values));
                    login_code::wipe(&mut args);
                    assert!(args["values"].as_array().unwrap().iter().all(|v| v == ""));
                    Ok(json!({"status":"filled"}))
                }
                _ => panic!("unexpected browser action"),
            }
        })
        .unwrap();
        assert_eq!(result, json!({"status":"filled"}));
        for value in values {
            assert!(!result.to_string().contains(value));
            if value.len() <= 4 {
                no_secret(root.path(), &json!(value).to_string());
                let saved:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM thread_decisions WHERE instr(answer,?1) OR instr(prompt,?1))",[value],|r|r.get(0)).unwrap();
                assert!(!saved);
            } else {
                no_secret(root.path(), value);
            }
        }
    }
}

#[test]
fn private_fields_retry_expired_secret_without_resending_a_code() {
    let root = setup();
    speak(root.path(), "ko");
    let db = database(root.path()).unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &db,
        root: root.path(),
        thread: "one",
        options: &opts,
        notify: &|_| {},
        read_only: false,
    };
    let id = "login-code:retry";
    let card = json!({"address":"https://fixture.test","kind":"secret","fields":[{"name":"Password","label":"Password"}]});
    let result = login_code::wait_fields(&ctx, id, "Password", card, 0, |input| {
        assert!(input.is_none());
        false
    })
    .unwrap();
    assert_eq!(result["status"], "expired");
    assert!(decisions::answer(&db, "one", id, "@resend").is_err());
    decisions::answer(&db, "one", id, "@retry").unwrap();
    assert!(decisions::answer(&db, "one", id, "@retry").is_err());
    let text: String = db
        .query_row("SELECT text FROM followups", [], |r| r.get(0))
        .unwrap();
    assert!(text.contains("ask_secret") && !text.contains("재전송"));
}

#[test]
fn private_fields_prefer_vault_and_cancel_the_site_ticket() {
    let root = setup();
    let db = database(root.path()).unwrap();
    let vault = Connection::open(root.path().join("vault.sqlite")).unwrap();
    vault.execute_batch("CREATE TABLE browser_logins(id TEXT,org TEXT,origin TEXT,label TEXT);INSERT INTO browser_logins VALUES('test','mint','https://fixture.test','Saved');").unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &db,
        root: root.path(),
        thread: "one",
        options: &opts,
        notify: &|_| panic!("unexpected card"),
        read_only: false,
    };
    let request=serde_json::from_value(json!({"service":"Example","name":"Password","kind":"secret","target":{"kind":"chrome","tabId":"one","selector":"#pass"}})).unwrap();
    let mut actions = Vec::new();
    let result = login_code::browser(
        &ctx,
        "mint",
        &request,
        "login-code:vault",
        "Login",
        5,
        |args| {
            actions.push(args["action"].clone());
            Ok(
                json!({"status":"ready","address":"https://fixture.test","fields":[{"label":"Password","password":true}]}),
            )
        },
    );
    assert!(result.unwrap_err().contains("login_fill"));
    assert_eq!(actions, vec!["code_prepare", "code_cancel"]);
    assert_eq!(decisions::pending(&db, None, None).unwrap(), json!([]));
    let ctx = Context {
        notify: &|_| {},
        ..ctx
    };
    let request = serde_json::from_value(json!({"service":"Example","name":"PIN","kind":"secret","useCard":true,"target":{"kind":"chrome","tabId":"one","selector":"#pin"}})).unwrap();
    let shown = login_code::browser(&ctx, "mint", &request, "login-code:pin", "PIN", 1, |_| {
        Ok(
            json!({"status":"ready","address":"https://fixture.test","fields":[{"label":"PIN","password":true}]}),
        )
    });
    assert_eq!(shown.unwrap()["status"], "expired");
}

#[test]
fn a_bot_conversation_opens_a_card_only_for_a_tab_it_opened() {
    let root = setup();
    let db = database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,name,kind,org,path,connected) VALUES('b','Bot','bot','mint','bot',1);UPDATE threads SET space_id='b' WHERE id='one';").unwrap();
    for target in [
        json!({"kind":"chrome","tabId":"tab"}),
        json!({"kind":"browser","tabId":uuid::Uuid::new_v4()}),
        json!({"kind":"terminal","id":"shell"}),
    ] {
        let result = request(
            &db,
            root.path(),
            json!({"service":"Example","kind":"secret","name":"PIN","target":target}),
        );
        assert!(
            result["error"].as_str().unwrap().contains("bot_run"),
            "{result}"
        );
    }
    assert_eq!(decisions::pending(&db, None, None).unwrap(), json!([]));
}

#[test]
fn a_page_read_hands_over_arguments_that_open_the_card_as_they_are() {
    let root = setup();
    speak(root.path(), "ko");
    let db = database(root.path()).unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &db,
        root: root.path(),
        thread: "one",
        options: &opts,
        notify: &|_| {},
        read_only: false,
    };
    let found = json!({"address":"https://shop.fixture.test","fields":[
        {"kind":"card","label":"Number","selector":"#a","frame":"#pay"},
        {"kind":"card","label":"Number","selector":"#b","frame":"#pay"},
        {"kind":"other","label":"","selector":"#c","length":4}]});
    let target = json!({"kind":"chrome","tabId":"tab","profileId":"p"});
    let advice = login_code::advise(&ctx, "mint", target, &found).unwrap();
    let asked: login_code::Request = serde_json::from_value(advice["askSecret"].clone()).unwrap();
    let mut sent = Vec::new();
    let mut answer = |address: &str, frames: Value| {
        sent.clear();
        login_code::browser(
            &ctx,
            "mint",
            &asked,
            "login-code:framed",
            "Card",
            1,
            |args| {
                sent.push(args);
                Ok(
                    json!({"status":"ready","address":address,"frames":frames,"fields":[
                {"label":"Number","origin":"https://card.fixture.test"},
                {"label":"Number","origin":"https://card.fixture.test"},{"label":"PIN"}]}),
                )
            },
        )
    };
    let outer = "https://shop.fixture.test";
    assert!(answer(outer, json!(["http://card.fixture.test"])).is_err());
    assert!(answer(outer, json!([])).is_err());
    let shown = answer(outer, json!(["https://card.fixture.test"])).unwrap();
    assert_eq!(shown["status"], "expired");
    assert_eq!(sent[0]["fields"][0]["frame"], "#pay");
    assert_eq!(
        sent[0]["fields"][2],
        json!({"name":"입력 3","selector":"#c","length":4})
    );
    let card: String = db
        .query_row("SELECT options FROM thread_decisions", [], |r| r.get(0))
        .unwrap();
    assert!(card.contains("https://card.fixture.test") && card.contains(outer));
    let empty = json!({"address":outer,"fields":[]});
    assert!(login_code::advise(&ctx, "mint", json!({}), &empty).is_none());
}

fn ask_password(path: &Path, id: &str, filled: std::sync::mpsc::Sender<bool>) -> Value {
    let db = database(path).unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &db,
        root: path,
        thread: "one",
        options: &opts,
        notify: &|_| {},
        read_only: false,
    };
    let card = json!({"address":"https://fixture.test","kind":"secret","fields":[{"name":"Password","label":"Password","length":null}]});
    login_code::wait_fields(&ctx, id, "Password", card, 900, move |values| {
        let _ = filled.send(values.is_some());
        values.is_some()
    })
    .unwrap()
}
fn turn_ends(db: &Connection) {
    crate::workspace::transitions::immediate(db, |tx| crate::workspace::bridge::expire(tx, "one"))
        .unwrap();
}
fn queued(db: &Connection) -> Vec<String> {
    let mut rows = db
        .prepare("SELECT text FROM followups WHERE thread_id='one' ORDER BY id")
        .unwrap();
    let texts = rows
        .query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    texts
}
fn parked(db: &Connection) -> i64 {
    db.query_row(
        "SELECT count(*) FROM run_jobs WHERE thread_id='one' AND state='waiting'",
        [],
        |r| r.get(0),
    )
    .unwrap()
}
#[test]
fn a_card_stays_open_after_its_turn_ends_and_restarts_the_conversation_when_it_is_filled() {
    let root = setup();
    let db = database(root.path()).unwrap();
    let secret = "pa ss!w0rd";
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        let path = root.path();
        let task = scope.spawn(move || ask_password(path, "login-code:left-open", tx));
        let card = wait_card(&db);
        let id = card["id"].as_str().unwrap();
        let opts: crate::workspace::Options =
            serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
        crate::jobs::park_conversation_until(
            path,
            "one",
            &crate::jobs::WaitFor::Timer {
                at: crate::jobs::clock() + 900,
            },
            Some(15),
            None,
            &opts,
            "Card",
        )
        .unwrap();
        assert_eq!(parked(&db), 1);
        turn_ends(&db);
        assert_eq!(wait_card(&db)["id"], id);
        assert!(queued(&db).is_empty());
        decisions::answer(&db, "one", id, &json!([secret]).to_string()).unwrap();
        assert!(rx.recv().unwrap());
        assert_eq!(task.join().unwrap(), json!({"status":"filled"}));
    });
    let texts = queued(&db);
    assert_eq!(
        texts,
        ["The private input card was filled. Don't read the values; continue the remaining work on the same screen."]
    );
    assert_eq!(parked(&db), 0);
    assert_eq!(
        decisions::pending(&db, None, Some("one")).unwrap(),
        json!([])
    );
    no_secret(root.path(), secret);
}
#[test]
fn a_card_filled_while_its_turn_still_runs_only_answers_that_turn() {
    let root = setup();
    let db = database(root.path()).unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        let path = root.path();
        let task = scope.spawn(move || ask_password(path, "login-code:live", tx));
        let card = wait_card(&db);
        decisions::answer(
            &db,
            "one",
            card["id"].as_str().unwrap(),
            r#"["pa ss!w0rd"]"#,
        )
        .unwrap();
        assert!(rx.recv().unwrap());
        assert_eq!(task.join().unwrap(), json!({"status":"filled"}));
    });
    assert!(queued(&db).is_empty());
}
#[test]
fn a_stop_or_a_new_run_closes_the_card_a_turn_left_open() {
    type Close = fn(&Path, &Connection);
    let closings: [(&str, Close); 2] = [
        ("stop", |root, _| {
            crate::workspace::cancel::stop_in(root, "one".into()).unwrap();
        }),
        ("new run", |_, db| {
            crate::workspace::transitions::immediate(db, |tx| {
                crate::workspace::bridge::begin(tx, "one")
            })
            .unwrap();
        }),
    ];
    for (name, close) in closings {
        let root = setup();
        let db = database(root.path()).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let path = root.path();
            let task = scope.spawn(move || ask_password(path, "login-code:closed", tx));
            let card = wait_card(&db);
            turn_ends(&db);
            close(path, &db);
            assert!(!rx.recv().unwrap(), "{name}");
            assert_eq!(
                task.join().unwrap(),
                json!({"status":"cancelled"}),
                "{name}"
            );
            let id = card["id"].as_str().unwrap();
            assert!(decisions::answer(&db, "one", id, r#"["pa ss!w0rd"]"#).is_err());
        });
        assert!(queued(&db).is_empty(), "{name}");
        assert_eq!(
            decisions::pending(&db, None, Some("one")).unwrap(),
            json!([]),
            "{name}"
        );
    }
}

const REMEMBERED: &str = r##"{"service":"fixture.test","name":"Password","kind":"secret","ttlSeconds":900,"target":{"kind":"chrome","tabId":"tab","selector":"#password"}}"##;
fn remembered_card() -> Value {
    json!({"address":"https://fixture.test","kind":"secret","fields":[{"name":"Password","label":"Password","length":null}],"again":serde_json::from_str::<Value>(REMEMBERED).unwrap()})
}
fn card_in(path: &Path, id: &str, ttl: u64) -> Value {
    let db = database(path).unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &db,
        root: path,
        thread: "one",
        options: &opts,
        notify: &|_| {},
        read_only: false,
    };
    login_code::wait_fields(&ctx, id, "Password", remembered_card(), ttl, |values| {
        values.is_some()
    })
    .unwrap()
}
fn opens_again(ctx: &Context, args: &Value) -> Value {
    assert_eq!(args, &serde_json::from_str::<Value>(REMEMBERED).unwrap());
    let mut card = remembered_card();
    card["again"] = args.clone();
    login_code::wait_fields(ctx, &again_id(ctx.root), "Password", card, 900, |values| {
        values.is_some()
    })
    .unwrap_or_else(|e| json!({"error":e}))
}
fn again_id(root: &Path) -> String {
    format!(
        "login-code:again-{}",
        root.file_name().unwrap().to_string_lossy()
    )
}
fn field_is_gone(_: &Context, _: &Value) -> Value {
    json!({"error":"gone"})
}
fn wait_queued(db: &Connection) -> Vec<String> {
    crate::test_support::until("a message for the conversation", || {
        Some(queued(db)).filter(|texts| !texts.is_empty())
    })
}
fn wait_closed(db: &Connection, id: &str) {
    crate::test_support::until_true("the card to close", || state_of(db, id) == "cancelled");
}
fn state_of(db: &Connection, id: &str) -> String {
    db.query_row("SELECT state FROM thread_decisions WHERE id=?", [id], |r| {
        r.get(0)
    })
    .unwrap()
}
#[test]
fn retrying_a_closed_secret_card_opens_it_again_on_the_same_field_without_the_agent() {
    let root = setup();
    speak(root.path(), "ko");
    let db = database(root.path()).unwrap();
    assert_eq!(
        card_in(root.path(), "login-code:retried", 0)["status"],
        "expired"
    );
    let shown = &decisions::pending(&db, None, Some("one")).unwrap()[0];
    assert!(shown["options"].get("again").is_none(), "{shown}");
    login_code::open_with(opens_again);
    decisions::answer(&db, "one", "login-code:retried", "@retry").unwrap();
    let again = again_id(root.path());
    assert_eq!(wait_card(&db)["id"], again.as_str());
    assert_eq!(state_of(&db, "login-code:retried"), "denied");
    assert!(queued(&db).is_empty());
    decisions::answer(&db, "one", &again, r#"["pa ss!w0rd"]"#).unwrap();
    let texts = wait_queued(&db);
    assert_eq!(
        texts,
        ["비공개 입력 카드가 채워졌어요. 값은 읽지 말고 같은 화면에서 남은 일을 이어서 진행해 주세요."]
    );
    no_secret(root.path(), "pa ss!w0rd");
}
#[test]
fn a_retry_that_cannot_find_the_field_is_handed_to_the_conversation() {
    let root = setup();
    let db = database(root.path()).unwrap();
    card_in(root.path(), "login-code:gone", 0);
    login_code::open_with(field_is_gone);
    decisions::answer(&db, "one", "login-code:gone", "@retry").unwrap();
    let texts = wait_queued(&db);
    assert_eq!(texts.len(), 1, "{texts:?}");
    assert!(texts[0].contains("ask_secret"), "{texts:?}");
    assert_eq!(
        decisions::pending(&db, None, Some("one")).unwrap(),
        json!([])
    );
}
fn offered(db: &Connection) -> Vec<String> {
    decisions::recent(db, "one")
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .filter(|record| record["code"].is_object())
        .map(|record| record["id"].as_str().unwrap().to_owned())
        .collect()
}
#[test]
fn the_last_closed_secret_card_of_a_conversation_offers_to_open_again_until_it_is_dismissed() {
    let root = setup();
    let db = database(root.path()).unwrap();
    std::thread::scope(|scope| {
        let path = root.path();
        for id in ["login-code:shut-first", "login-code:shut-second"] {
            let task = scope.spawn(move || card_in(path, id, 900));
            assert_eq!(wait_card(&db)["id"], id);
            decisions::answer(&db, "one", id, "@cancel").unwrap();
            assert_eq!(task.join().unwrap()["status"], "cancelled");
        }
    });
    assert_eq!(offered(&db), ["login-code:shut-second"]);
    let records = decisions::recent(&db, "one").unwrap();
    let code = &records[1]["code"];
    assert_eq!(code["address"], "https://fixture.test");
    assert_eq!(code["closed"], true);
    assert_eq!(code["expiresAt"], 0);
    assert!(!records.to_string().contains("#password"), "{records}");
    assert!(decisions::answer(&db, "one", "login-code:shut-second", r#"["pa ss!w0rd"]"#).is_err());
    decisions::answer(&db, "one", "login-code:shut-second", "@cancel").unwrap();
    assert_eq!(state_of(&db, "login-code:shut-second"), "denied");
    assert!(offered(&db).is_empty());
    login_code::open_with(opens_again);
    decisions::answer(&db, "one", "login-code:shut-first", "@retry").unwrap();
    let again = again_id(root.path());
    assert_eq!(wait_card(&db)["id"], again.as_str());
    decisions::answer(&db, "one", &again, "@cancel").unwrap();
    wait_closed(&db, &again);
    assert_eq!(offered(&db), [again]);
}
#[test]
fn a_conversation_opens_the_last_card_of_a_task_it_handed_out_again_and_of_no_other() {
    let root = setup();
    let db = database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,name,kind,org,path,connected) VALUES('b','Bot','bot','mint','bot',1);
         INSERT INTO threads(id,space_id,title) VALUES('chat','b','Bot chat'),('other','b','Other chat');
         INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES('r1','chat','one','Check the preview');",
    )
    .unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let ask = |thread: &str, args: Value| {
        call(
            &Context {
                db: &db,
                root: root.path(),
                thread,
                options: &opts,
                notify: &|_| {},
                read_only: false,
            },
            "ask_secret",
            &args,
        )
    };
    assert!(ask("chat", json!({"again":"one"}))["error"].is_string());
    card_in(root.path(), "login-code:handed", 0);
    login_code::open_with(opens_again);
    let refused = ask("other", json!({"again":"one"}));
    assert!(refused["error"].is_string(), "{refused}");
    let mixed = ask("chat", json!({"again":"one","service":"x"}));
    assert!(mixed["error"].is_string(), "{mixed}");
    assert_eq!(state_of(&db, "login-code:handed"), "expired");
    let reply = ask("chat", json!({"again":"one"}));
    assert_eq!(reply["status"], "reopened", "{reply}");
    let again = again_id(root.path());
    assert_eq!(wait_card(&db)["id"], again.as_str());
    assert_eq!(ask("chat", json!({"again":"one"}))["status"], "open");
    assert!(queued(&db).is_empty());
    decisions::answer(&db, "one", &again, "@cancel").unwrap();
    login_code::open_with(field_is_gone);
    wait_closed(&db, &again);
    let reply = ask("chat", json!({"again":"one"}));
    assert_eq!(reply["status"], "handed", "{reply}");
    assert!(wait_queued(&db)[0].contains("ask_secret"));
}

#[test]
fn card_answers_follow_ups_and_suggested_names_follow_the_display_language() {
    let cases = [
        (
            "en",
            "This input request expired or its field changed. Request it again.",
            "Request the verification code to be sent again once, then open a new verification code card with ask_secret. Do not approve payments or transfers.",
            "Verification code",
            "Input 1",
        ),
        (
            "ko",
            "입력 요청이 만료되었거나 입력칸이 바뀌었어요. 새로 요청해 주세요.",
            "인증번호 재전송을 한 번 요청한 뒤 ask_secret으로 새 인증번호 카드를 열어 주세요. 결제나 송금은 승인하지 않습니다.",
            "인증번호",
            "입력 1",
        ),
    ];
    for (code, unavailable, resend, name, field) in cases {
        let root = setup();
        speak(root.path(), code);
        let db = database(root.path()).unwrap();
        let opts =
            serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
        let ctx = Context {
            db: &db,
            root: root.path(),
            thread: "one",
            options: &opts,
            notify: &|_| {},
            read_only: false,
        };
        let id = "login-code:language";
        login_code::wait(&ctx, id, "Login", "https://fixture.test", None, 0, |_| {
            false
        })
        .unwrap();
        assert_eq!(
            decisions::answer(&db, "one", id, "7Q4X19").unwrap_err(),
            unavailable
        );
        decisions::answer(&db, "one", id, "@resend").unwrap();
        assert_eq!(queued(&db), [resend]);
        let found = json!({"address":"https://shop.fixture.test","fields":[
            {"kind":"code","label":"","selector":"#code","length":6}]});
        let advice = login_code::advise(&ctx, "mint", json!({}), &found).unwrap();
        assert_eq!(advice["askSecret"]["name"], name);
        assert_eq!(advice["askSecret"]["fields"][0]["name"], field);
    }
}
