use super::*;

#[test]
fn s3b_migration_v10_preserves_inbox_watch_sync_as_a_flag() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 9);
    db.execute("INSERT INTO inbox_watch_sync(bot) VALUES('a')", [])
        .unwrap();
    s3b_apply(&mut db, &root, 10);
    assert_s3b_flag(
        &db,
        "inbox_watch_sync",
        "bot_renderer_settings",
        "bot",
        "watch_synced",
        "'a'",
    );
}
