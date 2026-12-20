use super::*;

#[test]
fn s3b_migration_v8_preserves_inbox_paused_as_a_flag() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 7);
    db.execute("INSERT INTO inbox_paused(source) VALUES('a')", [])
        .unwrap();
    s3b_apply(&mut db, &root, 8);
    assert_s3b_flag(&db, "inbox_paused", "inbox_sources", "id", "paused", "'a'");
}
