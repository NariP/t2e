use super::*;

#[test]
fn s3b_migration_v14_preserves_pair_precedence_and_legacy_defaults() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 13);
    db.execute_batch(
        "INSERT INTO peer_reviews(request,thread,selection,snapshot,stage) VALUES
            ('default','a','[]','{}','first'),('order','a','[]','{}','first'),
            ('pair','a','[]','{}','first');
         INSERT INTO peer_review_order(request,first_reviewer) VALUES
            ('order','codex'),('pair','claude');
         INSERT INTO peer_review_pair(request,first_reviewer,second_reviewer)
            VALUES('pair','gemini','claude');",
    )
    .unwrap();
    s3b_apply(&mut db, &root, 14);
    assert_eq!(
        strings(&db, "SELECT request||':'||first_reviewer||':'||second_reviewer FROM peer_reviews ORDER BY request"),
        ["default:claude:codex", "order:codex:claude", "pair:gemini:claude"]
    );
    assert!(shape(&db)
        .iter()
        .all(|sql| !sql.contains("peer_review_order") && !sql.contains("peer_review_pair")));
}
