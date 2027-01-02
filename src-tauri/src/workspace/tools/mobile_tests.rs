use super::*;
use crate::workspace::model;
use serde_json::{json, Value};
use std::cell::RefCell;

struct FakeMobile {
    human_calls: RefCell<Vec<Value>>,
    agent_calls: RefCell<Vec<(String, String, Value)>>,
    granted_thread: String,
    granted_id: String,
}

impl FakeMobile {
    fn new(thread: &str, id: &str) -> Self {
        Self {
            human_calls: RefCell::new(Vec::new()),
            agent_calls: RefCell::new(Vec::new()),
            granted_thread: thread.to_owned(),
            granted_id: id.to_owned(),
        }
    }
}

impl MobileHost for FakeMobile {
    fn human(&self, _root: &Path, request: Value) -> Result<Value> {
        self.human_calls.borrow_mut().push(request.clone());
        match request["action"].as_str() {
            Some("list") => Ok(json!([{"deviceId": "ios-1", "platform": "ios"}])),
            Some("sessions") => Ok(json!([
                {"id": self.granted_id, "scope": request["scope"], "owner": "agent", "epoch": 2}
            ])),
            _ => Err("Unexpected human action".into()),
        }
    }
    fn agent(&self, _root: &Path, scope: &str, id: &str, request: Value) -> Result<Value> {
        if scope != self.granted_thread || id != self.granted_id {
            return Err(
                "Grant agent control in the simulator panel before controlling this device.".into(),
            );
        }
        self.agent_calls
            .borrow_mut()
            .push((scope.to_owned(), id.to_owned(), request.clone()));
        if request["action"] == "frame" {
            Ok(json!({"src": "data:image/png;base64,AAAA", "frameId": "f1"}))
        } else {
            Ok(json!({"ok": true, "action": request["action"]}))
        }
    }
}

fn setup(org: &str) -> (tempfile::TempDir, rusqlite::Connection, Scope) {
    let dir = tempfile::tempdir().unwrap();
    let db = model::database(dir.path()).unwrap();
    let project = dir.path().join("proj");
    std::fs::create_dir_all(&project).unwrap();
    db.execute(
        "INSERT INTO spaces(id,name,kind,org,path,connected) VALUES('sp','Proj','project',?,?,1)",
        rusqlite::params![org, project.to_string_lossy().as_ref()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title,archived) VALUES('th','sp','Main',0)",
        [],
    )
    .unwrap();
    (
        dir,
        db,
        Scope {
            space: "sp".into(),
            name: "Proj".into(),
            org: org.into(),
            project: true,
        },
    )
}

#[test]
fn status_list_and_frame_work_in_read_only_while_mutations_validate_and_require_write() {
    let (dir, db, scope) = setup("org-a");
    let opts: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let rw = Context {
        db: &db,
        root: dir.path(),
        thread: "th",
        options: &opts,
        notify: &|_| {},
        read_only: false,
    };
    let ro = Context {
        read_only: true,
        ..rw
    };
    let fake = FakeMobile::new("th", "sim-1");

    let list = call_with(&ro, &scope, &json!({"operation": "list"}), &fake).unwrap();
    assert_eq!(list[0]["deviceId"], "ios-1");

    let status = call_with(&ro, &scope, &json!({"operation": "status"}), &fake).unwrap();
    assert_eq!(status[0]["scope"], "th");
    assert!(status.get("panel").is_none());

    let frame = call_with(
        &ro,
        &scope,
        &json!({"operation": "request", "id": "sim-1", "action": "frame"}),
        &fake,
    )
    .unwrap();
    assert_eq!(
        frame["image"],
        json!({"mimeType":"image/png","data":"AAAA"})
    );
    assert!(frame.get("src").is_none());
    assert_eq!(frame["frameId"], "f1");
    assert!(frame.get("panel").is_none());

    let tap_ro = call_with(
        &ro,
        &scope,
        &json!({
            "operation": "request",
            "id": "sim-1",
            "action": "tap",
            "x": 0.5,
            "y": 0.5,
            "epoch": 2,
            "requestId": "req-1"
        }),
        &fake,
    )
    .unwrap_err();
    assert!(tap_ro.contains("read-only"));

    assert!(call_with(
        &rw,
        &scope,
        &json!({
            "operation": "request",
            "id": "sim-1",
            "action": "tap",
            "x": 1.5,
            "y": 0.5,
            "epoch": 2,
            "requestId": "req-2"
        }),
        &fake,
    )
    .is_err());

    assert!(call_with(
        &rw,
        &scope,
        &json!({
            "operation": "request",
            "id": "sim-1",
            "action": "tap",
            "x": 0.5,
            "y": 0.5
        }),
        &fake,
    )
    .is_err());

    let tap_ok = call_with(
        &rw,
        &scope,
        &json!({
            "operation": "request",
            "id": "sim-1",
            "action": "tap",
            "x": 0.25,
            "y": 0.75,
            "epoch": 2,
            "requestId": "req-3"
        }),
        &fake,
    )
    .unwrap();
    assert_eq!(tap_ok["ok"], true);
    assert!(tap_ok.get("panel").is_none());

    let swipe_ok = call_with(
        &rw,
        &scope,
        &json!({
            "operation": "request",
            "id": "sim-1",
            "action": "swipe",
            "x": 0.5,
            "y": 0.8,
            "toX": 0.5,
            "toY": 0.2,
            "epoch": 2,
            "requestId": "req-4"
        }),
        &fake,
    )
    .unwrap();
    assert_eq!(swipe_ok["action"], "swipe");

    let text_ok = call_with(
        &rw,
        &scope,
        &json!({
            "operation": "request",
            "id": "sim-1",
            "action": "text",
            "text": "hello",
            "epoch": 2,
            "requestId": "req-5"
        }),
        &fake,
    )
    .unwrap();
    assert_eq!(text_ok["action"], "text");

    let other = Context {
        thread: "other",
        ..rw
    };
    let cross_thread = call_with(
        &other,
        &scope,
        &json!({"operation": "request", "id": "sim-1", "action": "frame"}),
        &fake,
    )
    .unwrap_err();
    assert!(cross_thread.contains("Grant agent control"));
}
