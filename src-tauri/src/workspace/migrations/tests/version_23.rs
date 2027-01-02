use super::*;

#[test]
fn s3c_usage_preserves_limits() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 22);
    db.execute(
        "INSERT INTO usage_limits(provider,profile_id,bucket,used,reset,seen) VALUES('claude','fixture','test',0.25,100,90)",
        [],
    ).unwrap();
    s3b_apply(&mut db, &root, 23);
    assert_s3c_strict(&db, "usage_limits");
    assert_eq!(strings(&db,"SELECT provider||':'||profile_id||':'||bucket||':'||used||':'||reset||':'||seen FROM usage_limits"), ["claude:fixture:test:0.25:100:90"]);
}
