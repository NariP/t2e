use super::*;
use crate::workspace::model::{database, decisions};
use std::{fs, path::Path};

fn setup() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    let db = database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,name,kind,org,path,connected) VALUES('sp','Project','project','mint','',1);INSERT INTO threads(id,space_id,title) VALUES('one','sp','First'),('two','sp','Second');").unwrap();
    root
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
    assert!(
        result["error"].as_str().unwrap().contains("입력"),
        "{result}"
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
    for _ in 0..300 {
        let rows = decisions::pending(db, None, Some("one")).unwrap();
        if rows[0]["state"] == "pending" {
            return rows[0].clone();
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    panic!("login card missing")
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
    assert_eq!(texts.len(), 1, "{texts:?}");
    assert!(texts[0].contains("채워"), "{texts:?}");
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
    let closings: [(&str, fn(&Path, &Connection)); 2] = [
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
