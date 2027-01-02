use super::*;
#[test]
fn remaining_copy_media_placeholder() {
    use crate::language::{pretend_system_language, Language};
    let mut db = rusqlite::Connection::open_in_memory().unwrap();
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    for (lang, expected) in [
        (Language::English, "(Photo or file)"),
        (Language::Korean, "(사진·파일)"),
    ] {
        pretend_system_language(lang);
        let input = serde_json::json!({"items":[{"id":1,"peer":"dm","title":"A","text":"","date":"2026-12-01T09:00:00Z","kind":"dm","hasMedia":true}]});
        let rows = unread(
            crate::artifacts::services::notification("telegram")
                .unwrap()
                .error_grouping()
                .unwrap(),
            &tx,
            "test",
            &input,
        )
        .unwrap();
        assert_eq!(rows[0].body, expected);
    }
}
