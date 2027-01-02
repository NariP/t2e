use super::*;

#[test]
fn s3b_migration_v17_projects_job_state_and_timing_without_rewriting_json() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 16);
    let record =
        r#"{ "state": "waiting", "nextAt": 10, "leaseUntil": 20, "payload": {"test":true} }"#;
    db.execute(
        "INSERT INTO run_jobs(id,thread,record) VALUES('one','a',?)",
        [record],
    )
    .unwrap();
    s3b_apply(&mut db, &root, 17);
    assert_eq!(strings(&db, "SELECT record FROM run_jobs"), [record]);
    assert_eq!(
        strings(
            &db,
            "SELECT state||':'||next_at||':'||lease_until FROM run_jobs"
        ),
        ["waiting:10:20"]
    );
    db.execute(
        "UPDATE run_jobs SET record=json_remove(json_set(record,'$.state','queued'),'$.leaseUntil')",
        [],
    )
    .unwrap();
    assert_eq!(
        strings(&db, "SELECT state FROM run_jobs WHERE lease_until IS NULL"),
        ["queued"]
    );
    assert!(db
        .execute("UPDATE run_jobs SET state='running'", [])
        .is_err());
}
