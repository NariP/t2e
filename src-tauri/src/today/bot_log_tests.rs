use super::*;
use serde_json::json;

fn fixture() -> (tempfile::TempDir, Connection) {
    let home = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(home.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('b','bot','Planner','one'),('c','bot','Other','one'),('x','bot','Far','two');",
    )
    .unwrap();
    (home, db)
}

fn day(s: &str) -> NaiveDate {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
}

fn run(db: &Connection, bot: &str, org: &str, args: Value, today: &str) -> Result<Value> {
    let call: Call = serde_json::from_value(args).map_err(|e| e.to_string())?;
    super::call(db, org, bot, call, 1_000, day(today))
}

#[test]
fn entries_are_added_updated_by_key_read_and_kept_per_bot_and_org() {
    let (_home, db) = fixture();
    let first = run(
        &db,
        "b",
        "one",
        json!({"action":"add","key":"release-2-9","title":"v2.9 released","body":"Shipped to staging","source":"task-1"}),
        "2026-12-18",
    )
    .unwrap();
    assert_eq!(first["updated"], false);
    assert_eq!(first["entry"]["key"], "release-2-9");
    assert_eq!(first["entry"]["date"], "2026-12-18");
    let again = run(
        &db,
        "b",
        "one",
        json!({"action":"add","key":"release-2-9","title":"v2.9 released","body":"Shipped to production","tags":["release"]}),
        "2026-12-19",
    )
    .unwrap();
    assert_eq!(again["updated"], true);
    assert_eq!(again["entry"]["date"], "2026-12-18");
    let read = run(
        &db,
        "b",
        "one",
        json!({"action":"read","key":"release-2-9"}),
        "2026-12-19",
    )
    .unwrap();
    assert_eq!(read["entry"]["body"], "Shipped to production");
    assert_eq!(read["entry"]["tags"], json!(["release"]));
    assert!(run(
        &db,
        "c",
        "one",
        json!({"action":"read","key":"release-2-9"}),
        "2026-12-19"
    )
    .is_err());
    assert!(run(
        &db,
        "b",
        "two",
        json!({"action":"read","key":"release-2-9"}),
        "2026-12-19"
    )
    .is_err());
    let auto = run(
        &db,
        "b",
        "one",
        json!({"action":"add","title":"Checked deploy","body":""}),
        "2026-12-19",
    )
    .unwrap();
    assert_eq!(auto["entry"]["key"], "2026-12-19-checked-deploy");
    let twin = run(
        &db,
        "b",
        "one",
        json!({"action":"add","title":"Checked deploy","body":"again"}),
        "2026-12-19",
    )
    .unwrap();
    assert_eq!(twin["entry"]["key"], "2026-12-19-checked-deploy-2");
    let count: i64 = db
        .query_row("SELECT count(*) FROM bot_log", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 3);
}

#[test]
fn arguments_are_checked_against_the_schema() {
    let (_home, db) = fixture();
    for bad in [
        json!({"action":"add","title":"x".repeat(81),"body":""}),
        json!({"action":"add","title":"two\nlines","body":""}),
        json!({"action":"add","title":"ok","body":"b".repeat(4001)}),
        json!({"action":"add","title":"ok","body":"","extra":1}),
        json!({"action":"add","body":"no title"}),
        json!({"action":"remove","key":"k"}),
        json!({"action":"search","query":""}),
        json!({"action":"list","before":"missing"}),
    ] {
        assert!(
            run(&db, "b", "one", bad.clone(), "2026-12-18").is_err(),
            "{bad}"
        );
    }
}

#[test]
fn list_pages_newest_first_and_search_finds_old_entries() {
    let (_home, db) = fixture();
    for (n, date) in ["2026-10-01", "2026-12-01", "2026-12-01", "2026-12-17"]
        .iter()
        .enumerate()
    {
        run(
            &db,
            "b",
            "one",
            json!({"action":"add","key":format!("k{n}"),"title":format!("Step {n}"),"body":format!("note 100% {n}")}),
            date,
        )
        .unwrap();
    }
    let keys = |v: &Value| -> Vec<String> {
        v["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["key"].as_str().unwrap().to_owned())
            .collect()
    };
    let first = run(
        &db,
        "b",
        "one",
        json!({"action":"list","limit":2}),
        "2026-12-18",
    )
    .unwrap();
    assert_eq!(keys(&first), ["k3", "k2"]);
    assert_eq!(first["nextBefore"], "k2");
    assert!(first["entries"][0].get("body").is_none());
    let second = run(
        &db,
        "b",
        "one",
        json!({"action":"list","limit":2,"before":"k2"}),
        "2026-12-18",
    )
    .unwrap();
    assert_eq!(keys(&second), ["k1", "k0"]);
    assert_eq!(second["nextBefore"], Value::Null);
    let found = run(
        &db,
        "b",
        "one",
        json!({"action":"search","query":"100% 0"}),
        "2026-12-18",
    )
    .unwrap();
    assert_eq!(keys(&found), ["k0"]);
    let none = run(
        &db,
        "b",
        "one",
        json!({"action":"search","query":"_"}),
        "2026-12-18",
    )
    .unwrap();
    assert_eq!(keys(&none), Vec::<String>::new());
}

#[test]
fn the_index_holds_ten_recent_entries_in_a_fixed_order_and_old_ones_drop_out() {
    let (_home, db) = fixture();
    assert_eq!(index(&db, "b", day("2026-12-18")).unwrap(), "");
    run(
        &db,
        "b",
        "one",
        json!({"action":"add","key":"old","title":"Old work","body":""}),
        "2026-11-17",
    )
    .unwrap();
    for n in 0..11 {
        run(
            &db,
            "b",
            "one",
            json!({"action":"add","key":format!("n{n:02}"),"title":format!("Work {n}"),"body":"x"}),
            &format!("2026-12-{:02}", n + 1),
        )
        .unwrap();
    }
    let text = index(&db, "b", day("2026-12-18")).unwrap();
    let lines: Vec<&str> = text.lines().filter(|l| l.starts_with("- ")).collect();
    assert_eq!(lines.len(), 10);
    assert_eq!(lines[0], "- n10 · Work 10 · 2026-12-11");
    assert_eq!(lines[9], "- n01 · Work 1 · 2026-12-02");
    assert!(!text.contains("Old work"));
    assert_eq!(text, index(&db, "b", day("2026-12-18")).unwrap());
    assert!(!text.contains("ago") && !text.contains("today"));
    let found = run(
        &db,
        "b",
        "one",
        json!({"action":"search","query":"Old work"}),
        "2026-12-18",
    )
    .unwrap();
    assert_eq!(found["entries"][0]["key"], "old");
    assert_eq!(index(&db, "c", day("2026-12-18")).unwrap(), "");
}

#[test]
fn rules_and_tool_help_send_work_history_to_the_log_and_keep_memory_for_lasting_facts() {
    let rule = super::super::context::RULES
        .lines()
        .find(|l| l.starts_with("20."))
        .unwrap();
    assert!(
        rule.contains("bot_log") && rule.contains("bot_remember"),
        "{rule}"
    );
    assert!(rule.contains("work history"), "{rule}");
    let tools = crate::workspace::tools::declared().unwrap();
    let find = |name: &str| tools.iter().find(|t| t.name == name).unwrap();
    let remember = find("bot_remember");
    assert!(remember.description.contains("bot_log"));
    let log = find("bot_log");
    assert!(log.bot_chat);
    assert!(!log.mutating);
    assert_eq!(log.read_only_actions, ["list", "read", "search"]);
    for word in [
        "add", "list", "read", "search", "key", "title", "body", "source",
    ] {
        assert!(log.description.contains(word), "{word}");
    }
}
