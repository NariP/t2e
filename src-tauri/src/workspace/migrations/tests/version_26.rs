use super::*;

#[test]
fn s3d_renames_storage_columns_without_changing_row_values() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 25);
    db.execute_batch(
        "INSERT INTO tickets(ticket,thread,org,space,project,kind,payload,card,expires,created_at)
           VALUES('one','a','team','a',0,'fixture','{}','{}',100,95);
         INSERT INTO today_message_times(message,at) VALUES(1,42);
         INSERT INTO deployment_cache(key,value) VALUES('fixture','{\"sent\":true}');
         INSERT INTO open_threads(org_id,source_ref,status,snooze_until) VALUES('team','fixture:1','resolved',87);
         INSERT INTO remote_devices(id,digest,name,org,writable,expires) VALUES
            ('device','fixture','Device','[\"team\",\"personal\"]',0,99);
         INSERT INTO journal(org,kind,day,tag,title,body,source) VALUES('team','todo','2026-12-20','','Fixture','',1);",
    )
    .unwrap();

    s3b_apply(&mut db, &root, 26);
    assert_eq!(
        strings(
            &db,
            "SELECT thread_id || ':' || space_id || ':' || is_project FROM tickets"
        ),
        ["a:a:0"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT message_id || ':' || at FROM today_briefing_messages"
        ),
        ["1:42"]
    );
    assert_eq!(
        strings(&db, "SELECT value FROM deployment_records"),
        ["{\"sent\":true}"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT org || ':' || state || ':' || snooze_until FROM open_threads"
        ),
        ["team:resolved:87"]
    );
    assert_eq!(
        strings(&db, "SELECT org_ids FROM remote_devices"),
        ["[\"team\",\"personal\"]"]
    );
    assert_eq!(
        strings(&db, "SELECT j.title FROM journal j JOIN messages m ON m.id=j.source_message_id WHERE m.id=1"),
        ["Fixture"]
    );
    assert!(strings(&db, "PRAGMA foreign_key_check").is_empty());
}
