use super::*;

#[test]
fn s3c_deployment_preserves_attempts_and_requires_json() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 18);
    db.execute(
        "INSERT INTO deployment_cache(key,value) VALUES('attempt',json_object('state','unconfirmed'))",
        [],
    ).unwrap();
    s3b_apply(&mut db, &root, 19);
    assert_s3c_strict(&db, "deployment_cache");
    assert_eq!(
        strings(
            &db,
            "SELECT key||':'||json_extract(value,'$.state') FROM deployment_cache"
        ),
        ["attempt:unconfirmed"]
    );
    assert!(db
        .execute(
            "INSERT INTO deployment_cache(key,value) VALUES('bad','')",
            []
        )
        .is_err());
}

#[test]
fn s3c_incompatible_rows_are_left_in_the_original_schema_and_backup() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 18);
    db.execute_batch(
        "INSERT INTO deployment_cache(key,value) VALUES('good','{}'),('bad','not json');",
    )
    .unwrap();
    let schema_before = strings(
        &db,
        "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
    );
    let failure = apply_fixture(&mut db, root.path(), &fixture_steps()).unwrap_err();
    assert!(failure.contains("deployment_cache"), "{failure}");
    assert_eq!(version(&db).unwrap(), 18);
    assert_eq!(
        strings(
            &db,
            "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name"
        ),
        schema_before
    );
    let rows = "SELECT key||':'||value FROM deployment_cache ORDER BY key";
    assert_eq!(strings(&db, rows), ["bad:not json", "good:{}"]);
    let saved = Connection::open(root.path().join("backups/workspace.pre-v19.sqlite3")).unwrap();
    assert_eq!(version(&saved).unwrap(), 18);
    assert_eq!(strings(&saved, rows), ["bad:not json", "good:{}"]);
}
