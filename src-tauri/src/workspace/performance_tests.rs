use super::*;
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use serde_json::json;
use std::cell::RefCell;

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
            "SELECT count(*) FROM thread_run_settings WHERE thread_id=?",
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
    assert!(steps
        .iter()
        .any(|s| s.contains("USING COVERING INDEX pending_by_thread")));
    assert!(!steps.iter().any(|s| s == "SCAN td"));
    assert!(!steps.iter().any(|s| s == "SCAN pr" || s == "SCAN d"));
}

thread_local! {
    static READS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

pub(crate) fn record_reads(db: &Connection) {
    READS.with_borrow_mut(Vec::clear);
    db.trace_v2(
        TraceEventCodes::SQLITE_TRACE_STMT,
        Some(|event| {
            crate::sqlite_trace::record(&event);
            if let TraceEvent::Stmt(stmt, sql) = event {
                if sql.trim_start().starts_with("SELECT") {
                    READS.with_borrow_mut(|reads| reads.push(stmt.expanded_sql().unwrap()));
                }
            }
        }),
    );
}

pub(crate) fn indexed(db: &Connection, fragment: &str, expected: &str) {
    let queries = READS.with_borrow(|reads| {
        reads
            .iter()
            .filter(|sql| sql.contains(fragment))
            .cloned()
            .collect::<Vec<_>>()
    });
    assert!(
        !queries.is_empty(),
        "No production query containing {fragment}"
    );
    for sql in queries {
        let mut explain = db.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        let steps = explain
            .query_map([], |r| r.get::<_, String>(3))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert!(
            steps.iter().any(|step| step.contains(expected)),
            "{steps:?}"
        );
        for step in &steps {
            assert!(
                !step.starts_with("SCAN ")
                    || step.contains("INDEX")
                    || step.starts_with("SCAN CONSTANT ROW")
                    || step.starts_with("SCAN (subquery-"),
                "{fragment}: {steps:?}"
            );
        }
    }
}

#[test]
fn performance_contract_one_message_after_3500_writes_once_and_returns_only_the_delta() {
    let temp = tempfile::tempdir().unwrap();
    let mut db = database(temp.path()).unwrap();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES('long','today','Alpha');
        WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<3500)
        INSERT INTO messages(thread_id,role,body) SELECT 'long','assistant',
        CASE n%20 WHEN 0 THEN printf('%030000d',n) WHEN 1 THEN '```mermaid'||char(10)||'graph LR'||char(10)||'A-->B'||char(10)||'```'
        WHEN 2 THEN '```js'||char(10)||'const a = 1'||char(10)||'```' ELSE 'alpha-'||n END FROM seq;
        CREATE TABLE writes(id INT);
        CREATE TRIGGER inserted AFTER INSERT ON messages BEGIN INSERT INTO writes VALUES(new.id); END;
        CREATE TRIGGER edited AFTER UPDATE ON messages BEGIN INSERT INTO writes VALUES(new.id); END;
        CREATE TRIGGER removed AFTER DELETE ON messages BEGIN INSERT INTO writes VALUES(old.id); END;").unwrap();
    let page = feed::page(&db, "long", None, None, None).unwrap();
    assert_eq!(page["cursor"]["message"], 3500);
    assert_eq!(page["messages"].as_array().unwrap().len(), 50);
    let reader = database(temp.path()).unwrap();
    let count = || reader.query_row("SELECT count(*) FROM writes", [], |r| r.get::<_, i64>(0));
    let turn_request = Turn {
        id: "long".into(),
        text: "one new request".into(),
        request: "scale".into(),
    };
    turn(&mut db, &turn_request, |_| {
        record_reads(&reader);
        let delta = feed::page(
            &reader,
            "long",
            Some(serde_json::from_value(page["cursor"].clone()).unwrap()),
            None,
            None,
        )?;
        assert_eq!(delta["messages"].as_array().unwrap().len(), 1);
        assert_eq!(delta["messages"][0]["text"], "one new request");
        let bytes = serde_json::to_vec(&delta).unwrap().len();
        println!("single message delta {bytes} bytes");
        assert!(bytes < 12000, "{bytes} bytes");
        indexed(&reader, "m.id>3500", "messages_by_thread");
        assert_eq!(count().unwrap(), 1);
        Ok("one new reply".into())
    })
    .unwrap();
    assert_eq!(count().unwrap(), 2);
}

#[test]
fn performance_contract_cold_index_at_twenty_and_528_threads() {
    let temp = tempfile::tempdir().unwrap();
    let db = database(temp.path()).unwrap();
    crate::routines::model::install(&db).unwrap();
    for i in 0..4 {
        let org = format!("group-{i}");
        for (kind, n) in [("project", 3), ("bot", 2), ("today", 1)] {
            for k in 0..n {
                let space = format!("{kind}:{org}-{k}");
                db.execute(
                    "INSERT INTO spaces(id,name,kind,org) VALUES(?1,?1,?2,?3)",
                    params![space, kind, org],
                )
                .unwrap();
            }
        }
        db.execute(
            "INSERT INTO routines(id,org,definition,enabled) VALUES(?1,?1,'{}',0)",
            [org],
        )
        .unwrap();
    }
    let mut previous = 0;
    for total in [20, 528] {
        db.execute("WITH RECURSIVE seq(i) AS (VALUES(?1) UNION ALL SELECT i+1 FROM seq WHERE i+1<?2)
            INSERT INTO threads(id,space_id,title) SELECT 'thread-'||i,
            (SELECT id FROM (SELECT id,row_number() OVER (ORDER BY id) AS n FROM spaces WHERE org LIKE 'group-%') WHERE n=i%24+1),
            'review-'||i FROM seq",params![previous,total]).unwrap();
        db.execute("INSERT INTO messages(thread_id,role,body) SELECT id,'assistant','NEVER_IN_INDEX'||printf('%01024d',rowid) FROM threads WHERE rowid>?1",[previous]).unwrap();
        previous = total;
        let cold = database(temp.path()).unwrap();
        record_reads(&cold);
        let initial = conditional_query(&cold, Query::RendererIndex, true, None).unwrap();
        assert_eq!(
            initial["rows"]["sessions"].as_array().unwrap().len(),
            total as usize
        );
        let bytes = serde_json::to_vec(&initial).unwrap().len();
        println!("{total} threads: {bytes} bytes");
        assert!(bytes < 256 * 1024, "{total}: {bytes}");
        assert!(!initial.to_string().contains("NEVER_IN_INDEX"));
        let idle = conditional_query(
            &cold,
            Query::RendererIndex,
            true,
            initial["revision"].as_str(),
        )
        .unwrap();
        assert!(idle.get("rows").is_none());
        assert!(serde_json::to_vec(&idle).unwrap().len() < 200);
        let bots = query(&cold, Query::Bots).unwrap();
        assert!(!bots.to_string().contains("NEVER_IN_INDEX"));
        let threads = query(
            &cold,
            Query::Threads {
                space: "project:group-0-0".into(),
                search: "review".into(),
                archived: false,
            },
        )
        .unwrap();
        assert!(!threads.as_array().unwrap().is_empty());
        READS.with_borrow(|reads| {
            assert!(!reads
                .iter()
                .any(|q| q.to_lowercase().contains("from messages")));
        });
        indexed(&cold, "instr(lower(t.title)", "threads_by_space");
        assert_eq!(
            crate::routines::model::list(&cold, "group-0")
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        indexed(&cold, "FROM routines r WHERE", "routines_by_org");
    }
}
