use super::*;

#[test]
fn s3b_migration_v12_preserves_inbox_alert_messages_as_a_flag() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 11);
    db.execute("INSERT INTO inbox_alert_messages(message) VALUES(1)", [])
        .unwrap();
    s3b_apply(&mut db, &root, 12);
    assert_s3b_flag(
        &db,
        "inbox_alert_messages",
        "messages",
        "id",
        "inbox_alert",
        "1",
    );
}
