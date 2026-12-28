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
        "INSERT INTO threads(id,space_id,title,archived) VALUES('th','sp','Main thread',0)",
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
    let (dir, db, _, _) = setup(false, "org-a");
    let thread = model::new_thread(&db, "today", "Overview").unwrap();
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
    let request = json!({"action":"open","org":"org-a","url":"https://example.invalid/"});
    assert_eq!(
        call_with(&ctx, &today_scope, &request, &fake).unwrap()["grouped"],
        true
    );
    assert_eq!(fake.opened.borrow()[0].3.as_deref(), Some("Overview"));
    let receipts = json!({"action":"receipts","org":"org-a"});
    assert_eq!(
        call_with(&ctx, &today_scope, &receipts, &fake).unwrap()["receipts"],
        fake.receipts
    );
    crate::profile::ProfileRoot(dir.path().into())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["org-a"]}}),
        )
        .unwrap();
    assert!(call_with(&ctx, &today_scope, &request, &fake).is_err());
    assert!(call_with(&ctx, &today_scope, &receipts, &fake).is_err());
    assert_eq!(fake.opened.borrow().len(), 1);
}

#[test]
fn open_links_is_dispatched_and_shares_user_defaults_with_settings() {
    let (dir, db, thread, _) = setup(false, "");
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let mut ctx = Context {
        db: &db,
        root: dir.path(),
        thread: &thread,
        options: &options,
        notify: &|_| {},
        read_only: false,
    };
    let open =
        |ctx: &Context, urls: Value| super::super::call(ctx, "open_links", &json!({"urls":urls}));
    assert!(super::super::available().contains(&"open_links"));
    for urls in [
        json!([]),
        json!(vec!["https://example.invalid"; 11]),
        json!(["https://example.invalid", "file:///secret"]),
        json!(["https://user:pw@example.invalid"]),
    ] {
        assert!(open(&ctx, urls)["error"].is_string());
    }
    let urls = json!(["https://example.invalid"]);
    let missing = open(&ctx, urls.clone());
    assert_eq!(missing["opened"], 0);
    assert!(
        missing.get("error").is_none(),
        "bridge drops other fields on error"
    );
    assert_eq!(
        missing["reason"],
        "Connect a Chrome profile first to open links."
    );
    assert_eq!(missing["panelHint"], "open_panel:{panel:\"chrome\"}");
    let code = host::issue(dir.path(), "mint", "Default", host::now()).unwrap();
    host::exchange(
        dir.path(),
        json!({"protocol":1,"action":"pair","code":code}),
        host::now(),
    )
    .unwrap();
    let settings = |args: Value| super::super::call(&ctx, "settings", &args);
    let read = settings(json!({"key":"chrome.links"}));
    assert_eq!(read["profiles"][0]["profileId"], "Default", "{read}");
    assert!(read["defaultProfile"].is_null());
    let write = settings(
        json!({"changes":[{"key":"chrome.links","value":{"scope":"global","org":"mint","profileId":"Default"}}]}),
    );
    assert_eq!(write["defaultProfile"]["org"], "mint", "{write}");
    assert_eq!(
        settings(json!({"key":"chrome.links"}))["defaultProfile"],
        write["defaultProfile"]
    );
    ctx.read_only = true;
    assert!(open(&ctx, urls)["error"]
        .as_str()
        .unwrap()
        .contains("read-only"));
}

#[test]
fn chrome_link_settings_enforce_scope_and_hide_private_profiles() {
    let (dir, db, thread, _) = setup(false, "mint");
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &db,
        root: dir.path(),
        thread: &thread,
        options: &options,
        notify: &|_| {},
        read_only: false,
    };
    for (org, id) in [
        ("mint", "Default"),
        ("mint", "Profile 2"),
        ("rose", "Profile 3"),
    ] {
        let code = host::issue(dir.path(), org, id, host::now()).unwrap();
        host::exchange(
            dir.path(),
            json!({"protocol":1,"action":"pair","code":code}),
            host::now(),
        )
        .unwrap();
    }
    let call = |name: &str, args: Value| super::super::call(&ctx, name, &args);
    let list = call("settings", json!({"key":"chrome.links"}));
    assert_eq!(list["profiles"].as_array().unwrap().len(), 2);
    let denied = call(
        "settings",
        json!({"changes":[{"key":"chrome.links","value":{"org":"rose","profileId":"Profile 3","scope":"organization"}}]}),
    );
    assert!(denied["error"].is_string());
    let choice = call("open_links", json!({"urls":["https://example.invalid/"]}));
    assert_eq!(choice["opened"], 0);
    assert_eq!(choice["profiles"].as_array().unwrap().len(), 2);
    let saved = call(
        "settings",
        json!({"changes":[{"key":"chrome.links","value":{"org":"mint","profileId":"Profile 2","scope":"organization"}}]}),
    );
    assert_eq!(saved["organizations"]["mint"], "Profile 2");
    assert_eq!(
        crate::chrome::links::settings(dir.path(), "", None).unwrap()["organizations"]["mint"],
        "Profile 2"
    );
    let denied = call(
        "open_links",
        json!({"org":"rose","urls":["https://example.invalid/"]}),
    );
    assert!(denied["error"].as_str().unwrap().contains("scoped"));
    crate::profile::ProfileRoot(dir.path().to_owned())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["mint"]}}),
        )
        .unwrap();
    let private = crate::chrome::links::settings(dir.path(), "", None).unwrap();
    assert_eq!(private["profiles"].as_array().unwrap().len(), 1);
    assert!(private["organizations"].get("mint").is_none());
}

#[test]
fn chrome_profile_status_enriches_metadata_and_open_links_routes_profile_id() {
    let (dir, db, thread, scope) = setup(false, "mint");
    crate::profile::ProfileRoot(dir.path().to_owned())
        .write(
            "onboarding",
            &json!({
                "language": "ko",
                "chrome": {
                    "mint": [
                        {"id": "Default", "name": "Personal Main", "account": "m***@gmail.com"},
                        {"id": "Profile 2", "name": "YouTube Sub", "account": "s***@gmail.com"}
                    ]
                }
            }),
        )
        .unwrap();
    for id in ["Default", "Profile 2"] {
        let code = host::issue(dir.path(), "mint", id, host::now()).unwrap();
        host::exchange(
            dir.path(),
            json!({"protocol": 1, "action": "pair", "code": code}),
            host::now(),
        )
        .unwrap();
    }
    host::set_link_default(dir.path(), "organization", "mint", "Default").unwrap();

    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &db,
        root: dir.path(),
        thread: &thread,
        options: &options,
        notify: &|_| {},
        read_only: false,
    };
    let fake = FakeChrome::new();
    let status = call_with(&ctx, &scope, &json!({"action": "status"}), &fake).unwrap();
    let profiles = status["profiles"].as_array().unwrap();
    assert_eq!(profiles.len(), 2);
    assert_eq!(profiles[0]["name"], "Personal Main");
    assert_eq!(profiles[0]["account"], "m***@gmail.com");
    assert_eq!(profiles[0]["isDefault"], true);
    assert_eq!(profiles[1]["name"], "YouTube Sub");
    assert_eq!(profiles[1]["isDefault"], false);

    let res = super::open_links(
        &ctx,
        &scope,
        &json!({"urls": ["https://example.invalid"], "profileId": "Missing"}),
    )
    .unwrap();
    assert_eq!(res["ok"], false);
    assert_eq!(res["opened"], 0);
    assert_eq!(
        res["reason"],
        "No Chrome profile with that ID is connected to this organization. Choose one of the connected profiles.",
        "expected unknown profile guidance in English for the AI, got {res:?}"
    );
}
