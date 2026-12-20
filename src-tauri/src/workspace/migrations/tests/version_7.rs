use super::*;

#[test]
fn s3b_migration_v7_preserves_inbox_archived_as_a_flag() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 6);
    db.execute("INSERT INTO inbox_archived(notice) VALUES(1)", [])
        .unwrap();
    s3b_apply(&mut db, &root, 7);
    assert_s3b_flag(&db, "inbox_archived", "notices", "id", "archived", "1");
}
