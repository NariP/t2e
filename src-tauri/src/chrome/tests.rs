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
        "INSERT INTO threads(id,space,title) VALUES('thread-a','bot-a','Review')",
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
