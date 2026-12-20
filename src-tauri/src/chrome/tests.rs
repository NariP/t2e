use super::*;
use rusqlite::params;
#[test]
fn a_conversation_group_is_scoped_to_its_live_visible_space() {
    let dir = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(dir.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org) VALUES('bot-a','bot','A','personal')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES('thread-a','bot-a','Review')",
        [],
    )
    .unwrap();
    let (key, title) = conversation_group(dir.path(), "personal", "thread-a").unwrap();
    assert_eq!(title, "Review");
    assert_eq!(key.len(), 64);
    assert!(conversation_group(dir.path(), "work", "thread-a").is_err());
    ProfileRoot(dir.path().to_owned())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"bots":["bot-a"],"organizations":[]}}),
        )
        .unwrap();
    assert!(conversation_group(dir.path(), "personal", "thread-a").is_err());
    ProfileRoot(dir.path().to_owned())
        .write("preferences", &json!({}))
        .unwrap();
    db.execute(
        "UPDATE threads SET archived=1 WHERE id=?",
        params!["thread-a"],
    )
    .unwrap();
    assert!(conversation_group(dir.path(), "personal", "thread-a").is_err());
}

#[test]
fn p78_today_groups_require_a_visible_organization() {
    let dir = tempfile::tempdir().unwrap();
    let profile = ProfileRoot(dir.path().into());
    profile
        .write(
            "organizations",
            &json!({"organizations":[{"id":"team"},{"id":"other"},{"id":"hidden"}]}),
        )
        .unwrap();
    profile
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["hidden"]}}),
        )
        .unwrap();
    let db = crate::workspace::model::database(dir.path()).unwrap();
    let id = crate::workspace::model::new_thread(&db, "today", "Overview").unwrap();
    let group = |org| conversation_group(dir.path(), org, &id);
    assert_ne!(group("team").unwrap().0, group("other").unwrap().0);
    for org in ["", "all", "unknown", "hidden"] {
        assert!(group(org).is_err());
    }
}
