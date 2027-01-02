use super::*;
use crate::test_support::profile_database;
use std::{cell::RefCell, fs};

#[derive(Default)]
struct Fake {
    sessions: RefCell<Vec<(String, Option<String>, String)>>,
    kinds: RefCell<Vec<String>>,
    sent: RefCell<Vec<Value>>,
    reply: Value,
    failure: Option<String>,
}
impl Controller for Fake {
    fn session(
        &self,
        _: &Path,
        org: &str,
        profile: Option<&str>,
        (sid, _): (&str, &str),
    ) -> Result<(String, String)> {
        self.sessions
            .borrow_mut()
            .push((org.into(), profile.map(str::to_owned), sid.to_owned()));
        Ok(("ws://127.0.0.1:1/devtools/browser/x".into(), "Work".into()))
    }
    fn request(&self, kind: &str) -> Result<Value> {
        self.kinds.borrow_mut().push(kind.into());
        Ok(json!({"status":"connected"}))
    }
    fn run(&self, _: &str, request: &Value) -> Result<Value> {
        self.sent.borrow_mut().push(request.clone());
        match &self.failure {
            Some(error) => Err(error.clone()),
            None => Ok(self.reply.clone()),
        }
    }
    fn flush(&self, _: &str, request: &Value) -> Result<Value> {
        self.sent.borrow_mut().push(request.clone());
        Ok(json!({}))
    }
}

struct Fixture {
    dir: tempfile::TempDir,
    db: rusqlite::Connection,
}
fn fixture(paired: &str) -> Fixture {
    let (dir, db) = profile_database();
    let project = dir.path().join("project");
    fs::create_dir_all(project.join(".private")).unwrap();
    for name in ["photo.png", ".private/key.txt", ".env"] {
        fs::write(project.join(name), name).unwrap();
    }
    fs::write(dir.path().join("outside.png"), "outside").unwrap();
    std::os::unix::fs::symlink(dir.path().join("outside.png"), project.join("link.png")).unwrap();
    db.execute(
        "INSERT INTO spaces(id,name,kind,org,path,connected) VALUES('sp','Project','project','mint',?,1)",
        [project.to_str().unwrap()],
    )
    .unwrap();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES('one','sp','First'),('two','sp','Second'),('day','today','Today');").unwrap();
    if !paired.is_empty() {
        let code = host::issue(dir.path(), paired, "Work", host::now()).unwrap();
        host::exchange(
            dir.path(),
            json!({"protocol":1,"action":"pair","code":code}),
            host::now(),
        )
        .unwrap();
    }
    Fixture { dir, db }
}
impl Fixture {
    fn call(&self, thread: &str, read_only: bool, args: Value, fake: &Fake) -> Result<Value> {
        let options =
            serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
        let ctx = Context {
            db: &self.db,
            root: self.dir.path(),
            thread,
            options: &options,
            notify: &|_| {},
            read_only,
        };
        let project = thread != "day";
        let scope = Scope {
            space: if project { "sp" } else { "today" }.into(),
            name: String::new(),
            org: if project { "mint" } else { "" }.into(),
            project,
        };
        call_with(&ctx, &scope, &args, fake)
    }
}

#[test]
fn f07_07_each_conversation_is_its_own_session_in_the_paired_organization_only() {
    let f = fixture("mint");
    let fake = Fake {
        reply: json!({"tabs":[],"image":{"mimeType":"image/png","data":"AA=="}}),
        ..Default::default()
    };
    let shown = f
        .call("one", false, json!({"action":"tabs","org":"mint"}), &fake)
        .unwrap();
    assert_eq!(shown["image"]["data"], "AA==");
    assert!(shown["value"].get("image").is_none());
    f.call("two", false, json!({"action":"screen"}), &fake)
        .unwrap();
    f.call(
        "day",
        false,
        json!({"action":"tabs","org":"mint","profileId":"Work"}),
        &fake,
    )
    .unwrap();
    let sessions = fake.sessions.borrow();
    let ids: std::collections::BTreeSet<_> = sessions.iter().map(|row| &row.2).collect();
    assert_eq!(ids.len(), 3);
    assert_eq!(sessions[2].1.as_deref(), Some("Work"));
    let sent = fake.sent.borrow();
    assert_eq!(sent[0]["args"], json!({"action":"tabs"}));
    assert_eq!(sent[0]["observationProtocol"], 2);
    assert_ne!(sent[0]["sid"], sent[1]["sid"]);
    drop((sessions, sent));
    for (thread, args) in [
        ("one", json!({"action":"tabs","org":"rose"})),
        ("day", json!({"action":"tabs"})),
    ] {
        assert!(f.call(thread, false, args, &fake).is_err());
    }
    assert_eq!(fake.sessions.borrow().len(), 3);
}

#[test]
fn f07_07_an_unpaired_organization_reports_status_without_waking_chrome() {
    let f = fixture("rose");
    let fake = Fake::default();
    let status = f.call("one", false, json!({}), &fake).unwrap();
    assert_eq!(status["status"], "unpaired");
    assert_eq!(
        f.call("one", false, json!({"action":"capabilities"}), &fake)
            .unwrap()["paired"],
        false
    );
    assert!(fake.sessions.borrow().is_empty());
}

#[test]
fn f07_07_a_read_only_conversation_reads_but_never_changes_a_page() {
    let f = fixture("mint");
    let fake = Fake::default();
    for action in WRITES {
        let error = f
            .call("one", true, json!({"action":action}), &fake)
            .unwrap_err();
        assert_eq!(
            error, "This chat is read-only; it cannot operate Chrome.",
            "{action}"
        );
    }
    assert!(fake.sessions.borrow().is_empty() && fake.sent.borrow().is_empty());
    f.call("one", true, json!({"action":"snapshot"}), &fake)
        .unwrap();
    assert_eq!(fake.sent.borrow()[0]["readonly"], true);
    assert!(f
        .call("one", false, json!({"action":"relay"}), &fake)
        .unwrap_err()
        .starts_with("Choose action"));
}

#[test]
fn f07_07_uploads_stay_inside_the_project_and_skip_hidden_files() {
    let f = fixture("mint");
    let fake = Fake::default();
    let upload = |files: Value| {
        f.call(
            "one",
            false,
            json!({"action":"upload","inputId":"@e1","revision":"r","files":files}),
            &fake,
        )
    };
    let outside = f.dir.path().join("outside.png");
    for refused in [
        json!([]),
        json!([".env"]),
        json!([".private/key.txt"]),
        json!(["link.png"]),
        json!(["../outside.png"]),
        json!([outside]),
        json!(["missing.png"]),
        json!(["photo.png", "photo.png"]),
    ] {
        assert!(upload(refused.clone()).is_err(), "{refused}");
    }
    assert!(fake.sent.borrow().is_empty());
    upload(json!(["photo.png"])).unwrap();
    f.call(
        "one",
        false,
        json!({"action":"execute","revision":"r","files":["photo.png"],"steps":[{"op":"choose_files","selector":"@e1"}]}),
        &fake,
    )
    .unwrap();
    let sent = fake.sent.borrow();
    for request in sent.iter() {
        assert!(request["uploadFiles"][0]
            .as_str()
            .unwrap()
            .ends_with("project/photo.png"));
    }
}

#[test]
fn f07_07_a_failed_change_is_sent_once_and_its_reason_reaches_the_agent() {
    let f = fixture("mint");
    let fake = Fake {
        failure: Some("확장 연결이 끊겼어요.".into()),
        ..Default::default()
    };
    for action in ["publish", "execute"] {
        let error = f
            .call("one", false, json!({"action":action}), &fake)
            .unwrap_err();
        assert!(error.contains("끊겼어요"));
    }
    assert_eq!(fake.sent.borrow().len(), 2);
}

#[test]
fn f07_07_tabs_are_cleaned_up_only_after_verified_completion_or_on_request() {
    let f = fixture("mint");
    let fake = Fake::default();
    for outcome in [
        json!({"status":"incomplete","evidence":["x"],"remaining":[]}),
        json!({"status":"completed","evidence":[],"remaining":[]}),
        json!({"status":"completed","evidence":["x"],"remaining":["y"]}),
    ] {
        let args = json!({"action":"finish_session","outcome":outcome});
        assert!(f.call("one", false, args, &fake).is_err());
    }
    let done = json!({"action":"finish_session","outcome":{"status":"completed","evidence":["x"],"remaining":[]}});
    f.call("one", false, done, &fake).unwrap();
    f.call("one", false, json!({"action":"close_group"}), &fake)
        .unwrap();
    assert_eq!(*fake.kinds.borrow(), ["finish", "closeGroup"]);
}

#[test]
fn f07_07_an_uncertain_match_is_never_offered_as_the_selected_control() {
    let f = fixture("mint");
    for (method, truncated, selected) in [
        ("exact", false, true),
        ("exact", true, false),
        ("candidates", false, false),
    ] {
        let fake = Fake {
            reply: json!({"page":{"lookup":{"method":method,"truncated":truncated,"selected":"@e1","candidates":[{"selector":"@e1"}]}}}),
            ..Default::default()
        };
        let found = f
            .call("one", false, json!({"action":"find","query":"Save"}), &fake)
            .unwrap();
        assert_eq!(
            found["value"]["page"]["lookup"]["selected"].is_string(),
            selected
        );
    }
}

#[test]
fn private_fields_come_back_with_ready_card_arguments() {
    let f = fixture("mint");
    let fake = Fake {
        reply: json!({"targetId":"tab-1","revision":"r","privateFields":{
            "address":"https://shop.fixture.test",
            "fields":[{"kind":"code","label":"인증번호","selector":"#code","length":6}]}}),
        ..Default::default()
    };
    let seen = f
        .call(
            "one",
            false,
            json!({"action":"snapshot","tabId":"x"}),
            &fake,
        )
        .unwrap();
    let ask = &seen["value"]["privateFields"]["askSecret"];
    assert_eq!(ask["kind"], "code");
    assert_eq!(ask["service"], "shop.fixture.test");
    assert_eq!(ask["target"]["tabId"], "tab-1");
    assert_eq!(ask["fields"][0]["selector"], "#code");
}

#[test]
fn upload_and_cleanup_refusals_speak_english_to_the_agent() {
    crate::language::pretend_system_language(crate::language::Language::Korean);
    let f = fixture("mint");
    let fake = Fake::default();
    let upload = |files: Value| {
        f.call(
            "one",
            false,
            json!({"action":"upload","inputId":"@e1","revision":"r","files":files}),
            &fake,
        )
        .unwrap_err()
    };
    assert_eq!(upload(json!([])), "Give 1 to 20 project files to upload.");
    assert_eq!(
        upload(json!([".env"])),
        "Hidden files and settings folders can't be uploaded."
    );
    assert_eq!(
        upload(json!(["missing.png"])),
        "The file to upload was not found."
    );
    assert_eq!(
        upload(json!(["photo.png", "photo.png"])),
        "The same file was given twice."
    );
    let unfinished = json!({"action":"finish_session","outcome":{"status":"incomplete","evidence":["x"],"remaining":[]}});
    assert_eq!(
        f.call("one", false, unfinished, &fake).unwrap_err(),
        "Clean up the tabs only after finishing with no remaining work."
    );
}
