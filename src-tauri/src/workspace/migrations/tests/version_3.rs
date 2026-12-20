use super::*;

#[test]
fn v3_adds_the_five_query_indexes_and_keeps_the_existing_used_indexes() {
    let root = tempdir().unwrap();
    let mut db = Connection::open(file(&root)).unwrap();
    db.execute_batch(include_str!("../../../../tests/fixtures/schema-v1.sql"))
        .unwrap();
    db.execute_batch(
        "DROP TABLE journal_destinations;
         DROP TABLE journal_captures;
         DROP TABLE thread_context;
         PRAGMA user_version=2;",
    )
    .unwrap();
    let indexes =
        |db: &Connection| strings(db, "SELECT name FROM sqlite_schema WHERE type='index'");
    let before = indexes(&db);
    for kept in ["inbox_analysis_pending", "tickets_by_thread"] {
        assert!(before.iter().any(|name| name == kept));
    }
    apply(&mut db, root.path(), MIGRATIONS).unwrap();
    assert_eq!(version(&db).unwrap(), 3);
    let after = indexes(&db);
    assert!(before.iter().all(|index| after.contains(index)));
    assert_eq!(after.len(), before.len() + 5);
    for (table, columns, partial) in [
        ("run_jobs", "thread", false),
        ("notices", "todo", true),
        ("wait_roots", "root", false),
        ("restart_resume_links", "root,thread", false),
        ("memories", "source_ref", false),
    ] {
        let matching = strings(
            &db,
            &format!(
                "SELECT group_concat(c.name, ',') FROM pragma_index_list('{table}') AS i
                 JOIN pragma_index_info(i.name) AS c
                 WHERE i.partial={} GROUP BY i.name",
                usize::from(partial)
            ),
        );
        assert!(
            matching.iter().any(|found| found == columns),
            "{table}({columns})"
        );
    }
    assert!(saved(&root).is_empty());
}
