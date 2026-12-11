use super::*;
use crate::workspace::model::{self, database};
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
    let profile = tempfile::tempdir().unwrap();
    let folders = vec![tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let mut db = database(profile.path()).unwrap();
    let project = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[0].path(),"org":"personal"}),
    );
    let other = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[1].path(),"org":"company"}),
    );
    let thread = act(
        &mut db,
        json!({"kind":"newThread","space":project["id"],"title":"Orders"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let foreign = act(
        &mut db,
        json!({"kind":"newThread","space":other["id"],"title":"Elsewhere"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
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
               "context":{"organization":"personal","project":project["id"]}}),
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
