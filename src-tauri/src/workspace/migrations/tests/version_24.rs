use super::*;

#[test]
fn s3c_bot_keeps_report_settings_and_leaves_timezone_empty() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 23);
    db.execute(
        "INSERT INTO bot_report(bot,hm,enabled,language) VALUES('a','08:00',1,'en')",
        [],
    )
    .unwrap();
    s3b_apply(&mut db, &root, 24);
    assert_s3c_strict(&db, "bot_report");
    assert_eq!(
        strings(
            &db,
            "SELECT hm||':'||language FROM bot_report WHERE bot='a' AND tz IS NULL"
        ),
        ["08:00:en"],
    );
}
