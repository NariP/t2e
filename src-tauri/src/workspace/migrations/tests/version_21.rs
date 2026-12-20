use super::*;

#[test]
fn s3c_inbox_preserves_poll_and_remote_scope() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 20);
    db.execute_batch(
        "INSERT INTO inbox_poll(source,attempted,next_attempt,failures) VALUES('a',11,29,3);
         INSERT INTO remote_devices(id,digest,name,org,writable,expires)
         VALUES('fixture','test','Fixture','[\"team\"]',1,200);",
    )
    .unwrap();
    s3b_apply(&mut db, &root, 21);
    assert_s3c_strict(&db, "inbox_poll");
    assert_eq!(
        strings(
            &db,
            "SELECT attempted||':'||next_attempt||':'||failures FROM inbox_poll"
        ),
        ["11:29:3"]
    );
    assert_eq!(
        strings(&db, "SELECT value FROM remote_devices d,json_each(d.org)"),
        ["team"]
    );
    assert!(db
        .execute(
            "UPDATE remote_devices SET org='broken' WHERE id='fixture'",
            []
        )
        .is_err());
    assert_eq!(
        strings(&db, "SELECT value FROM remote_devices d,json_each(d.org)"),
        ["team"]
    );
    assert!(db
        .execute(
            "INSERT INTO remote_codes(digest,org,writable,expires) VALUES('bad','broken',0,100)",
            []
        )
        .is_err());
}
