use super::*;
use crate::workspace::model::database;
use rusqlite::Connection;

fn seed_threads(db: &Connection, threads: &[&str]) {
    db.execute(
        "INSERT INTO spaces(id,kind,name,org) VALUES('approval-fixture','project','Fixture','personal')",
        [],
    ).unwrap();
    for thread in threads {
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?1,'approval-fixture',?1)",
            [thread],
        )
        .unwrap();
    }
}

fn fixture() -> (tempfile::TempDir, Connection) {
    let profile = tempfile::tempdir().unwrap();
    let db = database(profile.path()).unwrap();
    seed_threads(&db, &["one", "two"]);
    (profile, db)
}

fn with_context<T>(
    db: &Connection,
    root: &std::path::Path,
    thread: &str,
    run: impl FnOnce(&Context) -> T,
) -> T {
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    run(&Context {
        db,
        root,
        thread,
        options: &options,
        notify: &|_| {},
        read_only: false,
    })
}

fn request<'a>(tool: &'a str, call: &'a str) -> Ask<'a> {
    Ask {
        tool,
        call,
        title: "Title".into(),
        details: "Details".into(),
        operation: "create",
    }
}

fn token(card: &Value) -> String {
    card["approvalRequired"]["token"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn tokens_work_once_for_the_same_tool_thread_and_call() {
    let (profile, db) = fixture();
    with_context(&db, profile.path(), "one", |ctx| {
        let card = ask(ctx, request("previews", "{\"id\":1}"), None).unwrap();
        assert_eq!(card["approvalRequired"]["operation"], "create");
        let token = token(&card);
        assert_eq!(check(ctx, "previews", &token, "{\"id\":1}"), Ok(None));
        assert_eq!(
            check(ctx, "previews", &token, "{\"id\":1}"),
            Err(MISMATCH.to_owned())
        );
    });
}

#[test]
fn other_tools_threads_calls_and_expired_tokens_are_refused() {
    let (profile, db) = fixture();
    let call = "{\"id\":1}";
    let token = with_context(&db, profile.path(), "one", |ctx| {
        token(&ask(ctx, request("previews", call), None).unwrap())
    });
    with_context(&db, profile.path(), "one", |ctx| {
        assert!(check(ctx, "deliverables", &token, call).is_err());
        assert!(check(ctx, "previews", &token, "{\"id\":2}").is_err());
    });
    with_context(&db, profile.path(), "two", |ctx| {
        assert!(check(ctx, "previews", &token, call).is_err());
    });
    db.execute(
        "UPDATE tool_approvals SET expires=unixepoch()-1 WHERE token=?",
        [&token],
    )
    .unwrap();
    with_context(&db, profile.path(), "one", |ctx| {
        assert!(check(ctx, "previews", &token, call).is_err());
    });
}

#[test]
fn a_ticket_stays_with_its_token() {
    let (profile, db) = fixture();
    with_context(&db, profile.path(), "one", |ctx| {
        let token = token(&ask(ctx, request("inbox", "{}"), Some("ticket-1")).unwrap());
        assert_eq!(
            check(ctx, "inbox", &token, "{}"),
            Ok(Some("ticket-1".to_owned()))
        );
    });
}

#[test]
fn granted_asks_first_and_passes_only_the_matching_token() {
    let (profile, db) = fixture();
    with_context(&db, profile.path(), "one", |ctx| {
        let card = granted(ctx, &json!({}), request("skills", "{}"))
            .unwrap()
            .unwrap();
        let args = json!({"confirmToken": token(&card)});
        assert!(granted(ctx, &args, request("settings", "{}")).is_err());
        assert_eq!(granted(ctx, &args, request("skills", "{}")), Ok(None));
        assert!(granted(ctx, &args, request("skills", "{}")).is_err());
    });
}

#[test]
fn older_databases_move_to_the_shared_table() {
    let profile = tempfile::tempdir().unwrap();
    {
        let db = Connection::open(profile.path().join("workspace.sqlite3")).unwrap();
        let now = crate::test_support::NOW;
        db.execute_batch(
            &format!("PRAGMA journal_mode=WAL;
            CREATE TABLE tool_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,expires INTEGER NOT NULL);
            CREATE TABLE project_manage_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,expires INTEGER NOT NULL);
            CREATE TABLE project_folder_cards(token TEXT PRIMARY KEY REFERENCES project_manage_approvals(token) ON DELETE CASCADE,decision TEXT NOT NULL UNIQUE,target TEXT NOT NULL,move_files INTEGER NOT NULL DEFAULT 0,stamp TEXT);
            INSERT INTO project_manage_approvals VALUES('old','t','{{}}',{now}-5);
            INSERT INTO project_folder_cards(token,decision,target) VALUES('old','d','/tmp/x');
            CREATE TABLE preview_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,expires INTEGER NOT NULL);
            CREATE TABLE inbox_reply_approvals(token TEXT PRIMARY KEY,thread TEXT NOT NULL,call TEXT NOT NULL,ticket TEXT NOT NULL,expires INTEGER NOT NULL);
            INSERT INTO inbox_reply_approvals VALUES('live','t','{{}}','x',{now}+300);"),
        )
        .unwrap();
    }
    let db = database(profile.path()).unwrap();
    seed_threads(&db, &["t"]);
    let tables = |name: &str| -> bool {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)",
            [name],
            |r| r.get(0),
        )
        .unwrap()
    };
    assert!(!tables("project_manage_approvals"));
    assert!(!tables("preview_approvals"));
    assert!(tables("inbox_reply_approvals"));
    let cards: String = db
        .query_row(
            "SELECT sql FROM sqlite_master WHERE name='project_folder_cards'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(cards.contains("tool_approvals"), "{cards}");
    with_context(&db, profile.path(), "t", |ctx| {
        let token = token(&ask(ctx, request("projects", "{}"), None).unwrap());
        ctx.db
            .execute(
                "INSERT INTO project_folder_cards(token,decision,target) VALUES(?,'d','/tmp/x')",
                [&token],
            )
            .unwrap();
        assert!(check(ctx, "projects", "live", "{}").is_err());
        assert_eq!(check(ctx, "projects", &token, "{}"), Ok(None));
    });
    let left: i64 = db
        .query_row("SELECT count(*) FROM project_folder_cards", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(left, 0);
}
