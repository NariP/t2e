use super::*;

#[test]
fn s5_version_28_only_fills_unspecified_schedule_zones() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 25);
    s3b_apply(&mut db, &root, 27);
    db.execute_batch(r#"
        INSERT INTO routines(id,org,definition,enabled,next_at) VALUES
          ('missing','team','{"trigger":{"kind":"cron","expr":"0 9 * * *"},"keep":9007199254740993}',1,123),
          ('local','team','{"trigger":{"kind":"cron","expr":"0 9 * * *","tz":"local"}}',0,456),
          ('utc','team','{"trigger":{"kind":"cron","expr":"0 9 * * *","tz":"UTC"}}',1,789),
          ('once','team','{"trigger":{"kind":"clock","at":123,"repeat":"once"}}',1,123);
        INSERT INTO bot_report(bot_id,hm,enabled,language,last_day,tz) VALUES
          ('a','09:00',1,'en','2026-12-18',NULL),('b','09:00',1,'en',NULL,'UTC');
    "#).unwrap();
    s3b_apply(&mut db, &root, 28);
    assert_eq!(version(&db).unwrap(), 28);
    let filled: String = db
        .query_row("SELECT tz FROM bot_report WHERE bot_id='a'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(!filled.is_empty() && filled != "local");
    assert_eq!(strings(&db, "SELECT json_extract(definition,'$.trigger.tz') FROM routines WHERE id IN ('missing','local') ORDER BY id"), [filled.clone(), filled]);
    assert_eq!(
        strings(&db, "SELECT tz FROM bot_report WHERE bot_id='b'"),
        ["UTC"]
    );
    assert_eq!(
        strings(&db, "SELECT last_day FROM bot_report WHERE bot_id='a'"),
        ["2026-12-18"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT json_extract(definition,'$.trigger.tz') FROM routines WHERE id='utc'"
        ),
        ["UTC"]
    );
    let keep: i64 = db.query_row("SELECT json_extract(definition,'$.keep') FROM routines WHERE id='missing' AND next_at=123", [], |r| r.get(0)).unwrap();
    assert_eq!(keep, 9_007_199_254_740_993);
    let once: bool = db
        .query_row(
            "SELECT json_type(definition,'$.trigger.tz') IS NULL FROM routines WHERE id='once'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(once);
    assert!(schedule_zones::pending(&db).unwrap().is_some());
    assert!(schedule_zones::pending(&db).unwrap().is_some());
    schedule_zones::acknowledge(&db).unwrap();
    assert!(schedule_zones::pending(&db).unwrap().is_none());
}
