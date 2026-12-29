use super::*;
use crate::{jobs::with_slot, onboarding::RunnerId, workspace::model::Turn};
use serde_json::json;

#[test]
fn queue_and_decisions_count_unique_visible_conversations() {
    let tmp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(tmp.path().to_owned()).unwrap();
    let db = database(&root.0).unwrap();
    for (space, kind, org) in [
        ("p", "project", "a"),
        ("q", "project", "b"),
        ("bot", "bot", "a"),
    ] {
        db.execute(
            "INSERT INTO spaces(id,kind,name,org) VALUES(?,?,?,?)",
            params![space, kind, space, org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?,?,?)",
            params![space, space, format!("Task {space}")],
        )
        .unwrap();
    }
    for (thread, id) in [("q", "ask1"), ("q", "ask2"), ("bot", "ask3")] {
        db.execute("INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?1,?2,?1,?1,'approval','Review','[]','{}')",params![id,thread]).unwrap();
    }
    let turn = Turn {
        id: "p".into(),
        request: "overview-active".into(),
        text: "Synthetic task".into(),
    };
    with_slot(&root.0, &turn, RunnerId::Claude, false, || {
        let all = summary(&root, None)?;
        assert_eq!(
            (
                all["projects"].as_i64(),
                all["waiting"].as_i64(),
                all["running"].as_i64()
            ),
            (Some(2), Some(2), Some(1))
        );
        let a = summary(&root, Some("a"))?;
        assert_eq!(
            (a["waiting"].as_i64(), a["running"].as_i64()),
            (Some(1), Some(1))
        );
        root.write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["b"],"bots":["bot"]}}),
        )
        .unwrap();
        let all = summary(&root, None)?;
        assert_eq!(all["projects"], 1);
        assert_eq!(all["waiting"], 0);
        assert_eq!(all["running"], 1);
        assert_eq!(all["cards"][0]["thread"], "p");
        assert!(summary(&root, Some("b")).is_err());
        Ok(())
    })
    .unwrap();
    assert_eq!(summary(&root, None).unwrap()["running"], 0);
}

#[test]
fn open_threads_aggregates_journal_notices_and_routines_and_auto_gcs_on_completion() {
    let tmp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(tmp.path().to_owned()).unwrap();
    let mut db = database(&root.0).unwrap();
    crate::inbox::model::setup(&db).unwrap();
    crate::routines::model::install(&db).unwrap();

    db.execute(
        "INSERT INTO spaces(id,kind,name,org) VALUES('proj-a','project','Alpha','a')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES('thr-a','proj-a','Release')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO messages(id,thread_id,role,body) VALUES(77,'thr-a','assistant','Check billing cancel')",
        [],
    )
    .unwrap();

    db.execute(
        "INSERT INTO journal(id,kind,org,project_id,day,tag,title,body,source_message_id,evidence) VALUES
        (1,'todo','a','proj-a','2026-12-13','ops','Cancel subscription','','77',''),
        (2,'todo','a','proj-a','2026-12-12','ops','Finished todo','','77','Done in PR #4'),
        (3,'memo','a','proj-a','2026-12-12','ops','Just a memo','',NULL,'')",
        [],
    )
    .unwrap();

    db.execute(
        "INSERT INTO inbox_sources(id,org,name,config) VALUES
        ('src-slack','a','Slack','{\"name\":\"Slack\",\"service\":\"slack\",\"connector\":\"00000000-0000-0000-0000-000000000001\",\"revision\":1,\"readAction\":\"read\",\"replyAction\":\"reply\",\"target\":\"C1\",\"place\":\"#ops\"}')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO notices(id,inbox_source_id,external,sender,title,body,place,reply_target,attention,important,unread,at,url) VALUES
        (10,'src-slack','ext-10','Alex','Reply on contract','Need signoff','#ops','thread-10',1,1,1,1797100000,'https://example.invalid/msg/10'),
        (11,'src-slack','ext-11','Alex','FYI update','No reply needed','#ops','',0,0,1,1797100000,''),
        (12,'src-slack','ext-12','Alex','Archived reply','Old','#ops','thread-12',1,1,1,1797100000,''),
        (13,'src-slack','ext-13','Alex','Already read reply','Done','#ops','thread-13',1,1,0,1797100000,''),
        (14,'src-slack','ext-14','Alex','Replied thread','Sent','#ops','thread-14',1,1,1,1797100000,'')",
        [],
    )
    .unwrap();
    db.execute("UPDATE notices SET archived=1 WHERE id=12", [])
        .unwrap();
    db.execute(
        "INSERT INTO inbox_replies(ticket,notice_id,body,phase,source_config,reviewed_target) VALUES('tkt-14',14,'Sent ok','sent','{}','thread-14')",
        [],
    )
    .unwrap();

    db.execute(
        "INSERT INTO routines(id,org,definition,enabled,next_at) VALUES
        ('rtn-rem','a','{\"name\":\"Follow up invoice\",\"spaceId\":\"proj-a\",\"options\":{\"runner\":\"claude\",\"model\":\"\",\"effort\":null},\"prompt\":\"Check\",\"sessionId\":\"thr-a\",\"trigger\":{\"kind\":\"clock\",\"at\":1797200000,\"repeat\":\"once\"},\"artifactRef\":null,\"purpose\":\"reminder\"}',1,1797200000),
        ('rtn-task','a','{\"name\":\"Nightly build\",\"spaceId\":\"proj-a\",\"options\":{\"runner\":\"claude\",\"model\":\"\",\"effort\":null},\"prompt\":\"Build\",\"sessionId\":null,\"trigger\":{\"kind\":\"clock\",\"at\":1797200000,\"repeat\":\"daily\"},\"artifactRef\":null,\"purpose\":\"task\"}',1,1797200000),
        ('rtn-off','a','{\"name\":\"Paused reminder\",\"spaceId\":\"proj-a\",\"options\":{\"runner\":\"claude\",\"model\":\"\",\"effort\":null},\"prompt\":\"Check\",\"sessionId\":null,\"trigger\":{\"kind\":\"clock\",\"at\":1797200000,\"repeat\":\"once\"},\"artifactRef\":null,\"purpose\":\"reminder\"}',0,1797200000)",
        [],
    )
    .unwrap();

    let all = summary(&root, None).unwrap();
    let threads = all["openThreads"]
        .as_array()
        .expect("today_overview must include openThreads array");
    assert_eq!(threads.len(), 3, "{threads:?}");

    let journal_item = threads
        .iter()
        .find(|item| item["sourceKind"] == "journal")
        .expect("journal open thread");
    assert_eq!(journal_item["id"], "journal:1");
    assert_eq!(journal_item["org"], "a");
    assert_eq!(journal_item["sourceId"], "1");
    assert_eq!(journal_item["sourceRef"], "msg:#77");
    assert_eq!(journal_item["title"], "Cancel subscription");
    assert_eq!(journal_item["dueAt"], "2026-12-13");
    assert_eq!(journal_item["projectId"], "proj-a");
    assert!(journal_item["routineId"].is_null());

    let notice_item = threads
        .iter()
        .find(|item| item["sourceKind"] == "notice")
        .expect("notice open thread");
    assert_eq!(notice_item["id"], "notice:10");
    assert_eq!(notice_item["org"], "a");
    assert_eq!(notice_item["sourceId"], "10");
    assert_eq!(notice_item["sourceRef"], "https://example.invalid/msg/10");
    assert_eq!(notice_item["title"], "Reply on contract");
    assert!(notice_item["dueAt"].as_str().is_some());

    let routine_item = threads
        .iter()
        .find(|item| item["sourceKind"] == "routine")
        .expect("routine open thread");
    assert_eq!(routine_item["id"], "routine:rtn-rem");
    assert_eq!(routine_item["org"], "a");
    assert_eq!(routine_item["sourceId"], "rtn-rem");
    assert_eq!(routine_item["sourceRef"], "thread:#thr-a");
    assert_eq!(routine_item["title"], "Follow up invoice");
    assert_eq!(routine_item["projectId"], "proj-a");
    assert_eq!(routine_item["routineId"], "rtn-rem");
    assert!(routine_item["dueAt"].as_str().is_some());

    let before_runs = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Deferred)
        .unwrap();
    before_runs.execute("DROP TABLE routine_runs", []).unwrap();
    let old_items = super::open_threads::list(&before_runs, "a", &[]).unwrap();
    assert!(old_items.iter().any(|item| {
        item.id == "routine:rtn-rem"
            && item.project_id.as_deref() == Some("proj-a")
            && item.source_ref == "thread:#thr-a"
    }));
    before_runs.rollback().unwrap();

    db.execute("UPDATE journal SET evidence='Cancelled' WHERE id=1", [])
        .unwrap();
    db.execute("UPDATE notices SET unread=0 WHERE id=10", [])
        .unwrap();
    db.execute("UPDATE routines SET enabled=0 WHERE id='rtn-rem'", [])
        .unwrap();

    let after_gc = summary(&root, None).unwrap();
    assert_eq!(after_gc["openThreads"].as_array().unwrap().len(), 0);
}

#[test]
fn open_threads_excludes_hidden_organizations_under_f15_07_privacy() {
    let tmp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(tmp.path().to_owned()).unwrap();
    let db = database(&root.0).unwrap();
    crate::inbox::model::setup(&db).unwrap();
    crate::routines::model::install(&db).unwrap();

    for (space, org) in [("pa", "a"), ("pb", "b")] {
        db.execute(
            "INSERT INTO spaces(id,kind,name,org) VALUES(?,'project',?,?)",
            params![space, space, org],
        )
        .unwrap();
    }
    db.execute(
        "INSERT INTO journal(id,kind,org,project_id,day,tag,title,body,source_message_id,evidence) VALUES
        (1,'todo','a','pa','2026-12-13','ops','Visible todo','',NULL,''),
        (2,'todo','b','pb','2026-12-13','ops','Hidden org todo','',NULL,'')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO inbox_sources(id,org,name,config) VALUES
        ('sa','a','Slack A','{\"name\":\"Slack A\",\"service\":\"slack\",\"connector\":\"00000000-0000-0000-0000-000000000001\",\"revision\":1,\"readAction\":\"read\",\"replyAction\":\"reply\",\"target\":\"C1\",\"place\":\"#a\"}'),
        ('sb','b','Slack B','{\"name\":\"Slack B\",\"service\":\"slack\",\"connector\":\"00000000-0000-0000-0000-000000000002\",\"revision\":1,\"readAction\":\"read\",\"replyAction\":\"reply\",\"target\":\"C2\",\"place\":\"#b\"}')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO notices(id,inbox_source_id,external,sender,title,body,place,reply_target,attention,important,unread) VALUES
        (1,'sa','e1','Alice','Visible reply','Ping','#a','t1',1,1,1),
        (2,'sb','e2','Bob','Hidden reply','Ping','#b','t2',1,1,1)",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO routines(id,org,definition,enabled,next_at) VALUES
        ('ra','a','{\"name\":\"Visible reminder\",\"spaceId\":\"pa\",\"options\":{\"runner\":\"claude\",\"model\":\"\",\"effort\":null},\"prompt\":\"Check\",\"sessionId\":null,\"trigger\":{\"kind\":\"clock\",\"at\":1797200000,\"repeat\":\"once\"},\"artifactRef\":null,\"purpose\":\"reminder\"}',1,1797200000),
        ('rb','b','{\"name\":\"Hidden reminder\",\"spaceId\":\"pb\",\"options\":{\"runner\":\"claude\",\"model\":\"\",\"effort\":null},\"prompt\":\"Check\",\"sessionId\":null,\"trigger\":{\"kind\":\"clock\",\"at\":1797200000,\"repeat\":\"once\"},\"artifactRef\":null,\"purpose\":\"reminder\"}',1,1797200000)",
        [],
    )
    .unwrap();

    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"organizations":["b"],"bots":[]}}),
    )
    .unwrap();

    let all = summary(&root, None).unwrap();
    let threads = all["openThreads"].as_array().unwrap();
    assert_eq!(threads.len(), 3);
    assert!(threads.iter().all(|item| item["org"] == "a"));

    let direct = crate::today::open_threads::list(&db, "all", &[String::from("b")]).unwrap();
    assert_eq!(direct.len(), 3);
    assert!(direct.iter().all(|item| item.org == "a"));
}

#[test]
fn overview_snapshot_is_bounded_and_uses_only_visible_sources() {
    let tmp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(tmp.path().to_owned()).unwrap();
    let db = database(&root.0).unwrap();
    db.execute_batch(
        "INSERT INTO journal(kind,org,day,tag,title,body) VALUES('todo','b','','','Hidden','')",
    )
    .unwrap();
    for _ in 0..30 {
        db.execute(
            "INSERT INTO journal(kind,org,day,tag,title,body) VALUES('todo','a','','',?,'')",
            ["가".repeat(500)],
        )
        .unwrap();
    }
    let first = summary(&root, Some("a")).unwrap();
    let snapshot = first["openThreadsSnapshot"].as_str().unwrap();
    assert!(snapshot.chars().count() <= 1500);
    assert!(snapshot.contains("unscheduled") && snapshot.contains("journal:#2"));
    assert!(!snapshot.contains("Hidden"));
    assert_eq!(
        snapshot,
        summary(&root, Some("a")).unwrap()["openThreadsSnapshot"]
    );
}

#[test]
fn a_broken_entry_in_the_hidden_lists_does_not_empty_the_overview() {
    let tmp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(tmp.path().to_owned()).unwrap();
    let db = database(&root.0).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('p','project','P','a'),('q','project','Q','b'),('bot','bot','Bot','a'),('shown','bot','Shown','a');
         INSERT INTO threads(id,space_id,title) SELECT id,id,name FROM spaces WHERE id<>'today';",
    )
    .unwrap();
    for lists in [
        json!({"enabled":true,"organizations":["b",null,7],"bots":["bot"]}),
        json!({"enabled":true,"organizations":["b"],"bots":["bot",null,7]}),
    ] {
        root.write("preferences", &json!({ "privacy": lists }))
            .unwrap();
        let all = summary(&root, None).unwrap();
        assert_eq!(all["projects"], 1, "{lists}");
        let mut shown: Vec<_> = all["cards"]
            .as_array()
            .unwrap()
            .iter()
            .map(|card| card["thread"].as_str().unwrap())
            .collect();
        shown.sort_unstable();
        assert_eq!(shown, ["p", "shown"], "{lists}");
    }
}

#[test]
fn localized_overview_has_structured_pending_proposals() {
    let tmp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(tmp.path().to_owned()).unwrap();
    let db = database(&root.0).unwrap();
    db.execute_batch(
        "INSERT INTO today_proposals VALUES(1,'a','Report','pending'),(2,'b','Other','pending');
    INSERT INTO proposal_data VALUES(1,'a','routine','fp','[]','[]');",
    )
    .unwrap();
    let value = build_summary(&root, Some("a"), false, true).unwrap();
    assert_eq!(
        value["pendingProposals"],
        json!([{"id":1,"org":"a","kind":"routine","title":"Report"}])
    );
    let overview: TodayOverview = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(serde_json::to_value(overview).unwrap(), value);
}
