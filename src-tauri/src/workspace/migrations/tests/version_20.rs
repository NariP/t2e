use super::*;

#[test]
fn s3c_conversation_preserves_context_and_memory_search() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 19);
    db.execute_batch(
        "INSERT INTO thread_context_sections(thread,runner,section,digest) VALUES('a','claude','context','saved');
         INSERT INTO conversation_context(thread,used,window) VALUES('a',23,100);
         UPDATE thread_activity SET updated='2026-01-01T01:02:03.456Z' WHERE thread='a';
         INSERT INTO memories(id,space,category,body) VALUES(70,'a','note','fixture token');",
    ).unwrap();
    let hits = "SELECT cast(rowid AS text) FROM memories_fts WHERE memories_fts MATCH 'fixture'";
    assert_eq!(strings(&db, hits), ["70"]);
    s3b_apply(&mut db, &root, 20);
    assert_s3c_strict(&db, "conversation_context");
    assert_s3c_strict(&db, "thread_context_sections");
    assert_eq!(
        strings(
            &db,
            "SELECT digest FROM thread_context_sections WHERE thread='a'"
        ),
        ["saved"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT used||'/'||window FROM conversation_context WHERE thread='a'"
        ),
        ["23/100"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT cast(updated_at AS text) FROM thread_activity WHERE thread='a'"
        ),
        ["1767229323"]
    );
    assert_eq!(strings(&db, hits), ["70"]);
    db.execute("UPDATE memories SET body='changed token' WHERE id=70", [])
        .unwrap();
    assert!(strings(&db, hits).is_empty());
    assert_eq!(
        strings(
            &db,
            "SELECT cast(rowid AS text) FROM memories_fts WHERE memories_fts MATCH 'changed'"
        ),
        ["70"]
    );
}

#[test]
fn s3c_cancelled_inquiry_keeps_its_closing_time() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 19);
    db.execute(
        "INSERT INTO conversation_mail(request,source,target,action,instruction,queue_request,state,closed)
         VALUES('letter','a','b','ask','Question','queue','cancelled',1234567890)",
        [],
    ).unwrap();

    s3b_apply(&mut db, &root, 20);

    let closed_at: i64 = db
        .query_row(
            "SELECT closed_at FROM conversation_mail WHERE request='letter' AND state='cancelled'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(closed_at, 1234567890);
}

#[test]
fn s3c_a_middle_group_failure_rolls_back_earlier_groups() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 18);
    db.execute_batch(
        "INSERT INTO deployment_cache(key,value) VALUES('attempt','{}');
         INSERT INTO conversation_context(thread,used,window) VALUES('a','unknown',100);",
    )
    .unwrap();

    let reason = apply_fixture(&mut db, root.path(), &fixture_steps()).unwrap_err();
    assert!(reason.contains("conversation_context"), "{reason}");
    assert_eq!(version(&db).unwrap(), 18);
    let strict: bool = db
        .query_row(
            "SELECT strict FROM pragma_table_list WHERE name='deployment_cache'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!strict);
    assert_eq!(
        strings(&db, "SELECT key||value FROM deployment_cache"),
        ["attempt{}"]
    );
    assert_eq!(
        strings(&db, "SELECT used FROM conversation_context"),
        ["unknown"]
    );
}
