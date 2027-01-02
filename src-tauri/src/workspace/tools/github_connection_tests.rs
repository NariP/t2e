use super::*;
use crate::workspace::{
    model::{database, decisions},
    tools::{call, login_code_tests::no_secret},
};
fn setup() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    let db = database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,name,kind,org,path,connected) VALUES('sp','Project','project','mint','',1);INSERT INTO threads(id,space_id,title) VALUES('one','sp','First'),('two','sp','Second');").unwrap();
    root
}
#[test]
fn github_connection_defers_changes_and_only_resumes_with_saved_status() {
    let tmp = setup();
    let root = tmp.path();
    let db = database(root).unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &db,
        root,
        thread: "one",
        options: &opts,
        notify: &|_| {},
        read_only: false,
    };
    let tool = |args| call(&ctx, "github_connection", &args);
    assert_eq!(
        tool(json!({"action":"status"})),
        json!({"connected":false,"account":null})
    );
    assert!(tool(json!({"action":"connect","org":"other"}))["error"].is_string());
    assert!(tool(json!({"action":"connect","code":"TEST-4567"}))["error"].is_string());
    let pending = tool(json!({"action":"connect"}));
    assert_eq!(pending["pending"], true, "{pending}");
    let card = decisions::pending(&db, None, None).unwrap()[0].clone();
    assert_eq!(card["kind"], "gitConnection");
    let id = card["id"].as_str().unwrap();
    assert!(decisions::answer(&db, "one", id, "TEST-4567").is_err());
    crate::profile::ProfileRoot(root.to_owned()).write("organizations",&json!({"organizations":[{"id":"mint"}],"accounts":[],"git":{"profiles":[{"id":"a","org":"mint","cliLogin":"chosen"}],"bindings":[{"org":"mint","repository":null,"profile":"a"}]}})).unwrap();
    decisions::answer(&db, "one", id, r#"{"org":"mint"}"#).unwrap();
    let text: String = db
        .query_row(
            "SELECT text FROM followups WHERE thread_id='one'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let status = tool(json!({"action":"status"}));
    assert_eq!(status, json!({"connected":true,"account":"chosen"}));
    assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), status);
    no_secret(root, "TEST-4567");
}

#[test]
fn github_connection_opens_directly_in_today_bot_and_project_chats() {
    use crate::workspace::model::{turn, Turn};
    let tmp = setup();
    let mut db = database(tmp.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,name,kind,org,connected) VALUES('bot','Test','bot','mint',1); INSERT INTO threads(id,space_id,title) VALUES('bot-chat','bot','Chat'),('global','today','Today');").unwrap();
    for thread in ["global", "bot-chat", "one"] {
        turn(
            &mut db,
            &Turn {
                id: thread.into(),
                request: uuid::Uuid::new_v4().to_string(),
                text: "깃허브 연결해줘".into(),
            },
            |_| panic!("should not invoke a model"),
        )
        .unwrap();
        let cards = decisions::pending(&db, None, Some(thread)).unwrap();
        assert_eq!(cards[0]["kind"], "gitConnection");
        assert_eq!(
            cards[0]["org"],
            if thread == "global" { "" } else { "mint" }
        );
    }
}

#[test]
fn an_ai_connect_request_for_a_connected_organization_returns_the_account_without_a_card() {
    let tmp = setup();
    let root = tmp.path();
    let db = database(root).unwrap();
    crate::profile::ProfileRoot(root.to_owned()).write("organizations",&json!({"organizations":[{"id":"mint"}],"accounts":[],"git":{"profiles":[{"id":"a","org":"mint","cliLogin":"chosen"}],"bindings":[{"org":"mint","repository":null,"profile":"a"}]}})).unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &db,
        root,
        thread: "one",
        options: &opts,
        notify: &|_| {},
        read_only: false,
    };
    let tool = |args| call(&ctx, "github_connection", &args);
    let again = tool(json!({"action":"connect"}));
    assert_eq!(again["connected"], true, "{again}");
    assert_eq!(again["account"], "chosen");
    assert!(again["note"].as_str().unwrap().contains("push"), "{again}");
    assert_eq!(
        decisions::pending(&db, None, Some("one")).unwrap(),
        json!([])
    );
    assert_eq!(tool(json!({"action":"disconnect"}))["pending"], true);
    assert_eq!(
        decisions::pending(&db, None, Some("one")).unwrap()[0]["kind"],
        "gitConnection"
    );
}

#[test]
fn the_connection_card_title_follows_the_display_language() {
    use crate::language::{pretend_system_language, Language};
    for (language, expected) in [
        (Language::English, "Connect GitHub"),
        (Language::Korean, "GitHub 연결"),
    ] {
        pretend_system_language(language);
        let tmp = setup();
        let db = database(tmp.path()).unwrap();
        let opts =
            serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
        let ctx = Context {
            db: &db,
            root: tmp.path(),
            thread: "one",
            options: &opts,
            notify: &|_| {},
            read_only: false,
        };
        assert_eq!(
            call(&ctx, "github_connection", &json!({"action":"connect"}))["pending"],
            true
        );
        let card = decisions::pending(&db, None, Some("one")).unwrap();
        assert_eq!(card[0]["prompt"], expected);
    }
}
