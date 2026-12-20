use super::*;

#[test]
fn s3b_migration_v15_renames_only_inferred_feedback() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 14);
    db.execute_batch(
        "UPDATE messages SET rating='positive',feedback='Separate' WHERE id=2;
         INSERT INTO message_feedback(message,reply,positivity,correction,source,methods,at)
            VALUES(1,2,20,1,'rule','[]',123);",
    )
    .unwrap();
    let renderer = strings(
        &db,
        "SELECT sql FROM sqlite_schema WHERE name='renderer_feedback'",
    );
    assert_eq!(renderer.len(), 1);
    s3b_apply(&mut db, &root, 15);
    assert_eq!(
        strings(&db, "SELECT message||':'||reply||':'||positivity||':'||correction||':'||source||':'||methods||':'||at FROM inferred_feedback"),
        ["1:2:20:1:rule:[]:123"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT sql FROM sqlite_schema WHERE name='renderer_feedback'"
        ),
        renderer
    );
    assert_eq!(
        strings(&db, "SELECT rating||':'||feedback FROM messages WHERE id=2"),
        ["positive:Separate"]
    );
}
