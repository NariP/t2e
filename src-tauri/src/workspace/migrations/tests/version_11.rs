use super::*;

#[test]
fn s3b_migration_v11_preserves_disabled_workers_as_a_flag() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 10);
    db.execute("INSERT INTO disabled_workers(id) VALUES('a')", [])
        .unwrap();
    s3b_apply(&mut db, &root, 11);
    assert_s3b_flag(
        &db,
        "disabled_workers",
        "worker_hosts",
        "id",
        "disabled",
        "'a'",
    );
}
