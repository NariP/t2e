use super::*;

#[test]
fn s3b_migration_v13_adds_message_timestamps_and_preserves_selected_dialogue() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 12);
    db.execute_batch(
        "UPDATE messages SET rating='positive',feedback='Kept' WHERE id=1;
         INSERT INTO today_message_times(message,at) VALUES(1,123456);",
    )
    .unwrap();
    s3b_apply(&mut db, &root, 13);
    assert_eq!(
        strings(
            &db,
            "SELECT id||':'||rating||':'||feedback FROM messages WHERE created_at IS NULL ORDER BY id"
        ),
        ["1:positive:Kept", "2::"]
    );
    assert_eq!(
        strings(&db, "SELECT message||':'||at FROM today_message_times"),
        ["1:123456"]
    );
    let new_time: bool = db.query_row(
        "INSERT INTO messages(thread,role,body) VALUES('a','user','New') RETURNING abs(created_at-unixepoch())<=1",
        [],
        |row| row.get(0),
    ).unwrap();
    assert!(new_time);
    assert_eq!(
        strings(
            &db,
            "SELECT name FROM sqlite_schema WHERE name='messages_by_thread'"
        ),
        ["messages_by_thread"]
    );
}
