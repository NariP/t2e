use super::*;

#[test]
fn s3b_migration_v18_dates_old_restart_rows_and_prunes_only_expired_requests() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 17);
    db.execute("INSERT INTO restart_resumes(request) VALUES('legacy')", [])
        .unwrap();
    s3b_apply(&mut db, &root, 18);
    let legacy: bool = db
        .query_row(
            "SELECT abs(created_at-unixepoch())<=1 FROM restart_resumes WHERE request='legacy'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(legacy);
    db.execute_batch(
        "INSERT INTO restart_resumes(request,created_at) VALUES('expired',unixepoch()-31*86400);
         INSERT INTO restart_resumes(request) VALUES('new');",
    )
    .unwrap();
    // Keep the v18 assertions above on its original schema and run current startup after upgrading.
    s3b_apply(&mut db, &root, LATEST);
    crate::workspace::startup::run(&db).unwrap();
    assert_eq!(
        strings(&db, "SELECT request FROM restart_resumes ORDER BY request"),
        ["legacy", "new"]
    );
}
