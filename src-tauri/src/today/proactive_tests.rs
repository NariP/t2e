use super::*;
use crate::test_support::profile_database;

fn fixture() -> (tempfile::TempDir, ProfileRoot, Connection) {
    let (tmp, db) = profile_database();
    let root = ProfileRoot::open(tmp.path().to_owned()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES
        ('ta','today','Today','a'),('p','project','Target','a'),
        ('q','project','Sibling','a'),('b','project','Foreign','b'),
        ('private','project','Private','personal');
        INSERT INTO threads(id,space_id,title) VALUES
        ('talk','ta','Plan'),('work','p','Work'),('other','q','Other'),('foreign','b','Foreign'),('global','today','Global');
        INSERT INTO messages(id,thread_id,role,body) VALUES
        (10,'talk','user','Launch the demo'),(11,'talk','assistant','Prepare a build'),
        (12,'talk','user','Unselected'),(13,'foreign','user','Foreign goal'),
        (14,'talk','error','Tool error'),(15,'global','user','Global goal');
        INSERT INTO journal(id,kind,org,project_id,day,tag,title,body,source_message_id) VALUES
        (1,'todo','a','p','2026-01-01','','Build','',10),
        (2,'todo','a','q','2026-01-01','','Sibling','',NULL),
        (3,'todo','b','b','2026-01-01','','Foreign','',13),
        (4,'todo','personal','private','2026-01-01','','Private','',NULL),
        (5,'todo','a',NULL,'','','Linked','',11);").unwrap();
    (tmp, root, db)
}

fn act(db: &mut Connection, org: &str, args: Value) -> Result<Value> {
    dispatch(db, org, serde_json::from_value(args).map_err(err)?)
}

#[test]
fn reconciliation_closes_only_proven_sources_in_their_organization() {
    let (_tmp, root, db) = fixture();
    crate::inbox::model::setup(&db).unwrap();
    db.execute_batch("INSERT INTO inbox_sources(id,org,name,config) VALUES('feed','a','Feed','{}');
        INSERT INTO notices(id,inbox_source_id,external,sender,title,body,place,reply_target,attention,important)
        VALUES(8,'feed','n','Sender','Review','','','','1',1);
        INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES('j','talk','work','Deploy');").unwrap();
    let initial = overview::summary(&root, Some("a")).unwrap();
    assert!(initial["openThreads"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["id"] == "job:j"));
    db.execute_batch(
        "INSERT INTO open_threads(org,source_ref) VALUES
        ('b','notice:8'),('personal','journal:1'),('b','job:j'),('a','job:missing');
        UPDATE journal SET evidence='Done' WHERE id=1;
        UPDATE notices SET archived=1 WHERE id=8;
        UPDATE tasks SET state='done' WHERE request='j';",
    )
    .unwrap();
    for _ in 0..2 {
        let after = overview::summary(&root, None).unwrap();
        assert_eq!(after["openThreads"].as_array().unwrap().len(), 4);
        let resolved = resolved_sources(&db);
        assert_eq!(resolved, ["a/job:j", "a/journal:1", "a/notice:8"]);
    }
}

#[test]
fn snooze_is_scoped_persistent_and_expires_before_the_list_limit() {
    let (_tmp, root, mut db) = fixture();
    let snooze = json!({"kind":"snoozeOpenThread","id":"journal:1","snoozeUntil":chrono::Utc::now().timestamp()+600});
    assert!(act(&mut db, "b", snooze.clone()).is_err());
    act(&mut db, "a", snooze).unwrap();
    let summary = overview::summary(&root, Some("a")).unwrap();
    assert!(!summary["openThreadsSnapshot"]
        .as_str()
        .unwrap()
        .contains("Build"));
    assert_eq!(summary["openThreads"].as_array().unwrap().len(), 2);
    assert_eq!(
        summary["openThreadBuckets"]["unscheduled"],
        json!(["journal:5"])
    );
    db.execute_batch("WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<48)
        INSERT INTO journal(kind,org,day,tag,title,body) SELECT 'todo','a','2026-01-02','','Extra','' FROM nums;").unwrap();
    let page = open_threads::list(&db, "a", &[]).unwrap();
    assert_eq!(page.len(), 50);
    assert!(page.iter().any(|i| i.id == "journal:5"));
    db.execute(
        "UPDATE open_threads SET snooze_until=unixepoch() WHERE source_ref='journal:1'",
        [],
    )
    .unwrap();
    let page = open_threads::list(&db, "a", &[]).unwrap();
    assert_eq!(page[0].id, "journal:1");
    assert_eq!(page.len(), 50);
}

#[test]
fn handoff_distills_only_selected_messages_and_related_items() {
    let (_tmp, _root, mut db) = fixture();
    db.execute(
        "UPDATE messages SET body=body||? WHERE id=10",
        ["가".repeat(2000)],
    )
    .unwrap();
    let packet = act(
        &mut db,
        "a",
        json!({"kind":"continueInProject","thread":"talk","project":"p","messageIds":[11,10,11]}),
    )
    .unwrap();
    assert_eq!(packet["citations"], json!(["[#10]", "[#11]"]));
    assert!(packet["goal"].as_str().unwrap().starts_with("Launch"));
    let body = packet["body"].as_str().unwrap();
    assert!(body.chars().count() <= 1500);
    for included in [
        "Launch",
        "Prepare a build",
        "[#10]",
        "[#11]",
        "Build",
        "Linked",
    ] {
        assert!(body.contains(included), "{body}");
    }
    for excluded in ["Unselected", "Sibling", "Foreign", "Private", "Tool error"] {
        assert!(!body.contains(excluded), "{body}");
    }
}

#[test]
fn handoff_rejects_wrong_org_project_and_untrusted_citations() {
    let (_tmp, _root, mut db) = fixture();
    for (org, thread, project, id) in [
        ("a", "talk", "b", 10),
        ("b", "talk", "b", 10),
        ("a", "talk", "private", 10),
        ("a", "talk", "p", 13),
        ("a", "talk", "p", 14),
        ("a", "work", "p", 10),
        ("all", "global", "p", 15),
        ("a", "talk", "ta", 10),
    ] {
        assert!(act(
            &mut db,
            org,
            json!({"kind":"continueInProject","thread":thread,"project":project,"messageIds":[id]})
        )
        .is_err());
    }
}

#[test]
fn due_groups_use_local_midnight_for_dates_and_instant_for_timed_items() {
    let now = chrono::DateTime::parse_from_rfc3339("2026-01-02T00:01:00+09:00").unwrap();
    let items = [
        "2026-01-01",
        "2026-01-01T15:00:00Z",
        "2026-01-02",
        "2026-01-01T15:01:00Z",
        "2026-01-02T15:00:00Z",
        "invalid",
        "",
    ]
    .into_iter()
    .enumerate()
    .map(|(n, due)| open_threads::OpenThreadItem {
        id: n.to_string(),
        org: "a".into(),
        source_kind: "journal".into(),
        source_id: n.to_string(),
        source_ref: format!("journal:#{n}"),
        title: format!("Item {n}"),
        due_at: (!due.is_empty()).then(|| due.into()),
        project_id: None,
        routine_id: None,
    })
    .collect::<Vec<_>>();
    let groups = open_threads::group_by_due_bucket(&items, now);
    for (bucket, ids) in [
        ("overdue", vec!["0", "1"]),
        ("due_today", vec!["2", "3"]),
        ("upcoming", vec!["4"]),
        ("unscheduled", vec!["5", "6"]),
    ] {
        assert_eq!(
            groups[bucket]
                .iter()
                .map(|i| i.id.as_str())
                .collect::<Vec<_>>(),
            ids
        );
    }
}

#[test]
fn briefing_handoff_requires_explicit_org_for_global_today_and_uses_current_thread() {
    let (_tmp, root, db) = fixture();
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let briefing = |args| {
        crate::workspace::tools::call(
            &crate::workspace::tools::Context {
                db: &db,
                root: &root.0,
                thread: "global",
                options: &options,
                notify: &|_| {},
                read_only: true,
            },
            "briefing",
            &args,
        )
    };
    assert!(briefing(json!({"targetProject":"p"}))["error"].is_string());
    assert!(
        briefing(json!({"org":"a","targetProject":"p","messageIds":[10]}))["error"].is_string()
    );
    let result = briefing(json!({"org":"a","targetProject":"p","messageIds":[15]}));
    assert_eq!(result["citations"], json!(["[#15]"]), "{result}");
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"organizations":["a"]}}),
    )
    .unwrap();
    assert!(briefing(json!({"org":"a","targetProject":"p"}))["error"].is_string());
}

#[test]
fn hidden_bot_assignments_are_absent_from_the_overview_and_handoff() {
    let (_tmp, root, mut db) = fixture();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('hidden','bot','Hidden','a');
    INSERT INTO threads(id,space_id,title) VALUES('bot-thread','hidden','Hidden');
    INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES('hidden-job','bot-thread','work','Hidden task');").unwrap();
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"bots":["hidden"]}}),
    )
    .unwrap();
    let result = overview::summary(&root, Some("a")).unwrap();
    assert!(!result.to_string().contains("Hidden task"));
    assert!(!open_threads::list(&db, "a", &[])
        .unwrap()
        .iter()
        .any(|i| i.id == "job:hidden-job"));
    let action =
        serde_json::from_value(json!({"kind":"continueInProject","thread":"talk","project":"p"}))
            .unwrap();
    let packet = dispatch_visible(&mut db, "a", action, &["hidden".into()]).unwrap();
    assert!(!packet.to_string().contains("Hidden task"));
}

#[test]
fn completed_public_todo_and_delegated_run_ids_match_only_their_owner() {
    let (_tmp, root, db) = fixture();
    crate::jobs::prepare_overview(&db).unwrap();
    db.execute_batch(r#"CREATE TABLE IF NOT EXISTS renderer_journal(entry INTEGER PRIMARY KEY,public_id TEXT UNIQUE NOT NULL,metadata TEXT NOT NULL);
        INSERT INTO renderer_journal VALUES(1,'external-todo','{}');
        INSERT INTO run_jobs(id,thread_id,record) VALUES
            ('done','work','{"state":"succeeded","nextAt":1}'),
            ('failed','work','{"state":"failed","nextAt":1}');
        INSERT INTO open_threads(org,source_ref) VALUES
            ('a','todo:external-todo'),('a','job:done'),('a','job:failed'),
            ('personal','job:done'),('b','todo:external-todo');
        UPDATE journal SET evidence='Verified' WHERE id=1;"#).unwrap();
    overview::summary(&root, None).unwrap();
    let resolved = resolved_sources(&db);
    assert_eq!(resolved, ["a/job:done", "a/todo:external-todo"]);
}

fn resolved_sources(db: &Connection) -> Vec<String> {
    db.prepare(
        "SELECT org||'/'||source_ref FROM open_threads
         WHERE state='resolved' ORDER BY source_ref",
    )
    .unwrap()
    .query_map([], |r| r.get(0))
    .unwrap()
    .collect::<rusqlite::Result<_>>()
    .unwrap()
}
