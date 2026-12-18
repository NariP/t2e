use super::*;
use crate::workspace::model;
use serde_json::{json, Value};
use std::cell::RefCell;

struct FakeBrowser {
    tabs: RefCell<Vec<(String, Uuid, String, bool)>>,
    pages: RefCell<Vec<(String, Uuid, String, String)>>,
    filled_logins: RefCell<Vec<(String, Uuid, Uuid, String)>>,
}

impl FakeBrowser {
    fn new() -> Self {
        Self {
            tabs: RefCell::new(Vec::new()),
            pages: RefCell::new(Vec::new()),
            filled_logins: RefCell::new(Vec::new()),
        }
    }
}

impl BrowserHost for FakeBrowser {
    fn list(&self, org: &str) -> Result<Vec<Value>> {
        Ok(self
            .tabs
            .borrow()
            .iter()
            .filter(|(o, _, _, _)| o == org)
            .map(|(_, id, url, _)| json!({"tabId": id.to_string(), "url": url}))
            .collect())
    }
    fn apply(&self, request: Request) -> Result<()> {
        let mut tabs = self.tabs.borrow_mut();
        match request {
            Request::Show {
                org,
                tab,
                url,
                hidden,
                ..
            } => {
                if let Some(item) = tabs
                    .iter_mut()
                    .find(|(o, id, _, _)| o == &org && *id == tab)
                {
                    item.2 = url;
                    item.3 = !hidden;
                } else {
                    tabs.push((org, tab, url, !hidden));
                }
            }
            Request::Navigate { org, tab, url } => {
                let item = tabs
                    .iter_mut()
                    .find(|(o, id, _, _)| o == &org && *id == tab)
                    .ok_or("This tab is closed")?;
                item.2 = url;
            }
            Request::Close { org, tab } => {
                tabs.retain(|(o, id, _, _)| !(o == &org && *id == tab));
            }
            Request::Back { org, tab }
            | Request::Forward { org, tab }
            | Request::Reload { org, tab }
            | Request::Sound { org, tab, .. } => {
                if !tabs.iter().any(|(o, id, _, _)| o == &org && *id == tab) {
                    return Err("This tab is closed".into());
                }
            }
            Request::Hide => {}
        }
        Ok(())
    }
    fn page(&self, org: &str, tab: Uuid, url: &str, action: PageAction) -> Result<Value> {
        let label = match &action {
            PageAction::Inspect {} => "inspect",
            PageAction::Link { .. } => "link",
            PageAction::Button { .. } => "button",
            PageAction::Scroll { .. } => "scroll",
            PageAction::Search { .. } => "search",
            PageAction::Receipts {} => "receipts",
        };
        self.pages
            .borrow_mut()
            .push((org.to_owned(), tab, url.to_owned(), label.to_owned()));
        Ok(json!({
            "ok": true,
            "started": 42.0,
            "title": "Demo Page",
            "url": url,
            "kind": label,
        }))
    }
    fn autofill_preview(&self, _org: &str, tab: Uuid) -> Result<Value> {
        Ok(json!({
            "tabId": tab.to_string(),
            "url": "https://example.invalid/contact",
            "ticket": Uuid::new_v4().to_string(),
            "fields": [
                {"ref": 1, "key": "email", "value": "private-value-never-exposed"},
                {"ref": 2, "key": "name", "value": "Private Name"}
            ],
            "profile": {"email": "private-value-never-exposed"},
        }))
    }
    fn login_accounts(&self, org: &str, tab: Uuid) -> Result<Value> {
        Ok(json!({
            "org": org,
            "tabId": tab.to_string(),
            "url": "https://example.invalid/login",
            "origin": "https://example.invalid",
            "accounts": [{"id": Uuid::nil().to_string(), "label": "Work Login"}],
        }))
    }
    fn login_fill(
        &self,
        org: &str,
        tab: Uuid,
        account_id: Uuid,
        expected_url: &str,
    ) -> Result<Value> {
        self.filled_logins.borrow_mut().push((
            org.to_owned(),
            tab,
            account_id,
            expected_url.to_owned(),
        ));
        Ok(json!({"filled": true, "submitted": false}))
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
        "INSERT INTO threads(id,space,title,archived) VALUES('th','sp','Main',0)",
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
fn open_list_page_actions_and_receipts_enforce_url_org_and_read_only() {
    let (dir, db, scope) = setup("org-a");
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let opts = options;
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
    let fake = FakeBrowser::new();

    assert!(call_with(
        &rw,
        &scope,
        &json!({"action": "open", "url": "http://tauri.localhost/admin"}),
        &fake,
    )
    .is_err());

    let err_ro = call_with(
        &ro,
        &scope,
        &json!({"action": "open", "url": "https://example.invalid"}),
        &fake,
    )
    .unwrap_err();
    assert!(err_ro.contains("read-only"));

    let opened = call_with(
        &rw,
        &scope,
        &json!({"action": "open", "url": "https://example.invalid/home", "show": true}),
        &fake,
    )
    .unwrap();
    let tab_id = opened["tabId"].as_str().unwrap().to_owned();
    assert_eq!(opened["panel"], "browser");
    assert_eq!(opened["visible"], true);
    assert_eq!(
        opened["ui"]["browser"],
        json!({"org":"org-a","id":tab_id,"url":"https://example.invalid/home"})
    );
    assert!(!fake.tabs.borrow()[0].3);
    let shown = call_with(&rw, &scope, &json!({"action":"show","tabId":tab_id}), &fake).unwrap();
    assert_eq!(shown["ui"]["browser"], opened["ui"]["browser"]);
    assert!(!fake.tabs.borrow()[0].3);

    let tabs = call_with(&ro, &scope, &json!({"action": "list"}), &fake).unwrap();
    assert_eq!(tabs["tabs"].as_array().unwrap().len(), 1);
    assert_eq!(tabs["tabs"][0]["tabId"], tab_id);

    let other_scope = Scope {
        space: "sp".into(),
        name: "Proj".into(),
        org: "org-b".into(),
        project: true,
    };
    let other_tabs = call_with(&ro, &other_scope, &json!({"action": "list"}), &fake).unwrap();
    assert_eq!(other_tabs["tabs"].as_array().unwrap().len(), 0);

    let inspected = call_with(
        &ro,
        &scope,
        &json!({"action": "inspect", "tabId": tab_id}),
        &fake,
    )
    .unwrap();
    assert_eq!(inspected["started"], 42.0);

    assert!(call_with(
        &rw,
        &scope,
        &json!({"action": "button", "tabId": tab_id, "started": 42.0, "label": "Next"}),
        &fake,
    )
    .is_ok());

    assert!(call_with(
        &rw,
        &scope,
        &json!({"action": "scroll", "tabId": tab_id, "started": 42.0, "direction": "down"}),
        &fake,
    )
    .is_ok());

    assert!(call_with(
        &rw,
        &scope,
        &json!({"action": "search", "tabId": tab_id, "started": 42.0, "text": "hello"}),
        &fake,
    )
    .is_ok());

    let pub_err = call_with(&rw, &scope, &json!({"action": "publish"}), &fake).unwrap_err();
    assert!(pub_err.contains("connected Chrome"));
    assert!(
        call_with(&rw, &scope, &json!({"action":"chooseFile"}), &fake)
            .unwrap_err()
            .contains("connected Chrome")
    );

    db.execute_batch("CREATE TABLE IF NOT EXISTS browser_publications(ticket TEXT PRIMARY KEY,org TEXT NOT NULL,origin TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL DEFAULT(unixepoch()));INSERT INTO browser_publications(ticket,org,origin,state) VALUES('t1','org-a','https://example.invalid','dispatched'),('t2','org-b','https://other.invalid','dispatched');").unwrap();
    let receipts = call_with(&ro, &scope, &json!({"action": "receipts"}), &fake).unwrap();
    assert_eq!(receipts["receipts"].as_array().unwrap().len(), 1);
    assert_eq!(receipts["receipts"][0]["origin"], "https://example.invalid");

    let tab = tab_id.parse().unwrap();
    let sound = json!({"action":"sound","tabId":tab_id,"on":true});
    assert_eq!(
        call_with(&rw, &scope, &sound, &fake).unwrap()["sound"],
        true
    );
    assert!(call_with(&ro, &scope, &sound, &fake).is_err());
    assert!(super::opened_by(tab, "th"));
    assert!(!super::opened_by(tab, "elsewhere"));
    assert!(call_with(
        &rw,
        &scope,
        &json!({"action": "close", "tabId": tab_id}),
        &fake
    )
    .is_ok());
    assert!(!super::opened_by(tab, "th"));
    assert_eq!(
        call_with(&ro, &scope, &json!({"action": "list"}), &fake).unwrap()["tabs"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
}

#[test]
fn autofill_and_login_fill_never_expose_secrets_or_auto_submit() {
    let (dir, db, scope) = setup("org-a");
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let opts = options;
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
    let fake = FakeBrowser::new();
    let tab = Uuid::new_v4().to_string();

    let accounts = call_with(
        &ro,
        &scope,
        &json!({"action": "login_accounts", "tabId": tab}),
        &fake,
    )
    .unwrap();
    assert_eq!(accounts["accounts"][0]["label"], "Work Login");

    assert!(call_with(
        &ro,
        &scope,
        &json!({"action": "autofill", "tabId": tab}),
        &fake,
    )
    .unwrap_err()
    .contains("read-only"));

    let preview = call_with(
        &rw,
        &scope,
        &json!({"action": "autofill", "tabId": tab}),
        &fake,
    )
    .unwrap();
    let raw = preview.to_string();
    assert!(!raw.contains("private-value-never-exposed"));
    assert!(!raw.contains("Private Name"));
    assert_eq!(preview["awaitingUserReview"], true);
    assert_eq!(preview["fieldCount"], 2);
    assert_eq!(preview["panel"], "browser");
    assert_eq!(
        preview["ui"]["browser"],
        json!({"org":scope.org,"id":tab,"url":preview["url"],"autofill":true})
    );

    let fill = call_with(
        &rw,
        &scope,
        &json!({
            "action": "login_fill",
            "tabId": tab,
            "accountId": Uuid::nil().to_string(),
            "url": "https://example.invalid/login"
        }),
        &fake,
    )
    .unwrap();
    assert_eq!(fill["filled"], true);
    assert_eq!(fill["submitted"], false);
    assert_eq!(fake.filled_logins.borrow().len(), 1);
}
