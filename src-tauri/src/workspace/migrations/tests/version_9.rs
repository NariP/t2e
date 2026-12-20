use super::*;

#[test]
fn s3b_migration_v9_preserves_inbox_partial_as_a_flag() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 8);
    db.execute("INSERT INTO inbox_partial(source) VALUES('a')", [])
        .unwrap();
    s3b_apply(&mut db, &root, 9);
    assert_s3b_flag(
        &db,
        "inbox_partial",
        "inbox_sources",
        "id",
        "partial",
        "'a'",
    );
}
