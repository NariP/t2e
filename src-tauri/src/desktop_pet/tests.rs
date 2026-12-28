use super::*;
use serde_json::json;
#[test]
fn pending_bubbles_and_counts_only_use_visible_live_conversations() {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(dir.path().to_path_buf()).unwrap();
    let db = crate::workspace::model::database(&root.0).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('bot-a','bot','A','work'),('bot-b','bot','B','work'),('project','project','P','personal'); INSERT INTO threads(id,space_id,title) VALUES('a','bot-a','Allowed'),('b','bot-b','Hidden bot'),('p','project','Hidden org'); INSERT INTO run_jobs(id,thread_id,record) VALUES('1','a','{\"state\":\"running\",\"nextAt\":0}'),('2','p','{\"state\":\"running\",\"nextAt\":0}'),('3','b','{\"state\":\"running\",\"nextAt\":0}');").unwrap();
    db.execute_batch("INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('da','a','da','da','approval','Allow?','[]','{}'),('db','b','db','db','approval','Allow?','[]','{}'),('dp','p','dp','dp','approval','Allow?','[]','{}');").unwrap();
    assert_eq!(snapshot(&root).unwrap()["working"], 3);
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"organizations":["personal"],"bots":["bot-b"]}}),
    )
    .unwrap();
    let value = snapshot(&root).unwrap();
    assert_eq!(value["working"], 1);
    assert_eq!(value["waiting"].as_array().unwrap().len(), 1);
    assert_eq!(value["waiting"][0]["id"], "a");
    assert!(target(&root, "p").is_err());
    assert!(target(&root, "b").is_err());
    assert_eq!(target(&root, "a").unwrap()["title"], "Allowed");
    db.execute(
        "UPDATE thread_decisions SET state='answered' WHERE id='da'",
        [],
    )
    .unwrap();
    assert!(target(&root, "a").is_err());
}
#[test]
fn native_pet_commands_succeed_without_an_installed_bundle() {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(dir.path().to_path_buf()).unwrap();
    assert!(require(&root).is_ok());
}

#[test]
fn only_local_pet_ui_may_drag_review_or_read_bubble_information() {
    let local = url::Url::parse("tauri://localhost/index.html?pet=1").unwrap();
    let remote = url::Url::parse("https://example.test").unwrap();
    for action in [
        "read_language_pack",
        "pet_drag",
        "pet_open",
        "pet_status",
        "change_events_active",
    ] {
        assert!(permits("desktop-pet", action, &local, false));
        assert!(!permits("desktop-pet", action, &remote, false));
        assert!(!permits("browser-child", action, &local, false));
    }
    for action in [
        "write_profile_section",
        "pet_set",
        "workspace_run",
        "run_artifact_action",
    ] {
        assert!(!permits("desktop-pet", action, &local, false));
        assert!(permits("main", action, &local, false));
        assert!(!permits("main", action, &remote, false));
    }
}

#[test]
fn a_broken_entry_in_the_hidden_lists_keeps_today_conversations_visible() {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(dir.path().to_path_buf()).unwrap();
    let db = crate::workspace::model::database(&root.0).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('bot','bot','Bot','work');
         INSERT INTO threads(id,space_id,title) VALUES('t','today','Today'),('b','bot','Bot');",
    )
    .unwrap();
    db.execute_batch("INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('dt','t','dt','dt','approval','Allow?','[]','{}'),('db','b','db','db','approval','Allow?','[]','{}');").unwrap();
    let waiting = |lists: Value| -> Vec<String> {
        root.write("preferences", &json!({ "privacy": lists }))
            .unwrap();
        snapshot(&root).unwrap()["waiting"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["id"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(
        waiting(json!({"enabled":true,"organizations":[null],"bots":[7]})),
        ["b", "t"]
    );
    assert_eq!(
        waiting(json!({"enabled":true,"organizations":[null],"bots":["bot",null]})),
        Vec::<String>::new()
    );
    for single in [
        json!({"enabled":true,"organizations":"work","bots":[]}),
        json!({"enabled":true,"organizations":[],"bots":"bot"}),
    ] {
        assert!(!waiting(single.clone()).contains(&"b".into()), "{single}");
    }
}
