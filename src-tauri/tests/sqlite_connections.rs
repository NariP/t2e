use rusqlite::Connection;
use t2e::workspace::model;

fn pragmas(db: &Connection, key: &str) -> i64 {
    db.pragma_query_value(None, key, |row| row.get(0)).unwrap()
}

fn exercise_workspace_triggers(db: &Connection) {
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('synthetic','project','Synthetic','personal');
         INSERT INTO threads(id,space_id,title) VALUES('test-thread','synthetic','Synthetic');
         INSERT INTO memories(id,space_id,category,body) VALUES(1,'synthetic','run','sample nebula');
         UPDATE memories SET body='sample comet' WHERE id=1;
         INSERT INTO run_jobs(id,thread_id,record) VALUES('test-job','test-thread','{\"state\":\"waiting\",\"nextAt\":0}');",
    ).unwrap();
    let search: i64 = db
        .query_row(
            "SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'comet'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let timestamp: i64 = db
        .query_row(
            "SELECT updated_at FROM thread_activity WHERE thread_id='test-thread'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let job: String = db
        .query_row(
            "SELECT id FROM run_jobs WHERE json_extract(record,'$.state')='waiting'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(search, 1);
    assert!(timestamp > 0);
    assert_eq!(job, "test-job");
    db.execute("DELETE FROM memories WHERE id=1", []).unwrap();
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'comet'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn s6_bundled_sqlite_supports_schema_logic_with_trust_disabled() {
    let root = tempfile::tempdir().unwrap();
    let db = model::database(root.path()).unwrap();
    println!("bundled SQLite {}", rusqlite::version());
    db.pragma_update(None, "trusted_schema", false).unwrap();
    exercise_workspace_triggers(&db);
}

#[test]
fn s6_workspace_connections_enforce_audited_pragmas() {
    let root = tempfile::tempdir().unwrap();
    let db = model::database(root.path()).unwrap();
    assert_eq!(pragmas(&db, "trusted_schema"), 0);
    assert_eq!(pragmas(&db, "foreign_keys"), 1);
    assert_eq!(pragmas(&db, "synchronous"), 2);
    #[cfg(target_os = "macos")]
    assert_eq!(pragmas(&db, "checkpoint_fullfsync"), 1);
    exercise_workspace_triggers(&db);
}

#[test]
fn s6_worker_versions_a_v0_file_without_changing_existing_rows() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("worker.sqlite3");
    let db = Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE subscriptions(org TEXT NOT NULL,id TEXT NOT NULL,enabled INTEGER NOT NULL,PRIMARY KEY(org,id)); INSERT INTO subscriptions VALUES('org','sample',1);").unwrap();
    drop(db);
    let db = t2e_worker::open(dir.path()).unwrap();
    assert_eq!(pragmas(&db, "user_version"), 1);
    assert_eq!(pragmas(&db, "foreign_keys"), 1);
    assert_eq!(
        db.query_row("SELECT enabled FROM subscriptions", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    db.pragma_update(None, "user_version", 2).unwrap();
    drop(db);
    assert!(t2e_worker::open(dir.path()).is_err());
}

fn full_scan_steps(db: &Connection, sql: &str, read: bool) -> i32 {
    let mut statement = db.prepare(sql).unwrap();
    if read {
        let mut rows = statement.query([]).unwrap();
        while rows.next().unwrap().is_some() {}
    } else {
        statement.execute([]).unwrap();
    }
    statement.get_status(rusqlite::StatementStatus::FullscanStep)
}

#[test]
fn s6_thread_delete_and_message_queries_stay_indexed_at_large_scale() {
    let root = tempfile::tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let populate = |db: &mut Connection, count: i64| {
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        tx.execute_batch(
            "INSERT INTO threads(id,space_id,title) VALUES('target','today','Selected');
             INSERT INTO messages(thread_id,role,body) VALUES('target','user','Synthetic');
             INSERT INTO run_jobs(id,thread_id,record) VALUES('target','target','{\"state\":\"waiting\",\"nextAt\":0}');"
        ).unwrap();
        tx.execute("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<399)
            INSERT INTO threads(id,space_id,title) SELECT 'thread-'||i,'today','Synthetic' FROM n WHERE i<=?1", [count.min(399)]).unwrap();
        tx.execute("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?1)
            INSERT INTO messages(thread_id,role,body) SELECT 'thread-'||(i%min(399,?1)+1),'user','Synthetic' FROM n", [count]).unwrap();
        tx.execute("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?1)
            INSERT INTO run_jobs(id,thread_id,record) SELECT 'job-'||i,'thread-'||(i%min(399,?1)+1),'{\"state\":\"waiting\",\"nextAt\":0}' FROM n", [count]).unwrap();
        tx.commit().unwrap();
    };
    const DELETE: &str = "DELETE FROM threads WHERE id='target'";
    const MESSAGES: &str =
        "SELECT id,body FROM messages WHERE thread_id='target' ORDER BY id DESC LIMIT 50";
    populate(&mut db, 2);
    assert_eq!(full_scan_steps(&db, MESSAGES, true), 0);
    assert_eq!(full_scan_steps(&db, DELETE, false), 0);
    let root = tempfile::tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    populate(&mut db, 100_000);
    assert_eq!(full_scan_steps(&db, MESSAGES, true), 0);
    let mut plan = db
        .prepare(
            "EXPLAIN QUERY PLAN SELECT id,state FROM run_jobs WHERE thread_id='target' ORDER BY id",
        )
        .unwrap();
    let steps = plan
        .query_map([], |row| row.get::<_, String>(3))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert!(
        steps
            .iter()
            .any(|step| step.contains("USING INDEX run_jobs_thread")),
        "{steps:?}"
    );
    assert_eq!(full_scan_steps(&db, DELETE, false), 0);
}
