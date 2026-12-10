use super::*;
use serde_json::json;
#[test]
fn pending_bubbles_and_counts_only_use_visible_live_conversations() {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(dir.path().to_path_buf()).unwrap();
    let db = crate::workspace::model::database(&root.0).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('bot-a','bot','A','work'),('bot-b','bot','B','work'),('project','project','P','personal'); INSERT INTO threads(id,space,title) VALUES('a','bot-a','Allowed'),('b','bot-b','Hidden bot'),('p','project','Hidden org'); CREATE TABLE run_jobs(id TEXT PRIMARY KEY,thread TEXT,record TEXT); INSERT INTO run_jobs VALUES('1','a','{\"state\":\"running\"}'),('2','p','{\"state\":\"running\"}'),('3','b','{\"state\":\"running\"}');").unwrap();
    let queue = Pet::default();
    for id in ["a", "b", "p"] {
        queue.track(id, true).unwrap();
    }
    assert_eq!(snapshot(&root, &queue).unwrap()["working"], 3);
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"organizations":["personal"],"bots":["bot-b"]}}),
    )
    .unwrap();
    let value = snapshot(&root, &queue).unwrap();
    assert_eq!(value["working"], 1);
    assert_eq!(value["waiting"].as_array().unwrap().len(), 1);
    assert_eq!(value["waiting"][0]["id"], "a");
    assert!(target(&root, &queue, "p").is_err());
    assert!(target(&root, &queue, "b").is_err());
    queue.track("a", false).unwrap();
    assert!(target(&root, &queue, "a").is_err());
}
#[test]
fn native_pet_commands_require_the_exact_separately_installed_bundle() {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(dir.path().to_path_buf()).unwrap();
    assert!(require(&root).is_err());
    let mut bundle = spec().unwrap();
    bundle["manifest"]["headers"] = json!([]);
    crate::artifacts::handle(
        &root.0,
        json!({"op":"install","context":null,"origin":"local:pet-test","bundle":bundle}),
    )
    .unwrap();
    assert!(require(&root).is_err());
    crate::artifacts::handle(&root.0,json!({"op":"install","context":null,"origin":"local:pet-official","bundle":spec().unwrap()})).unwrap();
    assert!(require(&root).is_ok());
}

#[test]
fn only_local_pet_ui_may_drag_review_or_read_bubble_information() {
    let local = url::Url::parse("tauri://localhost/index.html?pet=1").unwrap();
    let remote = url::Url::parse("https://example.test").unwrap();
    for action in ["pet_drag", "pet_open", "pet_status"] {
        assert!(permits("desktop-pet", action, &local, false));
        assert!(!permits("desktop-pet", action, &remote, false));
        assert!(!permits("browser-child", action, &local, false));
    }
    for action in [
        "write_profile_section",
        "pet_set",
        "pet_track",
        "workspace_run",
        "run_artifact_action",
    ] {
        assert!(!permits("desktop-pet", action, &local, false));
        assert!(permits("main", action, &local, false));
        assert!(!permits("main", action, &remote, false));
    }
}
