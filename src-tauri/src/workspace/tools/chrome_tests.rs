use super::*;
use crate::workspace::model;
use serde_json::{json, Value};
use std::cell::RefCell;

type OpenedCall = (String, Option<String>, String, Option<String>);

struct FakeChrome {
    opened: RefCell<Vec<OpenedCall>>,
    revoked: RefCell<Vec<(String, String)>>,
    receipts: Value,
}

impl FakeChrome {
    fn new() -> Self {
        Self {
            opened: RefCell::new(Vec::new()),
            revoked: RefCell::new(Vec::new()),
            receipts: json!([{"origin": "https://example.invalid", "state": "dispatched"}]),
        }
    }
}

impl ChromeHost for FakeChrome {
    fn profiles(&self, root: &Path, org: &str) -> Result<Vec<Value>> {
        host::profiles(root, org, host::now())
    }
    fn status(&self, root: &Path, org: &str, profile: &str) -> Result<String> {
        host::status(root, org, profile, host::now())
    }
    fn last_origin(&self, root: &Path, org: &str, profile: &str) -> Result<Option<String>> {
        host::last_origin(root, org, profile)
    }
    fn receipts(&self, _root: &Path, _org: &str, _group: &str) -> Result<Vec<Value>> {
        Ok(self.receipts.as_array().cloned().unwrap_or_default())
    }
    fn open_in_group(
        &self,
        _root: &Path,
        org: &str,
        profile: Option<&str>,
        url: &str,
        group: Option<(&str, &str)>,
    ) -> Result<()> {
        self.opened.borrow_mut().push((
            org.to_owned(),
            profile.map(str::to_owned),
            url.to_owned(),
            group.map(|(_, title)| title.to_owned()),
        ));
        Ok(())
    }
    fn revoke(&self, root: &Path, org: &str, profile: &str) -> Result<()> {
        self.revoked
            .borrow_mut()
            .push((org.to_owned(), profile.to_owned()));
        host::revoke(root, org, profile)
    }
}

fn setup(read_only: bool, org: &str) -> (tempfile::TempDir, rusqlite::Connection, String, Scope) {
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
        "INSERT INTO threads(id,space,title,archived) VALUES('th','sp','Main thread',0)",
        [],
    )
    .unwrap();
    let scope = Scope {
        space: "sp".into(),
        name: "Proj".into(),
        org: org.into(),
        project: true,
    };
    let _ = read_only;
    (dir, db, "th".into(), scope)
}

#[test]
fn status_lists_org_profiles_and_handles_waiting_paired_and_disconnected() {
    let (dir, db, thread, scope) = setup(false, "org-a");
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let opts = options;
    let ctx = Context {
        db: &db,
        root: dir.path(),
        thread: &thread,
        options: &opts,
        notify: &|_| {},
        read_only: true,
    };
    let fake = FakeChrome::new();

    let empty = call_with(&ctx, &scope, &json!({}), &fake).unwrap();
    assert_eq!(empty["connected"], false);
    assert_eq!(empty["profiles"].as_array().unwrap().len(), 0);

    let now = host::now();
    let code = host::issue(dir.path(), "org-a", "prof-1", now).unwrap();
    let waiting = call_with(&ctx, &scope, &json!({"profileId": "prof-1"}), &fake).unwrap();
    assert_eq!(waiting["status"], "waiting");

    let paired = host::exchange(
        dir.path(),
        json!({"protocol": 1, "action": "pair", "code": code}),
        now,
    )
    .unwrap();
    host::exchange(
        dir.path(),
        json!({
            "protocol": 1,
            "action": "shareTab",
            "token": paired["token"],
            "origin": "https://example.invalid"
        }),
        now,
    )
    .unwrap();

    let all = call_with(&ctx, &scope, &json!({"action": "status"}), &fake).unwrap();
    assert_eq!(all["connected"], true);
    let list = all["profiles"].as_array().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["profileId"], "prof-1");
    assert_eq!(list[0]["status"], "paired");
    assert_eq!(list[0]["lastOrigin"], "https://example.invalid");

    let other_scope = Scope {
        space: "sp".into(),
        name: "Proj".into(),
        org: "org-b".into(),
        project: true,
    };
    let other = call_with(&ctx, &other_scope, &json!({}), &fake).unwrap();
    assert_eq!(other["connected"], false);
    assert_eq!(other["profiles"].as_array().unwrap().len(), 0);
}

#[test]
fn open_receipts_and_revoke_enforce_url_validation_and_read_only() {
    let (dir, db, thread, scope) = setup(false, "org-a");
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let opts = options;
    let ro_ctx = Context {
        db: &db,
        root: dir.path(),
        thread: &thread,
        options: &opts,
        notify: &|_| {},
        read_only: true,
    };
    let rw_ctx = Context {
        read_only: false,
        ..ro_ctx
    };
    let fake = FakeChrome::new();

    let err_open = call_with(
        &ro_ctx,
        &scope,
        &json!({"action": "open", "url": "https://example.invalid"}),
        &fake,
    )
    .unwrap_err();
    assert!(err_open.contains("read-only"));

    let err_revoke = call_with(
        &ro_ctx,
        &scope,
        &json!({"action": "revoke", "profileId": "prof-1"}),
        &fake,
    )
    .unwrap_err();
    assert!(err_revoke.contains("read-only"));

    let receipts = call_with(&ro_ctx, &scope, &json!({"action": "receipts"}), &fake).unwrap();
    assert_eq!(receipts["receipts"].as_array().unwrap().len(), 1);

    assert!(call_with(
        &rw_ctx,
        &scope,
        &json!({"action": "open", "url": "http://127.0.0.1:1431/bad"}),
        &fake,
    )
    .is_err());

    let opened = call_with(
        &rw_ctx,
        &scope,
        &json!({"action": "open", "url": "https://example.invalid/work", "profileId": "prof-1"}),
        &fake,
    )
    .unwrap();
    assert_eq!(opened["ok"], true);
    assert_eq!(opened["grouped"], true);
    assert_eq!(fake.opened.borrow().len(), 1);
    assert_eq!(fake.opened.borrow()[0].3.as_deref(), Some("Main thread"));

    let now = host::now();
    let code = host::issue(dir.path(), "org-a", "prof-1", now).unwrap();
    host::exchange(
        dir.path(),
        json!({"protocol": 1, "action": "pair", "code": code}),
        now,
    )
    .unwrap();
    let revoked = call_with(
        &rw_ctx,
        &scope,
        &json!({"action": "revoke", "profileId": "prof-1"}),
        &fake,
    )
    .unwrap();
    assert_eq!(revoked["revoked"], true);
    assert_eq!(
        call_with(&ro_ctx, &scope, &json!({"profileId": "prof-1"}), &fake).unwrap()["status"],
        "disconnected"
    );
}

#[test]
fn today_conversation_requires_org_for_chrome_profile() {
    let (dir, db, thread, _) = setup(false, "org-a");
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let opts = options;
    let ctx = Context {
        db: &db,
        root: dir.path(),
        thread: &thread,
        options: &opts,
        notify: &|_| {},
        read_only: false,
    };
    let today_scope = Scope {
        space: "today".into(),
        name: "Today".into(),
        org: String::new(),
        project: false,
    };
    let fake = FakeChrome::new();
    let err = call_with(&ctx, &today_scope, &json!({}), &fake).unwrap_err();
    assert!(err.contains("org"));
}
