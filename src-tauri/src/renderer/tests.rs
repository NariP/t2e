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

#[test]
fn journal_accepts_legacy_state_and_stores_the_canonical_key() {
    let (_profile, mut db) = crate::test_support::profile_database();
    let id = uuid::Uuid::new_v4().to_string();
    let mut old = json!({"id":id,"org":"personal","projectId":"","kind":"todo","date":"2026-12-10",
        "title":"Fixture","content":"note","done":false,"status":"waiting"});
    let values = change(&mut db, "journal", &id, Some(old.clone()), None).unwrap();
    assert_eq!(values[0]["state"], "waiting");
    assert!(values[0].get("status").is_none());
    let mut expected = values[0].clone();
    expected["status"] = expected.as_object_mut().unwrap().remove("state").unwrap();
    old["status"] = json!("in-progress");
    let after = change(&mut db, "journal", &id, Some(old), Some(expected)).unwrap();
    assert_eq!(after[0]["state"], "in-progress");
    assert!(after[0].get("status").is_none());
}

#[test]
fn app_data_errors_follow_the_display_language() {
    let refusals = |language: &str| {
        let temp = tempfile::tempdir().unwrap();
        let root = ProfileRoot(temp.path().to_owned());
        root.write("onboarding", &json!({ "language": language }))
            .unwrap();
        let mut db = database(&root.0).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let both = json!({"id":id,"state":"waiting","status":"done"});
        [
            read(&db, "bad key!").unwrap_err(),
            put(&db, "journal", &json!([])).unwrap_err(),
            change(&mut db, "journal", &id, Some(both), None).unwrap_err(),
            change(
                &mut db,
                "notes",
                "not-a-uuid",
                Some(json!({"id":"x"})),
                None,
            )
            .unwrap_err(),
        ]
    };
    assert_eq!(
        refusals("en"),
        [
            "Check the save name.",
            "Choose a single Journal entry.",
            "The entry has two different states. Check it again.",
            "The entry ID or size is not valid.",
        ]
    );
    assert_eq!(
        refusals("ko"),
        [
            "저장 이름을 확인해 주세요.",
            "일지의 개별 기록을 선택해 주세요.",
            "기록 상태가 서로 다릅니다. 다시 확인해 주세요.",
            "기록 ID 또는 크기 오류",
        ]
    );
}
