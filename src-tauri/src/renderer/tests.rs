use super::*;
#[test]
fn renderer_rows_survive_reopen_and_reject_stale_writes() {
    let temp = tempfile::tempdir().unwrap();
    let root = ProfileRoot(temp.path().to_owned());
    let id = uuid::Uuid::new_v4().to_string();
    let row = json!({"id":id,"org":"personal","projectId":"","kind":"memo","date":"2026-12-10","title":"Original","content":"note","done":false});
    let mut db = database(&root.0).unwrap();
    change(&mut db, "journal", &id, Some(row.clone()), None).unwrap();
    drop(db);
    let mut db = database(&root.0).unwrap();
    let stored = read(&db, "journal").unwrap()[0].clone();
    assert_eq!(stored["id"], id);
    assert_eq!(
        db.query_row("SELECT body FROM journal", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "note"
    );
    db.execute("UPDATE journal SET body='edited elsewhere'", [])
        .unwrap();
    assert!(change(&mut db, "journal", &id, None, Some(stored)).is_err());
    assert_eq!(
        read(&db, "journal").unwrap()[0]["content"],
        "edited elsewhere"
    );
}
