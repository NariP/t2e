use super::*;
use serde_json::json;
#[test]
fn performance_contract_latest_run_settings_after_fifty_requests_and_one_write_for_a_message() {
    let temp = tempfile::tempdir().unwrap();
    let mut db = database(temp.path()).unwrap();
    let thread = mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Current setup"}))
            .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    db.execute_batch("CREATE TEMP TABLE message_writes (id INT); CREATE TEMP TRIGGER count_message AFTER INSERT ON messages BEGIN INSERT INTO message_writes VALUES(new.id); END;CREATE TEMP TRIGGER count_edit AFTER UPDATE ON messages BEGIN INSERT INTO message_writes VALUES(new.id);END;CREATE TEMP TRIGGER count_remove AFTER DELETE ON messages BEGIN INSERT INTO message_writes VALUES(old.id);END;").unwrap();
    for i in 0..50 {
        let options = serde_json::from_value(
            json!({"runner":"codex","effort":"high","model":format!("model-{i}")}),
        )
        .unwrap();
        turn_with_options(
            &mut db,
            &Turn {
                id: thread.clone(),
                text: "fixture".into(),
                request: format!("r{i}"),
            },
            &options,
            |_| Ok("ok".into()),
        )
        .unwrap();
    }
    let v = query(&db, Query::Thread { id: thread.clone() }).unwrap();
    assert_eq!(v["lastRun"]["model"], "model-49");
    assert_eq!(v["lastRun"]["request"], "r49");
    let stored: i64 = db
        .query_row(
            "SELECT count(*) FROM thread_run_settings WHERE thread=?",
            [&thread],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stored, 1);
    let writes: i64 = db
        .query_row("SELECT count(*) FROM message_writes", [], |r| r.get(0))
        .unwrap();
    assert_eq!(writes, 100);
}

#[test]
fn performance_contract_idle_thread_list_has_the_same_wire_size_at_twenty_and_four_hundred() {
    let temp = tempfile::tempdir().unwrap();
    let mut db = database(temp.path()).unwrap();
    let mut sizes = Vec::new();
    for i in 1..=400 {
        mutate(
            &mut db,
            Mutation::NewThread {
                space: "today".into(),
                title: format!("Conversation {i}"),
            },
        )
        .unwrap();
        if i == 20 || i == 400 {
            let query = || Query::Threads {
                space: "today".into(),
                search: String::new(),
                archived: false,
            };
            let first = conditional_query(&db, query(), true, None).unwrap();
            assert_eq!(first["rows"].as_array().unwrap().len(), i);
            let idle = conditional_query(&db, query(), true, first["revision"].as_str()).unwrap();
            assert!(idle.get("rows").is_none());
            sizes.push(serde_json::to_vec(&idle).unwrap().len());
        }
    }
    assert_eq!(sizes[0], sizes[1]);
    assert!(sizes[0] < 200);
}
#[test]
fn performance_contract_renderer_index_reads_reviews_and_deliveries_through_thread_indexes() {
    let root = tempfile::tempdir().unwrap();
    let db = database(root.path()).unwrap();
    let mut plan = db
        .prepare(&format!("EXPLAIN QUERY PLAN {}", RENDERER_SESSIONS))
        .unwrap();
    let steps = plan
        .query_map([], |r| r.get::<_, String>(3))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert!(steps
        .iter()
        .any(|s| s.contains("USING COVERING INDEX peer_reviews_by_thread")));
    assert!(steps
        .iter()
        .any(|s| s.contains("USING COVERING INDEX deliveries_by_thread")));
    assert!(!steps.iter().any(|s| s == "SCAN pr" || s == "SCAN d"));
}
