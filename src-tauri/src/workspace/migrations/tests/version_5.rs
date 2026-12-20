use super::*;

#[test]
fn s3b_migration_v5_preserves_thread_handoff_as_a_flag() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 4);
    db.execute("INSERT INTO thread_handoff(thread) VALUES('a')", [])
        .unwrap();
    s3b_apply(&mut db, &root, 5);
    assert_s3b_flag(&db, "thread_handoff", "threads", "id", "handoff", "'a'");
}
