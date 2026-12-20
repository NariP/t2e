use super::*;

#[test]
fn s3b_migration_v6_preserves_thread_compacted_as_a_flag() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 5);
    db.execute("INSERT INTO thread_compacted(thread) VALUES('a')", [])
        .unwrap();
    s3b_apply(&mut db, &root, 6);
    assert_s3b_flag(&db, "thread_compacted", "threads", "id", "compacted", "'a'");
}
