use super::*;
use crate::test_support::{conversation, folders, profile_database, project as create_project};
use crate::workspace::model;
use rusqlite::Connection;
use std::cell::RefCell;

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    thread: String,
    foreign: String,
    connector: String,
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    let folders = folders(2);
    let project = create_project(&mut db, folders[0].path(), "personal");
    let other = create_project(&mut db, folders[1].path(), "company");
    let thread = conversation(&mut db, &project, "Orders");
    let foreign = conversation(&mut db, &other, "Elsewhere");
    let manifest = json!({
        "schemaVersion":1,"packageId":"orders","name":"Orders","version":"1.0.0","kind":"connector",
        "baseUrl":"https://orders.example.invalid",
        "actions":[
            {"id":"list","title":"List orders","operation":"read","path":"/orders",
             "inputs":[{"name":"limit","in":"query","type":"integer","min":1,"max":50,"default":10}]},
            {"id":"add","title":"Add order","operation":"create","path":"/orders"}
        ]
    });
    let created = crate::artifacts::handle(
        profile.path(),
        json!({"op":"create","requestId":uuid::Uuid::new_v4(),"bundle":{"manifest":manifest},
               "context":{"organization":"personal","project":project}}),
    )
    .unwrap();
    Fixture {
        profile,
        _folders: folders,
        db,
        thread,
        foreign,
        connector: created["id"].as_str().unwrap().to_owned(),
    }
}

fn run(
    f: &Fixture,
    thread: &str,
    args: Value,
    read_only: bool,
    sent: &RefCell<Vec<String>>,
) -> Result<Value> {
    let root = crate::profile::ProfileRoot(f.profile.path().to_path_buf());
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread,
        options: &options,
        notify: &|_| {},
        read_only,
    };
    let scope = super::super::scope(&f.db, thread)?;
    call_with(&ctx, &scope, &args, &mut |c| {
        crate::artifacts::run_with_transport(&root, c, |plan| {
            sent.borrow_mut()
                .push(format!("{} {}", plan.method, plan.url));
            Ok(json!({"ok":true}))
        })
    })
}

#[test]
fn connector_lists_this_organizations_connectors_and_runs_a_read_action_directly() {
    let f = fixture();
    let sent = RefCell::new(vec![]);
    let listed = run(&f, &f.thread, json!({}), false, &sent).unwrap();
    let connectors = listed["connectors"].as_array().unwrap();
    assert_eq!(connectors.len(), 1);
    assert_eq!(connectors[0]["connectorId"], f.connector.as_str());
    assert_eq!(connectors[0]["actions"][0]["operation"], "read");
    assert_eq!(connectors[0]["actions"][1]["operation"], "create");
    assert_eq!(connectors[0]["actions"][0]["inputs"][0]["name"], "limit");
    let elsewhere = run(&f, &f.foreign, json!({}), false, &sent).unwrap();
    assert_eq!(elsewhere["connectors"], json!([]));
    assert!(run(
        &f,
        &f.foreign,
        json!({"connectorId":f.connector,"action":"list"}),
        false,
        &sent
    )
    .is_err());
    let read = run(
        &f,
        &f.thread,
        json!({"connectorId":f.connector,"action":"list","input":{"limit":5}}),
        false,
        &sent,
    )
    .unwrap();
    assert_eq!(read["result"], json!({"ok":true}));
    assert_eq!(
        *sent.borrow(),
        ["GET https://orders.example.invalid/orders?limit=5"]
    );
}

#[test]
fn a_create_action_waits_for_approval_and_runs_once_with_its_token() {
    let f = fixture();
    let sent = RefCell::new(vec![]);
    let args = json!({"connectorId":f.connector,"action":"add","input":{"item":"tea"}});
    let asked = run(&f, &f.thread, args.clone(), false, &sent).unwrap();
    let approval = &asked["approvalRequired"];
    assert_eq!(approval["title"], "Orders · Add order");
    assert_eq!(approval["operation"], "create");
    assert!(approval["details"].as_str().unwrap().contains("tea"));
    assert_eq!(
        approval["details"],
        "분류: create\nInput: {\"item\":\"tea\"}"
    );
    assert!(sent.borrow().is_empty());
    let token = approval["token"].as_str().unwrap().to_owned();
    let mut changed = args.clone();
    changed["input"] = json!({"item":"coffee"});
    changed["confirmToken"] = json!(token);
    assert!(run(&f, &f.thread, changed, false, &sent).is_err());
    assert!(sent.borrow().is_empty());
    let asked = run(&f, &f.thread, args.clone(), false, &sent).unwrap();
    let token = asked["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut approved = args.clone();
    approved["confirmToken"] = json!(token);
    let done = run(&f, &f.thread, approved.clone(), false, &sent).unwrap();
    assert_eq!(done["result"], json!({"ok":true}));
    assert_eq!(
        *sent.borrow(),
        ["POST https://orders.example.invalid/orders"]
    );
    assert!(run(&f, &f.thread, approved, false, &sent).is_err());
    assert_eq!(sent.borrow().len(), 1);
}

#[test]
fn a_read_only_conversation_cannot_run_a_create_action() {
    let f = fixture();
    let sent = RefCell::new(vec![]);
    let refused = run(
        &f,
        &f.thread,
        json!({"connectorId":f.connector,"action":"add","input":{"item":"tea"}}),
        true,
        &sent,
    );
    assert!(refused.unwrap_err().contains("read-only"));
    assert!(sent.borrow().is_empty());
}

fn today(f: &mut Fixture) -> (String, String) {
    let thread = act(
        &mut f.db,
        json!({"kind":"newThread","space":"today","title":"All"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let manifest = json!({
        "schemaVersion":1,"packageId":"desk","name":"Desk","version":"1.0.0","kind":"connector",
        "baseUrl":"https://desk.example.invalid",
        "actions":[{"id":"list","title":"List tickets","operation":"read","path":"/tickets"}]
    });
    let created = crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"create","requestId":uuid::Uuid::new_v4(),"bundle":{"manifest":manifest},
               "context":{"organization":"company"}}),
    )
    .unwrap();
    (thread, created["id"].as_str().unwrap().to_owned())
}

fn profile(f: &Fixture, section: &str, value: Value) {
    crate::profile::ProfileRoot(f.profile.path().to_path_buf())
        .write(section, &value)
        .unwrap();
}

fn settings(connector: &str, key: Option<&str>, defaults: Value, accounts: &[&str]) -> Value {
    json!({
        "organizations":[{"id":"personal","name":"Personal"},{"id":"company","name":"Company"},{"id":"vault","name":"Vault"}],
        "accounts": accounts.iter().map(|id| json!({"id":id,"label":format!("Label {id}"),"scope":["company"],"service":"desk","secretRef":format!("ref-{id}")})).collect::<Vec<_>>(),
        "defaults": defaults,
        "connectorBindings":[{"connectorId":connector,"organization":"company","origin":"https://desk.example.invalid","service":"desk","keyId":key}]
    })
}

fn run_with_accounts(
    f: &Fixture,
    thread: &str,
    args: Value,
    sent: &RefCell<Vec<String>>,
) -> Result<Value> {
    let root = crate::profile::ProfileRoot(f.profile.path().to_path_buf());
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread,
        options: &options,
        notify: &|_| {},
        read_only: false,
    };
    let scope = super::super::scope(&f.db, thread)?;
    call_with(&ctx, &scope, &args, &mut |c| {
        crate::artifacts::run_with_transport(&root, c, |plan| {
            let settings = root.read("organizations").unwrap().unwrap_or(json!({}));
            let reference = crate::organizations::connector::authorize_reference(
                &settings,
                &plan.organization,
                &plan.connector_id,
                &plan.url,
                plan.account.as_deref(),
                plan.requires_auth,
            )?;
            sent.borrow_mut().push(format!(
                "{} {} {}",
                plan.method,
                plan.url,
                reference.unwrap_or_default()
            ));
            Ok(json!({"ok":true}))
        })
    })
}

#[test]
fn an_all_organizations_today_chat_asks_which_visible_organization_before_any_call() {
    let mut f = fixture();
    let (thread, desk) = today(&mut f);
    profile(
        &f,
        "organizations",
        json!({"organizations":[{"id":"personal","name":"Personal"},{"id":"company","name":"Company"},{"id":"vault","name":"Vault"}]}),
    );
    profile(
        &f,
        "preferences",
        json!({"privacy":{"enabled":true,"organizations":["vault"],"bots":[]}}),
    );
    let sent = RefCell::new(vec![]);
    let args = json!({"connectorId":desk,"action":"list"});
    let asked = run(&f, &thread, args.clone(), false, &sent).unwrap();
    let question = &asked["questionRequired"];
    assert_eq!(question["field"], "org");
    assert_eq!(
        question["question"],
        "Which organization's connector should be used?"
    );
    crate::language::pretend_system_language(crate::language::Language::Korean);
    let korean = run(&f, &thread, args.clone(), false, &sent).unwrap();
    assert_eq!(
        korean["questionRequired"]["question"],
        "어느 조직의 커넥터를 쓸까요?"
    );
    crate::language::pretend_system_language(crate::language::Language::English);
    assert_eq!(
        question["choices"],
        json!([{"label":"Personal","value":"personal"},{"label":"Company","value":"company"}])
    );
    assert!(sent.borrow().is_empty());
    let listed = run(&f, &thread, json!({}), false, &sent).unwrap();
    assert!(listed["questionRequired"].is_object());
    let mut answered = args.clone();
    answered["org"] = json!("company");
    let done = run(&f, &thread, answered, false, &sent).unwrap();
    assert_eq!(done["result"], json!({"ok":true}));
    assert_eq!(*sent.borrow(), ["GET https://desk.example.invalid/tickets"]);
}

#[test]
fn an_unnamed_account_follows_the_binding_then_the_default_then_the_only_candidate() {
    let mut f = fixture();
    let (_, desk) = today(&mut f);
    let args = json!({"connectorId":desk,"action":"list","org":"company"});
    let thread = act(
        &mut f.db,
        json!({"kind":"newThread","space":"today","title":"Another"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let cases = [
        (Some("a2"), json!([]), vec!["a1", "a2"], "ref-a2"),
        (
            None,
            json!([{"org":"company","service":"desk","account":"a1"}]),
            vec!["a1", "a2"],
            "ref-a1",
        ),
        (None, json!([]), vec!["a3"], "ref-a3"),
    ];
    for (key, defaults, accounts, expected) in cases {
        profile(
            &f,
            "organizations",
            settings(&desk, key, defaults, &accounts),
        );
        let sent = RefCell::new(vec![]);
        let done = run_with_accounts(&f, &thread, args.clone(), &sent).unwrap();
        assert_eq!(done["result"], json!({"ok":true}), "{expected}");
        assert_eq!(
            *sent.borrow(),
            [format!(
                "GET https://desk.example.invalid/tickets {expected}"
            )]
        );
    }
}

#[test]
fn an_account_that_cannot_be_chosen_returns_the_candidates_without_any_call() {
    let mut f = fixture();
    let (thread, desk) = today(&mut f);
    profile(
        &f,
        "organizations",
        settings(&desk, None, json!([]), &["a1", "a2"]),
    );
    let sent = RefCell::new(vec![]);
    let refused = run_with_accounts(
        &f,
        &thread,
        json!({"connectorId":desk,"action":"list","org":"company"}),
        &sent,
    )
    .unwrap();
    assert!(refused["error"].as_str().unwrap().contains("account"));
    assert_eq!(
        refused["accounts"],
        json!([{"id":"a1","label":"Label a1"},{"id":"a2","label":"Label a2"}])
    );
    assert!(sent.borrow().is_empty());
    let listed = run_with_accounts(&f, &thread, json!({"org":"company"}), &sent).unwrap();
    let entry = &listed["connectors"][0];
    assert_eq!(entry["account"], Value::Null);
    assert_eq!(entry["accounts"], refused["accounts"]);
    assert!(!listed.to_string().contains("ref-"));
    profile(
        &f,
        "organizations",
        settings(&desk, Some("a2"), json!([]), &["a1", "a2"]),
    );
    let listed = run_with_accounts(&f, &thread, json!({"org":"company"}), &sent).unwrap();
    assert_eq!(
        listed["connectors"][0]["account"],
        json!({"id":"a2","label":"Label a2"})
    );
    assert!(!listed.to_string().contains("ref-"));
}

#[test]
fn google_calendar_crud_uses_connector_approval_path() {
    let mut f = fixture();
    let manifest = json!({
        "schemaVersion":1,"packageId":"google-calendar","name":"Google Calendar","version":"1.0.0",
        "kind":"connector","provider":"googleCalendar","baseUrl":"https://www.googleapis.com","requiresAuth":true,
        "actions":[
            {"id":"list","title":"List events","operation":"read","path":"/calendar/v3/calendars"},
            {"id":"create","title":"Create event","operation":"create","path":"/calendar/v3/calendars"},
            {"id":"update","title":"Update event","operation":"update","path":"/calendar/v3/calendars"},
            {"id":"delete","title":"Delete event","operation":"delete","path":"/calendar/v3/calendars"}
        ]
    });
    let cal_id = crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"create","requestId":uuid::Uuid::new_v4(),"bundle":{"manifest":manifest},
               "context":{"organization":"personal","project":Value::Null}}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (thread, _) = today(&mut f);
    profile(
        &f,
        "organizations",
        json!({"organizations":[{"id":"personal","name":"Personal"}]}),
    );
    let sent = RefCell::new(vec![]);
    let invoke = |args: Value| {
        let root = crate::profile::ProfileRoot(f.profile.path().to_path_buf());
        let options: crate::workspace::Options =
            serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
        let ctx = Context {
            db: &f.db,
            root: f.profile.path(),
            thread: &thread,
            options: &options,
            notify: &|_| {},
            read_only: false,
        };
        let scope = super::super::scope(&f.db, &thread).unwrap();
        call_with(&ctx, &scope, &args, &mut |c| {
            crate::artifacts::run_with_transport(&root, c, |plan| {
                sent.borrow_mut()
                    .push(format!("{} {}", plan.method, plan.url));
                if plan.method == "GET" {
                    Ok(json!({"items": []}))
                } else {
                    Ok(json!({"id": "evt-1", "etag": "\"v2\"", "summary": "Sync"}))
                }
            })
        })
    };
    let read = invoke(json!({
        "connectorId": cal_id,
        "action": "list",
        "org": "personal",
        "input": {"calendarId":"primary","timeMin":"2026-12-11T00:00:00Z","timeMax":"2026-12-12T00:00:00Z"}
    }))
    .unwrap();
    assert_eq!(read["result"]["events"], json!([]));
    assert_eq!(sent.borrow().len(), 1);
    for (act_id, input) in [
        (
            "create",
            json!({"calendarId":"primary","summary":"Sync","start":"2026-12-11","end":"2026-12-12"}),
        ),
        (
            "update",
            json!({"calendarId":"primary","eventId":"evt-1","etag":"\"v1\"","summary":"Sync 2"}),
        ),
        (
            "delete",
            json!({"calendarId":"primary","eventId":"evt-1","etag":"\"v1\""}),
        ),
    ] {
        let before = sent.borrow().len();
        let asked =
            invoke(json!({"connectorId":cal_id,"action":act_id,"org":"personal","input":input}))
                .unwrap();
        assert_eq!(sent.borrow().len(), before);
        let token = asked["approvalRequired"]["token"]
            .as_str()
            .unwrap()
            .to_owned();
        let done = invoke(json!({
            "connectorId": cal_id,
            "action": act_id,
            "org": "personal",
            "input": input,
            "confirmToken": token
        }))
        .unwrap();
        assert!(done["result"].is_object());
        assert_eq!(sent.borrow().len(), before + 1);
    }
}
