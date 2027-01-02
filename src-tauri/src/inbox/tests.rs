use super::model::*;
use crate::test_support::day;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use tempfile::tempdir;

fn profile() -> (tempfile::TempDir, Connection) {
    let dir = tempdir().unwrap();
    let db = crate::workspace::model::database(dir.path()).unwrap();
    (dir, db)
}
fn action(db: &mut Connection, input: Value) -> Value {
    dispatch_on(db, serde_json::from_value(input).unwrap(), day()).unwrap()
}
fn source(db: &mut Connection, org: &str) -> String {
    let v = action(
        db,
        json!({"kind":"saveSource","organization":org,"name":"Channel inbox","service":"slack","connector":"fd86508a-e822-4106-a473-5dc073f47777","revision":2,"readAction":"history","replyAction":"reply","account":null,"target":"channel-id","place":"Support"}),
    );
    v["id"].as_str().unwrap().into()
}
fn sample(n: usize) -> Value {
    json!({"messages":[{"ts":format!("evt{n}"),"user":"Guest","text":format!("Question {n}?"),"thread_ts":"thread"}]})
}
fn notices(db: &mut Connection, org: &str) -> Vec<Value> {
    action(db,json!({"kind":"list","organization":org,"search":"","unread":false,"includeHidden":true,"offset":0})).as_array().unwrap().clone()
}
fn ingest(db: &mut Connection, org: &str, id: &str, data: &Value) -> Result<usize> {
    super::model::ingest_on(db, org, id, data, day())
}

#[test]
fn calendar_snapshot_replaces_only_its_membership_for_the_requested_local_day() {
    let (_dir, mut db) = profile();
    let org = "personal";
    let source = action(
        &mut db,
        json!({"kind":"saveSource","organization":org,"name":"My calendars","service":"calendar","connector":"fd86508a-e822-4106-a473-5dc073f47777","revision":1,"readAction":"today","replyAction":null,"account":null,"target":"","place":""}),
    );
    let id = source["id"].as_str().unwrap();
    let day = day();
    let event = |calendar: &str| json!({"calendarId":calendar,"eventId":"meeting","summary":calendar,"start":{"date":day.to_string()}});
    let both = json!({"events":[event("Team"),event("Personal")]});
    super::model::ingest_on(&mut db, org, id, &both, day).unwrap();
    let rows = notices(&mut db, org);
    assert_eq!(rows.len(), 2);
    assert!(rows
        .iter()
        .all(|r| r["body"].as_str().unwrap().contains("All day") && r["canReply"] == false));
    let kept = rows.iter().find(|r| r["title"] == "Team").unwrap()["id"].clone();
    let todo = action(
        &mut db,
        json!({"kind":"todo","organization":org,"id":kept,"day":day.to_string()}),
    );
    assert!(super::model::ingest_on(
        &mut db,
        org,
        id,
        &json!({"events":[event("Other"),{}]}),
        day
    )
    .is_err());
    assert_eq!(notices(&mut db, org).len(), 2);
    super::model::ingest_on(&mut db, org, id, &json!({"events":[event("Team")]}), day).unwrap();
    let remaining = notices(&mut db, org);
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0]["id"], kept);
    assert_eq!(remaining[0]["todo"], todo["id"]);
    super::model::ingest_on(&mut db, org, id, &both, day.pred_opt().unwrap()).unwrap();
    assert!(notices(&mut db, org).is_empty());
    super::model::ingest_on(&mut db, org, id, &json!({"events":[]}), day).unwrap();
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM journal WHERE id=?",
            [todo["id"].as_i64().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn calendar_agenda_deduplicates_across_visible_sources_and_keeps_the_original_event_time() {
    let (_dir, mut db) = profile();
    let day = day();
    let make = |db: &mut Connection, org: &str| {
        action(db,json!({"kind":"saveSource","organization":org,"name":org,"service":"calendar","connector":"fd86508a-e822-4106-a473-5dc073f47777","revision":1,"readAction":"today","replyAction":null,"account":null,"target":"","place":""}))["id"].as_str().unwrap().to_string()
    };
    let a = make(&mut db, "personal");
    let b = make(&mut db, "work");
    let read = |db: &Connection, orgs: &[&str]| {
        super::calendar::agenda(
            db,
            &orgs.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            day,
        )
        .unwrap()
    };
    assert_eq!(read(&db, &["personal"])["unavailable"], json!(["personal"]));
    let event = |id: &str, time: &str| json!({"calendarId":"common","eventId":id,"summary":id,"start":{"dateTime":time}});
    let first = event("Previously started", "2026-12-07T23:00:00+09:00");
    let last = event("Afternoon", "2026-12-09T12:00:00+09:00");
    super::model::ingest_on(
        &mut db,
        "personal",
        &a,
        &json!({"events":[last,first]}),
        day,
    )
    .unwrap();
    super::model::ingest_on(&mut db, "work", &b, &json!({"events":[first]}), day).unwrap();
    let all = read(&db, &["personal", "work"]);
    assert_eq!(all["events"].as_array().unwrap().len(), 2);
    assert_eq!(all["events"][0]["title"], "Previously started");
    assert_eq!(all["events"][1]["title"], "Afternoon");
    assert_eq!(read(&db, &["work"])["events"].as_array().unwrap().len(), 1);
    super::calendar::status(&db, &a, day, false).unwrap();
    let partial = read(&db, &["personal", "work"]);
    assert_eq!(partial["unavailable"], json!(["personal"]));
    assert_eq!(partial["events"].as_array().unwrap().len(), 1);
    assert!(read(&db, &["unrelated"])["events"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[test]
fn source_dedup_search_precedence_project_and_feedback_preserve_organization_boundaries() {
    let (_p, mut db) = profile();
    let a = source(&mut db, "personal");
    let b = source(&mut db, "other");
    for n in 0..6 {
        ingest(&mut db, "personal", &a, &sample(n)).unwrap();
    }
    ingest(&mut db, "personal", &a, &sample(0)).unwrap();
    ingest(&mut db, "other", &b, &sample(1)).unwrap();
    assert!(ingest(&mut db, "other", &a, &sample(4)).is_err());
    assert_eq!(notices(&mut db, "personal").len(), 6);
    assert_eq!(notices(&mut db, "other").len(), 1);
    let rows = notices(&mut db, "personal");
    for row in rows.iter().take(5) {
        action(
            &mut db,
            json!({"kind":"mark","organization":"personal","id":row["id"],"action":"skip"}),
        );
    }
    assert_eq!(notices(&mut db, "personal")[0]["adjustment"], -15);
    action(
        &mut db,
        json!({"kind":"rule","organization":"personal","field":"place","term":"Support","label":"hide"}),
    );
    assert!(notices(&mut db, "personal")
        .iter()
        .all(|n| n["bucket"] == "hide"));
    assert_ne!(notices(&mut db, "other")[0]["bucket"], "hide");
    action(
        &mut db,
        json!({"kind":"rule","organization":"personal","field":"subject","term":"Question 1","label":"important"}),
    );
    let one = action(
        &mut db,
        json!({"kind":"list","organization":"personal","search":"Question 1","unread":false,"includeHidden":true,"offset":0}),
    );
    assert_eq!(one[0]["bucket"], "important");
}
#[test]
fn approved_replies_send_once_and_cancel_sends_nothing() {
    let (_p, mut db) = profile();
    let src = source(&mut db, "personal");
    ingest(&mut db, "personal", &src, &sample(1)).unwrap();
    let row = notices(&mut db, "personal").pop().unwrap();
    let request =
        json!({"kind":"draftReply","organization":"personal","id":row["id"],"text":"A reply"});
    let offer = action(&mut db, request.clone());
    let ticket = offer["ticket"].as_str().unwrap();
    action(
        &mut db,
        json!({"kind":"cancelReply","organization":"personal","ticket":ticket}),
    );
    let mut calls = 0;
    assert!(submit_reply(&mut db, "personal", ticket, |_| {
        calls += 1;
        Ok(json!({"ok":true}))
    })
    .is_err());
    let next = action(&mut db, request);
    let token = next["ticket"].as_str().unwrap();
    assert!(submit_reply(&mut db, "foreign", token, |_| {
        calls += 1;
        Ok(Value::Null)
    })
    .is_err());
    submit_reply(&mut db, "personal", token, |call| {
        calls += 1;
        assert_eq!(
            call["body"],
            json!({"channel":"channel-id","thread_ts":"thread","text":"A reply"})
        );
        assert_eq!(call["confirmed"], true);
        Ok(json!({"ok":true}))
    })
    .unwrap();
    assert!(submit_reply(&mut db, "personal", token, |_| {
        calls += 1;
        Ok(Value::Null)
    })
    .is_err());
    assert_eq!(calls, 1);
}
#[test]
fn task_conversion_is_atomic_and_source_marks_survive_resync() {
    let (_p, mut db) = profile();
    let src = source(&mut db, "work");
    ingest(&mut db, "work", &src, &sample(2)).unwrap();
    let id = notices(&mut db, "work")[0]["id"].as_i64().unwrap();
    let request = json!({"kind":"todo","organization":"work","id":id,"day":"2026-12-09"});
    assert_eq!(action(&mut db, request.clone()), action(&mut db, request));
    ingest(&mut db, "work", &src, &sample(2)).unwrap();
    assert_eq!(notices(&mut db, "work")[0]["unread"], false);
    let actual: i64 = db
        .query_row(
            "SELECT count(*) FROM journal WHERE kind='todo' AND org='work'",
            params![],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(actual, 1);
}

#[test]
fn today_shows_only_unread_visible_titles_and_counts_by_bucket_with_a_per_bucket_limit() {
    let (_dir, mut db) = profile();
    let org = "personal";
    let src = source(&mut db, org);
    let foreign = source(&mut db, "work");
    ingest(&mut db, "work", &foreign, &sample(600)).unwrap();
    for n in 0..7 {
        ingest(&mut db, org, &src, &sample(n)).unwrap();
    }
    let id = notices(&mut db, org)[0]["id"].clone();
    action(
        &mut db,
        json!({"kind":"mark","organization":org,"id":id,"action":"read"}),
    );
    action(
        &mut db,
        json!({"kind":"rule","organization":org,"field":"subject","term":"Question 3","label":"hide"}),
    );
    let summary = action(&mut db, json!({"kind":"summary","organization":org}));
    let items = summary.as_array().unwrap();
    assert_eq!(items.len(), 3);
    assert!(items
        .iter()
        .all(|row| row["count"] == 5 && row["bucket"] == "reply" && row.get("body").is_none()));
    assert_eq!(items[0]["title"], "Question 5?");
    assert_eq!(
        action(
            &mut db,
            json!({"kind":"summary","organization":"no-such-org"})
        ),
        json!([])
    );
}

#[test]
fn a_notification_is_answered_once_even_when_the_wording_changes() {
    let (_dir, mut db) = profile();
    let org = "personal";
    let src = source(&mut db, org);
    ingest(&mut db, org, &src, &sample(1)).unwrap();
    ingest(&mut db, org, &src, &sample(2)).unwrap();
    let rows = notices(&mut db, org);
    assert_eq!(rows.len(), 2);
    let draft = |id: &Value, text: &str| json!({"kind":"draftReply","organization":org,"id":id,"text":text});
    let sent = rows[0]["id"].clone();
    let first = action(&mut db, draft(&sent, "First wording"));
    let other = action(&mut db, draft(&sent, "Second wording"));
    submit_reply(&mut db, org, first["ticket"].as_str().unwrap(), |_| {
        Ok(json!({"ok":true}))
    })
    .unwrap();
    assert!(
        submit_reply(&mut db, org, other["ticket"].as_str().unwrap(), |_| panic!(
            "second draft sent"
        ))
        .is_err()
    );
    assert!(dispatch(
        &mut db,
        serde_json::from_value(draft(&sent, "Third wording")).unwrap()
    )
    .is_err());
    let lost = rows[1]["id"].clone();
    let first = action(&mut db, draft(&lost, "First wording"));
    assert!(
        submit_reply(&mut db, org, first["ticket"].as_str().unwrap(), |_| Err(
            "transport timed out".into()
        ))
        .is_err()
    );
    assert!(dispatch(
        &mut db,
        serde_json::from_value(draft(&lost, "Reworded")).unwrap()
    )
    .is_err());
}
#[test]
fn stale_recipient_cannot_send_and_timed_out_delivery_is_never_retried() {
    let (_dir, mut db) = profile();
    let org = "personal";
    let src = source(&mut db, org);
    ingest(&mut db, org, &src, &sample(5)).unwrap();
    let id = notices(&mut db, org)[0]["id"].clone();
    let draft = json!({"kind":"draftReply","organization":org,"id":id,"text":"Review"});
    let first = action(&mut db, draft.clone());
    let ticket = first["ticket"].as_str().unwrap();
    let mut new = sample(5);
    new["messages"][0]["thread_ts"] = json!("changed-thread");
    ingest(&mut db, org, &src, &new).unwrap();
    assert!(submit_reply(&mut db, org, ticket, |_| panic!("stale target sent")).is_err());
    action(
        &mut db,
        json!({"kind":"cancelReply","organization":org,"ticket":ticket}),
    );
    let second = action(&mut db, draft);
    let ticket = second["ticket"].as_str().unwrap();
    assert!(submit_reply(&mut db, org, ticket, |_| Err("transport timed out".into())).is_err());
    assert!(submit_reply(&mut db, org, ticket, |_| panic!("duplicate transport")).is_err());
    assert_eq!(notices(&mut db, org)[0]["replyState"], "unconfirmed");
}

#[test]
fn headless_collector_reads_only_enabled_sources_throttles_parallel_ticks_and_remembers_failures() {
    let (dir, mut db) = profile();
    let org = "personal";
    let primary = source(&mut db, org);
    source(&mut db, "work");
    let root = crate::profile::ProfileRoot(dir.path().to_path_buf());
    let mut installs = vec![];
    super::collector::set_enabled(&root, org, true, |on| {
        installs.push(on);
        Ok(())
    })
    .unwrap();
    assert_eq!(installs, [true]);
    let mut calls = 0;
    let run = |now: i64, calls: &mut i32, fail: bool| {
        super::collector::tick(&root, now, |_, org, id| {
            assert_eq!(org, "personal");
            assert_eq!(id, primary);
            *calls += 1;
            if fail {
                Err("fixture source unavailable".into())
            } else {
                Ok(1)
            }
        })
        .unwrap()
    };
    run(1000, &mut calls, false);
    run(1170, &mut calls, false);
    assert_eq!(calls, 1);
    run(1180, &mut calls, true);
    run(1250, &mut calls, false);
    assert_eq!(calls, 2);
    assert_eq!(super::collector::status(&db, org).unwrap().failed, 1);
    run(1360, &mut calls, false);
    assert_eq!(calls, 3);
    let disabled = super::collector::set_enabled(&root, org, false, |on| {
        installs.push(on);
        Ok(())
    })
    .unwrap();
    assert_eq!(
        serde_json::to_value(disabled).unwrap(),
        json!({"enabled":false,"lastAttempt":1360,"failed":0})
    );
    assert_eq!(installs, [true, false]);
    run(1800, &mut calls, false);
    assert_eq!(calls, 3);
    assert!(!super::collector::status(&db, org).unwrap().enabled);
}

#[test]
fn failed_install_cannot_enable_collection_or_change_another_organization() {
    let (dir, mut db) = profile();
    source(&mut db, "personal");
    let root = crate::profile::ProfileRoot(dir.path().to_path_buf());
    assert!(
        super::collector::set_enabled(&root, "personal", true, |_| Err("permission denied".into()))
            .is_err()
    );
    assert_eq!(
        serde_json::to_value(super::collector::status(&db, "personal").unwrap()).unwrap(),
        json!({"enabled":false,"lastAttempt":null,"failed":0})
    );
    assert!(super::collector::set_enabled(&root, "other", true, |_| panic!("no source")).is_err());
}

#[test]
fn project_name_promotes_only_its_own_org_and_only_while_connected() {
    let (_dir, mut db) = profile();
    let a = source(&mut db, "personal");
    let b = source(&mut db, "work");
    db.execute(
        "INSERT INTO spaces(kind,name,org) VALUES('project','Atlas','personal')",
        [],
    )
    .unwrap();
    let message = json!({"messages":[{"ts":"1","user":"A","text":"Atlas build ready"}]});
    ingest(&mut db, "personal", &a, &message).unwrap();
    ingest(&mut db, "work", &b, &message).unwrap();
    assert_eq!(notices(&mut db, "personal")[0]["bucket"], "important");
    assert_eq!(notices(&mut db, "work")[0]["bucket"], "normal");
    db.execute("UPDATE spaces SET connected=0 WHERE name='Atlas'", [])
        .unwrap();
    assert_eq!(notices(&mut db, "personal")[0]["bucket"], "normal");
}

#[test]
fn feedback_expires_and_the_same_positive_signal_never_counts_twice_per_notice() {
    let (_dir, mut db) = profile();
    let org = "personal";
    let src = source(&mut db, org);
    for n in 0..5 {
        ingest(&mut db, org, &src, &sample(n)).unwrap();
    }
    for note in notices(&mut db, org) {
        let todo = json!({"kind":"todo","organization":org,"id":note["id"],"day":"2026-12-09"});
        action(&mut db, todo.clone());
        action(&mut db, todo);
    }
    assert_eq!(notices(&mut db, org)[0]["adjustment"], 15);
    db.execute(
        "UPDATE notices SET reacted=unixepoch()-2592001 WHERE id=(SELECT min(id) FROM notices)",
        [],
    )
    .unwrap();
    assert_eq!(notices(&mut db, org)[0]["adjustment"], 0);
}

#[test]
fn telegram_groups_unread_server_errors_per_day_and_separates_accounts_and_peers() {
    crate::language::pretend_system_language(crate::language::Language::Korean);
    let (_dir, mut db) = profile();
    let org = "personal";
    let src = action(
        &mut db,
        json!({"kind":"saveSource","organization":org,"name":"Telegram","service":"telegram","connector":"fd86508a-e822-4106-a473-5dc073f47777","revision":1,"readAction":"collect","replyAction":null,"account":null,"target":"","place":""}),
    );
    let id = src["id"].as_str().unwrap();
    let text = "[Service] 서버 오류\n환경: prod\n예외: Timeout\n원인: delayed\n위치: queue";
    let error = |peer: &str, n: i64, date: &str| json!({"id":n,"peer":peer,"title":"Team","text":text,"date":date,"kind":"watched","type":"channel"});
    let first = error("channel:15", 33, "2026-12-10T17:50:00+09:00");
    let later = error("channel:15", 34, "2026-12-10T18:00:00+09:00");
    let other = error("channel:80", 33, "2026-12-10T18:00:00+09:00");
    let next = error("channel:15", 35, "2026-12-12T15:00:00+09:00");
    let dm = json!({"id":33,"peer":"user:20","title":"Kim","text":"Can you look?","date":"2026-12-10T18:00:00+09:00","kind":"dm"});
    let page = json!({"items":[first.clone(),later.clone(),other,next,dm,first]});
    ingest(&mut db, org, id, &page).unwrap();
    ingest(&mut db, org, id, &page).unwrap();
    let rows = notices(&mut db, org);
    assert_eq!(rows.len(), 4);
    assert_eq!(
        rows.iter()
            .filter(|r| r["title"].as_str().unwrap().contains("Timeout"))
            .count(),
        3
    );
    assert!(rows
        .iter()
        .any(|r| r["body"].as_str().unwrap().contains("2번")));
    assert!(rows
        .iter()
        .any(|r| r["sender"] == "Kim" && r["bucket"] == "reply"));
    assert!(rows.iter().all(|r| r["canReply"] == false));
    crate::language::pretend_system_language(crate::language::Language::English);
    ingest(&mut db, org, id, &page).unwrap();
    assert!(notices(&mut db,org).iter().any(|row|row["body"]=="Environment: prod\nException: Timeout\nCause: delayed\nLocation: queue\nSame error 2 times"));
}

#[test]
fn watch_delivers_new_matching_notices_once_to_the_selected_bot_without_executing_them() {
    let (_dir, mut db) = profile();
    db.execute("INSERT INTO spaces(id,kind,name,org) VALUES('botA','bot','Alpha','personal'),('botB','bot','Other','work')",[]).unwrap();
    let src = source(&mut db, "personal");
    let other = source(&mut db, "work");
    let org = "personal";
    let bot = "botA";
    ingest(&mut db, org, &src, &sample(1)).unwrap();
    let watch = json!({"kind":"saveWatch","organization":org,"bot":bot,"source":src,"sender":"Guest","subject":"Question","importantOnly":false});
    action(&mut db, watch.clone());
    let mut wrong = watch.clone();
    wrong["source"] = json!(other);
    assert!(dispatch(&mut db, serde_json::from_value(wrong).unwrap()).is_err());
    let mut wrong = watch;
    wrong["bot"] = json!("botB");
    assert!(dispatch(&mut db, serde_json::from_value(wrong).unwrap()).is_err());
    ingest(&mut db, org, &src, &sample(2)).unwrap();
    let mut ignore = sample(3);
    ignore["messages"][0]["user"] = json!("Ignored");
    ingest(&mut db, org, &src, &ignore).unwrap();
    let list = json!({"kind":"watched","organization":org,"bot":bot});
    let rows = action(&mut db, list.clone());
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["title"], "Question 2?");
    let hand = json!({"kind":"handoff","organization":org,"bot":bot,"notice":rows[0]["id"],"language":"en"});
    let first = action(&mut db, hand.clone());
    assert_eq!(first, action(&mut db, hand));
    let (space, draft): (String, String) = db
        .query_row(
            "SELECT space_id AS space,draft FROM threads WHERE id=?",
            [first["thread"].as_str().unwrap()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(space, bot);
    assert!(draft.contains("Question 2?"));
    assert_eq!(
        db.query_row("SELECT count(*) FROM deliveries", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    action(
        &mut db,
        json!({"kind":"rule","organization":org,"field":"subject","term":"Question","label":"hide"}),
    );
    assert!(action(&mut db, list).as_array().unwrap().is_empty());
}

#[test]
fn desktop_notice_actions_keep_organization_edited_todo_and_pause() {
    let (_dir, mut db) = profile();
    let org = "personal";
    let source = action(
        &mut db,
        json!({"kind":"saveSource","organization":org,"name":"Team","service":"slack","connector":"fd86508a-e822-4106-a473-5dc073f47777","revision":1,"readAction":"collect","replyAction":null,"account":null,"target":"","place":""}),
    );
    db.execute("INSERT INTO notices(inbox_source_id,external,sender,title,body,place,reply_target,attention,important)VALUES(?,'source-id','Ann','original','original body','room','',0,0)",[source["id"].as_str().unwrap()]).unwrap();
    let id = db.last_insert_rowid();
    let get = json!({"kind":"todoLookup","organization":org,"id":id});
    assert_eq!(action(&mut db, get.clone()), Value::Null);
    for _ in 0..2 {
        action(
            &mut db,
            json!({"kind":"todo","organization":org,"id":id,"day":"2026-12-10","title":"Edited task","body":"My note"}),
        );
    }
    let saved = action(&mut db, get);
    assert_eq!(saved["title"], "Edited task");
    assert_eq!(saved["content"], "My note");
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM journal", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(super::model::dispatch(
        &mut db,
        serde_json::from_value(json!({"kind":"todoLookup","organization":"other","id":id}))
            .unwrap()
    )
    .is_err());
    action(
        &mut db,
        json!({"kind":"mark","organization":org,"id":id,"action":"archive"}),
    );
    assert_eq!(notices(&mut db, org)[0]["archived"], true);
    action(
        &mut db,
        json!({"kind":"sourceEnabled","organization":org,"id":source["id"],"enabled":false}),
    );
    assert_eq!(
        action(&mut db, json!({"kind":"sources","organization":org}))[0]["enabled"],
        false
    );
}

#[test]
fn a_read_notice_comes_back_unread_only_when_its_content_changes() {
    let (_dir, mut db) = profile();
    let org = "personal";
    let src = source(&mut db, org);
    ingest(&mut db, org, &src, &sample(7)).unwrap();
    let id = notices(&mut db, org)[0]["id"].clone();
    db.execute("UPDATE notices SET unread=0", []).unwrap();
    ingest(&mut db, org, &src, &sample(7)).unwrap();
    assert_eq!(notices(&mut db, org)[0]["unread"], false);
    let mut grown = sample(7);
    grown["messages"][0]["text"] = json!("Question 7? Error repeated 12 times");
    ingest(&mut db, org, &src, &grown).unwrap();
    let row = notices(&mut db, org)
        .into_iter()
        .find(|n| n["id"] == id)
        .unwrap();
    assert_eq!(row["unread"], true);
}

#[test]
fn a_manual_sync_keeps_each_notice_time_and_original_link_and_records_when_the_source_was_checked()
{
    let (dir, mut db) = profile();
    let org = "personal";
    let made = crate::artifacts::handle(
        dir.path(),
        json!({"op":"create","requestId":uuid::Uuid::new_v4(),"context":{"organization":org},"bundle":{"manifest":{
            "schemaVersion":1,"packageId":"feed","name":"Feed","version":"1.0.0","kind":"connector",
            "baseUrl":"https://feed.example.invalid",
            "actions":[{"id":"list","title":"List","operation":"read","path":"/items"}]}}}),
    )
    .unwrap();
    let id = action(
        &mut db,
        json!({"kind":"saveSource","organization":org,"name":"Feed","service":"generic","connector":made["id"],"revision":1,"readAction":"list","replyAction":null,"account":null,"target":"","place":"Feed"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let sources = |db: &mut Connection| {
        action(db, json!({"kind":"sources","organization":org}))
            .as_array()
            .unwrap()[0]
            .clone()
    };
    assert!(sources(&mut db)["lastChecked"].is_null());
    let root = crate::profile::ProfileRoot(dir.path().to_path_buf());
    let count = super::sync_with(&root, org, &id, |_| {
        Ok(json!({"items":[
            {"id":"a","title":"Build passed","body":"ok","timestamp":1765400000,"url":"https://feed.example.invalid/a"},
            {"id":"b","title":"Release noted","body":"ok","timestamp":"2025-12-10T09:00:00Z","url":"javascript:alert(1)"},
            {"id":"c","title":"No time","body":"ok"}
        ]}))
    })
    .unwrap();
    assert_eq!(count, 3);
    let rows = notices(&mut db, org);
    let by = |title: &str| rows.iter().find(|r| r["title"] == title).unwrap().clone();
    assert_eq!(by("Build passed")["timestamp"], 1765400000);
    assert_eq!(by("Build passed")["url"], "https://feed.example.invalid/a");
    assert_eq!(by("Release noted")["timestamp"], 1765357200);
    assert!(by("Release noted")["url"].is_null());
    assert!(by("No time")["timestamp"].is_null());
    assert!(sources(&mut db)["lastChecked"].is_string());
}

#[test]
fn service_formats_give_their_own_time_and_link() {
    let (_dir, mut db) = profile();
    let org = "personal";
    let id = source(&mut db, org);
    ingest(
        &mut db,
        org,
        &id,
        &json!({"messages":[{"ts":"1765400000.000200","user":"Guest","text":"Deploy?","thread_ts":"1765400000.000200","permalink":"https://chat.example.invalid/p1"}]}),
    )
    .unwrap();
    let row = notices(&mut db, org)[0].clone();
    assert_eq!(row["timestamp"], 1765400000);
    assert_eq!(row["url"], "https://chat.example.invalid/p1");
}

#[test]
fn stale_unread_is_one_negative_sample_per_notice_for_sender_and_channel() {
    let (_dir, mut db) = profile();
    let src = source(&mut db, "a");
    for i in 0..9 {
        ingest(&mut db, "a", &src, &sample(i)).unwrap();
    }
    db.execute_batch(
        "UPDATE notices SET at=unixepoch()-300000;
         UPDATE notices SET at=unixepoch()-2592001 WHERE external='evt4';
         UPDATE notices SET at=unixepoch()-200000 WHERE external='evt5';
         UPDATE notices SET at=NULL WHERE external='evt6';
         UPDATE notices SET unread=0 WHERE external='evt7';
         UPDATE notices SET level=2,reacted=unixepoch()-2592001 WHERE external='evt8';",
    )
    .unwrap();
    assert_eq!(notices(&mut db, "a")[0]["adjustment"], 0);
    db.execute(
        "UPDATE notices SET at=unixepoch()-259200 WHERE external='evt5'",
        [],
    )
    .unwrap();
    assert_eq!(notices(&mut db, "a")[0]["adjustment"], -15);
    db.execute("UPDATE notices SET sender=external", [])
        .unwrap();
    assert!(notices(&mut db, "a").iter().all(|n| n["adjustment"] == -15));
    db.execute(
        "UPDATE notices SET level=2,reacted=unixepoch() WHERE external='evt0'",
        [],
    )
    .unwrap();
    assert_eq!(notices(&mut db, "a")[0]["adjustment"], -9);
    db.execute("UPDATE notices SET unread=0 WHERE external='evt1'", [])
        .unwrap();
    assert_eq!(notices(&mut db, "a")[0]["adjustment"], 0);
}

fn shared_source(
    db: &mut Connection,
    org: &str,
    service: &str,
    account: &str,
    target: &str,
) -> String {
    action(db,json!({
        "kind":"saveSource","organization":org,"name":"Feed","service":service,
        "connector":"fd86508a-e822-4106-a473-5dc073f47777","revision":1,
        "readAction":"collect","replyAction":null,"account":account,"target":target,"place":"Feed"
    }))["id"].as_str().unwrap().to_owned()
}

#[test]
fn notices_store_service_links_without_overriding_supplied_urls() {
    let (_dir, mut db) = profile();
    let page = "8288c24c-fb91-44bb-a637-c055110f74b5";
    for (service, target, field, expected) in [
        (
            "figma",
            "Design_1",
            "comments",
            "https://www.figma.com/file/Design_1?comment-id=Ab-1_2",
        ),
        (
            "notion",
            page,
            "results",
            "https://www.notion.so/8288c24cfb9144bba637c055110f74b5",
        ),
        (
            "gmail",
            "",
            "messages",
            "https://mail.google.com/mail/u/0/#inbox/Ab-1_2",
        ),
    ] {
        let id = shared_source(&mut db, service, service, "fixture", target);
        let data = json!({(field):[
            {"id":"Ab-1_2"},
            {"id":"direct","url":"https://example.invalid/original"},
            {"id":"linked","permalink":"https://example.invalid/permalink"}
        ]});
        assert_eq!(ingest(&mut db, service, &id, &data).unwrap(), 3);
        let rows = notices(&mut db, service);
        for (title, url) in [
            ("Ab-1_2", expected),
            ("direct", "https://example.invalid/original"),
            ("linked", "https://example.invalid/permalink"),
        ] {
            let row = rows.iter().find(|r| r["title"] == title).unwrap();
            assert_eq!(row["url"], url, "{service} {title}");
        }
    }
}

#[test]
fn notice_links_encode_figma_comment_ids_and_reject_unsafe_gmail_ids() {
    let (_dir, mut db) = profile();
    let gmail = shared_source(&mut db, "mail", "gmail", "fixture", "");
    let figma = shared_source(&mut db, "design", "figma", "fixture", "Design123");
    let id = "a/b&next=1#x";
    ingest(&mut db, "mail", &gmail, &json!({"messages":[{"id":id}]})).unwrap();
    assert!(notices(&mut db, "mail")[0]["url"].is_null());
    ingest(
        &mut db,
        "design",
        &figma,
        &json!({"comments":[{"id":id,"parent_id":"parent"}]}),
    )
    .unwrap();
    assert_eq!(
        notices(&mut db, "design")[0]["url"],
        "https://www.figma.com/file/Design123?comment-id=a%2Fb%26next%3D1%23x"
    );
}

#[test]
fn figma_ingest_skips_resolved_comments_even_when_the_connector_returns_them() {
    let (_dir, mut db) = profile();
    let id = shared_source(&mut db, "design", "figma", "fixture", "Design123");
    let data = json!({"comments":[
        {"id":"resolved","resolved_at":"2026-01-01T12:00:00Z"},
        {"id":"open","resolved_at":"  "}
    ]});
    assert_eq!(ingest(&mut db, "design", &id, &data).unwrap(), 1);
    assert_eq!(notices(&mut db, "design")[0]["title"], "open");
}

#[test]
fn routing_uses_only_the_shared_account_and_keeps_bucket_rules_separate() {
    let (_dir, mut db) = profile();
    let origin = shared_source(&mut db, "a", "gmail", "key", "");
    let target = shared_source(&mut db, "b", "gmail", "key", "");
    shared_source(&mut db, "c", "gmail", "another", "");
    shared_source(&mut db, "c", "generic", "key", "");
    for label in ["route_org:", "route_org:c", "route_org:missing"] {
        assert!(dispatch(
            &mut db,
            Action::Rule {
                organization: "a".into(),
                field: "sender".into(),
                term: "team".into(),
                label: label.into()
            }
        )
        .is_err());
    }
    for (field, term) in [("sender", "TEAM"), ("subject", "report")] {
        action(
            &mut db,
            json!({"kind":"rule","organization":"a","field":field,"term":term,"label":"route_org:b"}),
        );
    }
    action(
        &mut db,
        json!({"kind":"rule","organization":"b","field":"sender","term":"team","label":"important"}),
    );
    let input = json!({"messages":[
        {"id":"one","from":"Team","subject":"Notice"},
        {"id":"two","from":"Desk","subject":"REPORT"},
        {"id":"three","from":"Desk","subject":"News"}
    ]});
    ingest(&mut db, "a", &origin, &input).unwrap();
    ingest(&mut db, "b", &target, &input).unwrap();
    let a = notices(&mut db, "a");
    let b = notices(&mut db, "b");
    assert_eq!(a.len(), 1, "{a:?}");
    assert_eq!(a[0]["title"], "News");
    assert_eq!(b.len(), 2);
    assert!(b.iter().all(|row| row["source"] == target));
    assert_eq!(b[0]["bucket"], "important");
    assert_eq!(b[1]["bucket"], "normal");
    assert!(notices(&mut db, "c").is_empty());
    assert!(mark_notice(&db, "a", b[0]["id"].as_i64().unwrap(), "read").is_err());
}

#[test]
fn place_routing_does_not_use_unrelated_targets_or_paused_sources() {
    let (_dir, mut db) = profile();
    let origin = shared_source(&mut db, "a", "slack", "key", "one");
    shared_source(&mut db, "b", "slack", "key", "two");
    let dest = shared_source(&mut db, "b", "slack", "key", "one");
    action(
        &mut db,
        json!({"kind":"rule","organization":"a","field":"place","term":"ops","label":"route_org:b"}),
    );
    let input =
        |ts| json!({"messages":[{"ts":ts,"text":"status","channel":{"id":"one","name":"Ops"}}]});
    ingest(&mut db, "a", &origin, &input("first")).unwrap();
    assert_eq!(notices(&mut db, "b")[0]["source"], dest);
    action(
        &mut db,
        json!({"kind":"sourceEnabled","organization":"b","id":dest,"enabled":false}),
    );
    ingest(&mut db, "a", &origin, &input("second")).unwrap();
    assert_eq!(notices(&mut db, "b").len(), 1);
    assert!(notices(&mut db, "a")
        .iter()
        .all(|r| r["bucket"] == "normal"));
}

#[test]
fn shared_marks_require_authorized_origin_and_match_account_service_and_external() {
    let (_dir, mut db) = profile();
    let mail = json!({"messages":[{"id":"same","subject":"Event"}]});
    for (org, key) in [("a", "key"), ("b", "key"), ("c", "another")] {
        let src = shared_source(&mut db, org, "gmail", key, "");
        ingest(&mut db, org, &src, &mail).unwrap();
    }
    let feed = shared_source(&mut db, "d", "generic", "key", "");
    ingest(
        &mut db,
        "d",
        &feed,
        &json!({"items":[{"id":"same","title":"Event"}]}),
    )
    .unwrap();
    let id = notices(&mut db, "a")[0]["id"].as_i64().unwrap();
    assert!(mark_notice(&db, "b", id, "skip").is_err());
    for (op, field, state) in [
        ("skip", "unread", false),
        ("unread", "unread", true),
        ("read", "unread", false),
        ("archive", "archived", true),
        ("restore", "archived", false),
    ] {
        mark_notice(&db, "a", id, op).unwrap();
        for org in ["a", "b"] {
            assert_eq!(notices(&mut db, org)[0][field], state, "{org} {op}");
        }
        for org in ["c", "d"] {
            let row = &notices(&mut db, org)[0];
            assert_eq!(row["unread"], true);
            assert_eq!(row["archived"], false);
        }
    }
}

#[test]
fn collector_polls_shared_inputs_once_but_keeps_distinct_targets_and_backoff() {
    let (dir, mut db) = profile();
    let root = crate::profile::ProfileRoot(dir.path().into());
    for org in ["a", "b"] {
        shared_source(&mut db, org, "gmail", "key", "");
        shared_source(&mut db, org, "slack", "key", org);
        super::collector::set_enabled(&root, org, true, |_| Ok(())).unwrap();
    }
    let mut calls = Vec::new();
    let summary = super::collector::tick(&root, 1000, |_, org, id| {
        calls.push((org.to_owned(), id.to_owned()));
        Err("fixture".into())
    })
    .unwrap();
    assert_eq!(calls.len(), 3);
    assert_eq!(summary, json!({"attempted":3,"failed":3}));
    for org in ["a", "b"] {
        assert_eq!(super::collector::status(&db, org).unwrap().failed, 2);
    }
    assert_eq!(
        super::collector::tick(&root, 1001, |_, _, _| panic!()).unwrap()["attempted"],
        0
    );
    assert_eq!(
        super::collector::tick(&root, 1180, |_, _, _| Ok(1)).unwrap()["attempted"],
        3
    );
    for org in ["a", "b"] {
        assert_eq!(super::collector::status(&db, org).unwrap().failed, 0);
    }
}

#[test]
fn a_collection_leaves_the_remaining_sources_when_an_app_waits_to_upgrade() {
    let (dir, mut db) = profile();
    let root = crate::profile::ProfileRoot(dir.path().into());
    for target in ["first", "second", "third"] {
        shared_source(&mut db, "a", "slack", target, target);
    }
    super::collector::set_enabled(&root, "a", true, |_| Ok(())).unwrap();
    let mut waiting = None;
    let summary = super::collector::tick(&root, 1000, |_, _, _| {
        waiting =
            Some(crate::workspace::migrations::wait_like_an_app_that_wants_to_upgrade(dir.path()));
        Ok(1)
    })
    .unwrap();
    assert_eq!(summary, json!({"attempted":1,"failed":0}));
    drop(waiting);
    assert_eq!(
        super::collector::tick(&root, 1001, |_, _, _| Ok(1)).unwrap()["attempted"],
        2,
        "the sources left behind are still due"
    );
}

#[test]
fn inbox_todo_keeps_original_metadata_without_completing_or_duplicating_the_todo() {
    let (dir, mut db) = profile();
    let src = source(&mut db, "a");
    ingest(&mut db, "a", &src, &sample(1)).unwrap();
    let id = notices(&mut db, "a")[0]["id"].as_i64().unwrap();
    db.execute_batch("UPDATE notices SET at=123456; INSERT INTO threads(id,space_id,title) VALUES('chat','today','Chat');").unwrap();
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = crate::workspace::tools::Context {
        db: &db,
        root: dir.path(),
        thread: "chat",
        options: &options,
        notify: &|_| {},
        read_only: false,
    };
    let run = || {
        crate::workspace::tools::call(
            &ctx,
            "inbox_todo",
            &json!({"org":"a","noticeId":id,"title":"Follow up","body":"Edited"}),
        )
    };
    let first = run();
    assert_eq!(first["sourceRef"], format!("notice:{id}"), "{first}");
    assert_eq!(first["todo"]["place"], "Support");
    assert_eq!(first["todo"]["sender"], "Guest");
    assert_eq!(first["todo"]["timestamp"], 123456);
    assert_eq!(first["todo"]["content"], "Edited");
    db.execute(
        "UPDATE notices SET sender='Changed',place='Elsewhere',at=123457",
        [],
    )
    .unwrap();
    assert_eq!(run(), first);
    let (count, evidence): (i64, String) = db
        .query_row("SELECT count(*),evidence FROM journal", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(count, 1);
    assert!(evidence.is_empty());
}

#[test]
fn shared_routing_keeps_a_stable_default_when_another_org_adds_a_rule() {
    let (_dir, mut db) = profile();
    let first = shared_source(&mut db, "a", "gmail", "key", "");
    let second = shared_source(&mut db, "b", "gmail", "key", "");
    action(
        &mut db,
        json!({"kind":"rule","organization":"a","field":"sender","term":"desk","label":"route_org:b"}),
    );
    let mail = json!({"messages":[{"id":"one","from":"Other","subject":"News"}]});
    ingest(&mut db, "a", &first, &mail).unwrap();
    action(
        &mut db,
        json!({"kind":"rule","organization":"b","field":"subject","term":"report","label":"route_org:a"}),
    );
    ingest(&mut db, "b", &second, &mail).unwrap();
    assert_eq!(notices(&mut db, "a").len(), 1);
    assert!(notices(&mut db, "b").is_empty());
}

#[test]
fn shared_marks_leave_unrelated_events_and_unbound_accounts_alone() {
    let (_dir, mut db) = profile();
    for org in ["a", "b"] {
        let src = source(&mut db, org);
        ingest(&mut db, org, &src, &sample(1)).unwrap();
        let shared = shared_source(&mut db, org, "gmail", "key", "");
        ingest(
            &mut db,
            org,
            &shared,
            &json!({"messages":[{"id":org,"subject":"News"}]}),
        )
        .unwrap();
    }
    for row in notices(&mut db, "a") {
        let id = row["id"].as_i64().unwrap();
        mark_notice(&db, "a", id, "read").unwrap();
        mark_notice(&db, "a", id, "archive").unwrap();
    }
    assert!(notices(&mut db, "b")
        .iter()
        .all(|n| n["unread"] == true && n["archived"] == false));
}

#[test]
fn slack_notices_prefer_resolved_then_message_then_bot_names_before_ids() {
    let (_dir, mut db) = profile();
    let id = source(&mut db, "work");
    let data = json!({"messages":[
        {"ts":"1.1","user":"U00000001","senderName":"Resolved","username":"Alias","bot_profile":{"name":"Bot"},"text":"first"},
        {"ts":"1.2","user":"U00000002","senderName":"  ","username":"Alias","bot_profile":{"name":"Bot"},"text":"second"},
        {"ts":"1.3","user":"U00000003","username":"","bot_profile":{"name":"Bot"},"text":"third"},
        {"ts":"1.4","user":"U00000004","text":"fourth"}
    ]});
    ingest(&mut db, "work", &id, &data).unwrap();
    let mut stmt = db
        .prepare("SELECT sender FROM notices WHERE inbox_source_id=? ORDER BY external")
        .unwrap();
    let senders = stmt
        .query_map([id], |r| r.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(senders, ["Resolved", "Alias", "Bot", "U00000004"]);
}

#[test]
fn slack_resync_refreshes_the_original_sender_title_and_body_in_place() {
    let (_dir, mut db) = profile();
    let id = source(&mut db, "work");
    let mut data =
        json!({"messages":[{"ts":"123.45","user":"U00000001","text":"Hello <@W00000002>"}]});
    ingest(&mut db, "work", &id, &data).unwrap();
    let original = notices(&mut db, "work").remove(0);
    assert_eq!(original["sender"], "U00000001");
    data["messages"][0]["senderName"] = json!("Lee");
    data["messages"][0]["text"] = json!("Hello @Robin");
    ingest(&mut db, "work", &id, &data).unwrap();
    let rows = notices(&mut db, "work");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["id"], original["id"]);
    assert_eq!(rows[0]["sender"], "Lee");
    assert_eq!(rows[0]["title"], "Hello @Robin");
    assert_eq!(rows[0]["body"], "Hello @Robin");
}

#[path = "analysis_tests.rs"]
mod analysis_tests;

#[test]
fn a_read_slack_notice_stays_read_when_only_the_mention_spelling_changes() {
    let (_p, mut db) = profile();
    let src = source(&mut db, "work");
    let row = |text: &str| json!({"messages":[{"ts":"1797559025.225349","user":"U01AAAA","senderName":"Teammate","text":text}]});
    ingest(&mut db, "work", &src, &row("@Owner release finished")).unwrap();
    let id = notices(&mut db, "work")[0]["id"].as_i64().unwrap();
    action(
        &mut db,
        json!({"kind":"mark","organization":"work","id":id,"action":"read"}),
    );
    assert_eq!(notices(&mut db, "work")[0]["unread"], false);
    ingest(&mut db, "work", &src, &row("<@U02BBBB> release finished")).unwrap();
    let kept = &notices(&mut db, "work")[0];
    assert_eq!(kept["unread"], false, "{kept}");
    assert_eq!(kept["body"], "@Owner release finished");
    ingest(&mut db, "work", &src, &row("@Owner release finished")).unwrap();
    assert_eq!(notices(&mut db, "work")[0]["unread"], false);
    ingest(
        &mut db,
        "work",
        &src,
        &row("@Owner release finished and verified"),
    )
    .unwrap();
    assert_eq!(notices(&mut db, "work")[0]["unread"], true);
}

#[test]
fn s5_calendar_time_uses_instants_and_keeps_all_day_dates() {
    let zone = crate::clock::parse("America/New_York").unwrap();
    let timed = super::calendar::fields(
        &json!({"calendarId":"c","eventId":"e",
        "start":{"dateTime":"2026-03-08T09:00:00-04:00"},
        "end":{"dateTime":"2026-03-08T10:00:00-04:00"}}),
        zone,
    )
    .unwrap();
    assert_eq!(timed.ends.unwrap() - timed.starts, 3600);
    assert_eq!(timed.all_day, None);
    let all_day = super::calendar::fields(
        &json!({"calendarId":"c","eventId":"e",
        "start":{"date":"2026-03-08"}}),
        zone,
    )
    .unwrap();
    assert_eq!(all_day.all_day.as_deref(), Some("2026-03-08"));
    assert_eq!(all_day.ends, None);
}

#[test]
fn declared_inbox_modes_and_labels_match_screen_contract() {
    let data: Value = serde_json::from_str(
        &std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/declarations/inbox-profiles.json"
        ))
        .unwrap(),
    )
    .unwrap();
    assert!(std::ptr::eq(
        profiles::get("unknown"),
        profiles::get("generic")
    ));
    for (id, mode, labels) in [
        (
            "slack",
            "talk",
            vec![
                ("reply_urgent", 95, true),
                ("reply", 65, true),
                ("fyi_important", 75, false),
                ("fyi", 40, false),
                ("noise", 5, false),
            ],
        ),
        (
            "gmail",
            "mail",
            vec![
                ("important", 85, false),
                ("service_impact", 85, false),
                ("recruiting", 47, false),
                ("normal", 47, false),
                ("promotion", 5, false),
                ("spam", 5, false),
            ],
        ),
        (
            "notion",
            "comment",
            vec![
                ("engineering", 47, false),
                ("design", 47, false),
                ("marketing", 47, false),
                ("operations", 47, false),
                ("people", 47, false),
                ("other", 47, false),
            ],
        ),
        ("figma", "comment", vec![("other", 47, false)]),
        ("calendar", "schedule", vec![]),
        ("telegram", "talk", vec![]),
        ("generic", "alert", vec![]),
    ] {
        let entry = &data[id];
        assert_eq!(entry["mode"], mode);
        assert_eq!(entry["analyze"], !labels.is_empty());
        let table = &entry["classification"]["labels"];
        assert_eq!(table.as_array().map_or(0, Vec::len), labels.len());
        for (label, score, reply) in labels {
            let row = table
                .as_array()
                .unwrap()
                .iter()
                .find(|l| l["id"] == label)
                .unwrap();
            assert_eq!(row["score"], score);
            assert_eq!(row["reply"], reply);
            assert_eq!(row["skipSummary"], matches!(label, "promotion" | "spam"));
        }
    }
}

#[test]
fn routing_profile_keys_and_score_boundaries() {
    let (_dir, mut db) = profile();
    for (service, first, second, shares) in [
        ("generic", "a", "a", false),
        ("telegram", "a", "a", false),
        ("gmail", "a", "b", true),
        ("slack", "a", "b", false),
        ("slack", "a", "a", true),
        ("figma", "a", "b", false),
        (
            "notion",
            "97ab1d5c-5ca9-40d5-822b-217768365e3b",
            "97ab1d5c-5ca9-40d5-822b-217768365e3b",
            true,
        ),
    ] {
        let a = shared_source(&mut db, "a", service, "account", first);
        let b = shared_source(&mut db, "b", service, "account", second);
        let matched:bool=db.query_row(&format!("{INPUTS} SELECT EXISTS(SELECT 1 FROM inputs a JOIN inputs b ON a.shared_key=b.shared_key WHERE a.id=?1 AND b.id=?2)"),params![a,b],|r|r.get(0)).unwrap();
        assert_eq!(matched, shares, "{service}");
    }
    let calendar = action(
        &mut db,
        json!({"kind":"saveSource","organization":"a","name":"Agenda","service":"calendar","connector":"fd86508a-e822-4106-a473-5dc073f47777","revision":1,"readAction":"today","account":"account","target":"","place":""}),
    );
    let id = calendar["id"].as_str().unwrap();
    let day = chrono::NaiveDate::from_ymd_opt(2026, 12, 10).unwrap();
    ingest_on(&mut db,"a",id,&json!({"events":[{"calendarId":"a","eventId":"meeting","summary":"Event","start":{"date":day.to_string()}}]}),day).unwrap();
    let row:(bool,bool)=db.query_row(&format!("{INPUTS} SELECT shared_key IS NULL, EXISTS(SELECT 1 FROM inbox_calendar_snapshot WHERE day=?2) FROM inputs WHERE id=?1"),params![id,day.to_string()],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(row, (true, true));
    let snapshot: bool = db
        .query_row(
            &format!("{CLASSIFIED} SELECT snapshot FROM classified WHERE source=?5"),
            params!["a", "", true, day.to_string(), id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(snapshot);
    assert_eq!(
        action(&mut db, json!({"kind":"summary","organization":"a"})),
        json!([])
    );
    for (i, (service, target, score, bucket)) in [
        ("slack", "", 60, "normal"),
        ("slack", "", 61, "important"),
        ("slack", "room", 60, "important"),
        ("slack", "room", 59, "normal"),
        ("gmail", "", 85, "service_impact"),
        ("generic", "", 60, "important"),
        ("telegram", "", 59, "normal"),
        ("figma", "file", 60, "important"),
        (
            "notion",
            "97ab1d5c-5ca9-40d5-822b-217768365e3b",
            59,
            "normal",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let org = format!("org{i}");
        let id = shared_source(&mut db, &org, service, "account", target);
        db.execute("INSERT INTO notices(inbox_source_id,external,sender,title,body,place,reply_target,attention,important) VALUES(?,'one','','Title','','','',0,0)",[id]).unwrap();
        db.execute(
            "INSERT INTO inbox_analysis(notice_id,fingerprint,result) VALUES(?,?,?)",
            params![
                db.last_insert_rowid(),
                "item",
                json!({"score":score,"label":"service_impact","reply":false}).to_string()
            ],
        )
        .unwrap();
        assert_eq!(notices(&mut db, &org)[0]["bucket"], bucket);
    }
}

#[test]
fn only_registered_sources_use_default_traits_and_do_not_share_by_default() {
    let (_dir, mut db) = profile();
    let save = |service: &str| json!({"kind":"saveSource","organization":"org","name":"Example","service":service,"connector":"fd86508a-e822-4106-a473-5dc073f47777","revision":1,"readAction":"read","target":"","place":""});
    assert!(dispatch(
        &mut db,
        serde_json::from_value(save("missing-service")).unwrap()
    )
    .is_err());
    let id = action(&mut db, save("open-meteo"))["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        super::model::source(&db, "org", &id).unwrap().service,
        "open-meteo"
    );
}
