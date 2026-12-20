use super::*;

const DEAD: &[&str] = &[
    "inquiry_candidates",
    "inquiry_runs",
    "inquiry_rules",
    "skill_drafts",
    "skill_last",
    "skill_routes",
    "migration_last_report",
    "thread_context",
    "journal_captures",
    "journal_destinations",
    "browser_publications",
];

fn v1(root: &TempDir) -> Connection {
    let db = Connection::open(file(root)).unwrap();
    db.execute_batch(include_str!("../../../../tests/fixtures/schema-v1.sql"))
        .unwrap();
    db.execute_batch(include_str!(
        "../../../../tests/fixtures/schema-v1-obsolete.sql"
    ))
    .unwrap();
    db.execute_batch(
        "PRAGMA foreign_keys=ON;
         PRAGMA user_version=1;
         INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Fixture','sample');
         INSERT INTO threads(id,space,title) VALUES('t','p','Research');
         INSERT INTO skill_routes(id,actor,topic,organization,source,runner,folder,workflow)
         VALUES('route','p','sample','sample','p','fixture','folder','flow');
         INSERT INTO skill_drafts(thread,route,revision,report) VALUES('t','route','1','Old report');
         INSERT INTO journal(id,kind,org,day,tag,title,body)
         VALUES(7,'memo','sample','2026-12-20','','Keep','Original');
         INSERT INTO journal_captures(entry,kind,due) VALUES(7,'reminder',123);
         INSERT INTO migration_ids(kind,source,target,digest) VALUES
         ('memory','a','b',x''),('message','c','d',x''),('project','e','f',x'');",
    )
    .unwrap();
    db
}

fn migrate_to_v2(db: &mut Connection, root: &TempDir) -> Result<()> {
    let steps = fixture_steps();
    let end = steps.partition_point(|migration| migration.version <= 2);
    apply_fixture(db, root.path(), &steps[..end])
}

#[test]
fn v2_drops_only_obsolete_tables_and_mappings_and_retains_a_backup() {
    let root = tempdir().unwrap();
    let mut db = v1(&root);
    let tables = "SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name";
    let before = strings(&db, tables);
    let expected: Vec<_> = before
        .iter()
        .filter(|table| !DEAD.contains(&table.as_str()))
        .cloned()
        .collect();
    let mapping_kinds = "SELECT kind FROM migration_ids ORDER BY kind";
    migrate_to_v2(&mut db, &root).unwrap();
    assert_eq!(version(&db).unwrap(), 2);
    assert_eq!(strings(&db, tables), expected);
    assert_eq!(strings(&db, mapping_kinds), ["message", "project"]);
    assert_eq!(strings(&db, "SELECT body FROM journal"), ["Original"]);
    assert_eq!(strings(&db, "SELECT id FROM threads"), ["t"]);
    assert!(strings(
        &db,
        "SELECT name FROM sqlite_schema WHERE name='journal_due'"
    )
    .is_empty());
    let copy = Connection::open(root.path().join("backups/workspace.pre-v2.sqlite3")).unwrap();
    assert_eq!(version(&copy).unwrap(), 1);
    assert_eq!(strings(&copy, tables), before);
    assert_eq!(strings(&copy, "SELECT route FROM skill_drafts"), ["route"]);
    assert_eq!(
        strings(&copy, mapping_kinds),
        ["memory", "message", "project"]
    );
}

#[test]
fn v2_rolls_back_table_drops_when_mapping_cleanup_fails() {
    let root = tempdir().unwrap();
    let mut db = v1(&root);
    db.execute_batch(
        "CREATE TRIGGER refuse_delete BEFORE DELETE ON migration_ids
         BEGIN SELECT raise(ABORT,'fixture rejects mapping cleanup'); END;",
    )
    .unwrap();
    let before = shape(&db);
    let reason = migrate_to_v2(&mut db, &root).unwrap_err();
    assert!(
        reason.contains("fixture rejects mapping cleanup"),
        "{reason}"
    );
    assert_eq!(version(&db).unwrap(), 1);
    assert_eq!(shape(&db), before);
    assert_eq!(
        strings(&db, "SELECT kind FROM journal_captures"),
        ["reminder"]
    );
}
