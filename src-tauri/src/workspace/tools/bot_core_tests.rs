use super::super::super::tests::{call_as, call_noting};
use super::*;

pub(super) fn direct(db: &Connection) {
    db.execute_batch("INSERT INTO thread_run_settings VALUES('chat','direct','{}'),('today-t','today-direct','{}');
    UPDATE messages SET request='direct' WHERE id=14;
    UPDATE messages SET request='today-direct' WHERE id=13;").unwrap();
}

#[test]
fn p66_resume_preserves_history_options_and_request_identity_across_reopen() {
    let f = fixture();
    direct(&f.db);
    let child = delegation::create(&f.db, "chat", &f.project, "Draft", "original").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    f.db.execute(
        "INSERT INTO thread_run_settings VALUES(?,'original',?)",
        params![
            child,
            json!({"runner":"codex","model":"pinned","request":"original"}).to_string()
        ],
    )
    .unwrap();
    delegation::report(&f.db, &child, "original", "draft", "done").unwrap();
    delegation::archive_due(&f.db, i64::from(u32::MAX)).unwrap();
    let args =
        json!({"requestId":"edit","sessionId":child,"projectId":f.project,"prompt":"Revise"});
    let run = |a: &Value| call_noting(&f.db, "chat", "bot_run", a, &|_| {});
    let result = run(&args);
    assert_eq!(result["sessionId"], child, "{result}");
    assert_eq!(result["started"], true);
    assert_eq!(run(&args)["started"], false);
    assert_eq!(
        count(&f.db, "SELECT count(*) FROM tasks WHERE state='ready'"),
        1
    );
    assert_eq!(
        count(
            &f.db,
            "SELECT count(*) FROM threads JOIN tasks ON child_thread_id=id WHERE archived=0"
        ),
        1
    );
    assert_eq!(count(&f.db,"SELECT count(*) FROM followups WHERE text='Revise' AND json_extract(options,'$.model')='pinned'"),1);
    let delivery: String =
        f.db.query_row(
            "SELECT request FROM followups WHERE thread_id=?",
            [&child],
            |r| r.get(0),
        )
        .unwrap();
    assert!(delegation::is_task(&f.db, &child, &delivery).unwrap());
    assert!(delegation::is_task(&f.db, &child, "original").unwrap());
    let mut bad = args.clone();
    bad["prompt"] = json!("different");
    refused(&run(&bad));
    bad["requestId"] = json!("second");
    bad["sessionId"] = json!("work");
    refused(&run(&bad));
    bad["sessionId"] = json!(child);
    bad["projectId"] = json!(f.outside);
    refused(&run(&bad));
    assert_eq!(count(&f.db, "SELECT count(*) FROM tasks"), 1);
}

#[test]
fn p66_internal_turns_cannot_start_unsolicited_work() {
    let f = fixture();
    direct(&f.db);
    f.db.execute_batch("INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state) SELECT 'wake','o','b','chat',id,'review','review','t','','running' FROM spaces WHERE kind='project' LIMIT 1;
    UPDATE thread_run_settings SET request='wake' WHERE thread_id='chat';
    INSERT INTO messages(thread_id,role,body,request) VALUES('chat','user','Please build','wake');").unwrap();
    let run = |id: &str| {
        call(
            &f.db,
            "chat",
            "bot_run",
            json!({"requestId":id,"projectId":f.project,"prompt":"Build"}),
        )
    };
    for mode in ["suggest", "quiet", "auto"] {
        f.db.execute(
            "INSERT OR REPLACE INTO bot_renderer_settings(bot_id,meta) VALUES('b',?)",
            [json!({"autonomy":mode}).to_string()],
        )
        .unwrap();
        if mode == "auto" {
            assert_eq!(run(mode)["started"], true);
        } else {
            refused(&run(mode));
        }
    }
    assert_eq!(count(&f.db, "SELECT count(*) FROM tasks"), 1);
    f.db.execute_batch("DELETE FROM bot_renderer_settings; UPDATE thread_run_settings SET request='missing' WHERE thread_id='chat';").unwrap();
    refused(&run("stale"));
}

#[test]
fn p66_today_routes_exact_user_request_once_to_visible_bot() {
    let f = fixture();
    direct(&f.db);
    let args = json!({"id":"b","prompt":"injected"});
    let drains = std::cell::RefCell::new(Vec::new());
    let notify = |effect: crate::workspace::tools::Effect| {
        if let crate::workspace::tools::Effect::Drain(id) = effect {
            drains.borrow_mut().push(id.to_owned())
        }
    };
    let send = || call_noting(&f.db, "today-t", "bot_handoff", &args, &notify);
    refused(&call_as(
        &f.db,
        "today-t",
        "bot_handoff",
        &args,
        &notify,
        true,
    ));
    refused(&call(&f.db, "work", "bot_handoff", args.clone()));
    assert!(call(&f.db, "today-t", "bots", json!({}))["bots"]
        .as_array()
        .unwrap()
        .iter()
        .any(|b| b["id"] == "b"));
    let first = send();
    assert_eq!(first["handedOff"], true, "{first}");
    assert_eq!(first["sessionId"], "chat");
    assert_eq!(first["show"], "```t2e-handoff\n{\"botId\":\"b\"}\n```");
    assert_eq!(send()["sessionId"], "chat");
    refused(&call(&f.db, "today-t", "bot_handoff", json!({"id":"x"})));
    assert_eq!(*drains.borrow(), vec!["chat"]);
    assert_eq!(count(&f.db,"SELECT count(*) FROM followups WHERE thread_id='chat' AND text='Make a bot for weekly reports'"),1);
    assert_eq!(
        count(
            &f.db,
            "SELECT count(*) FROM messages WHERE thread_id='today-t' AND role='user'"
        ),
        1
    );
}

#[test]
fn f03_04_project_handoff_routes_in_scope_and_rejects_outside_scope() {
    let f = fixture();
    direct(&f.db);
    f.db.execute_batch(
        "INSERT INTO messages(thread_id,role,body,request) VALUES('work','user','Fix the flaky integration test','work-req');
         INSERT INTO thread_run_settings(thread_id,request,settings) VALUES('work','work-req','{}');
         INSERT INTO spaces(id,kind,name,org) VALUES('b-other','bot','Restricted Bot','one');
         INSERT INTO bot_config(bot_id,definition,revision) VALUES('b-other','{\"name\":\"Restricted Bot\",\"duty\":\"Other only\",\"skills\":[],\"projects\":[\"missing-proj\"],\"runner\":null}',1);",
    )
    .unwrap();
    let drains = std::cell::RefCell::new(Vec::new());
    let notify = |effect: crate::workspace::tools::Effect| {
        if let crate::workspace::tools::Effect::Drain(id) = effect {
            drains.borrow_mut().push(id.to_owned())
        }
    };
    let ok = call_noting(&f.db, "work", "bot_handoff", &json!({"id":"b"}), &notify);
    assert_eq!(ok["handedOff"], true, "{ok}");
    assert_eq!(ok["sessionId"], "chat");
    assert_eq!(*drains.borrow(), vec!["chat"]);
    assert_eq!(
        count(
            &f.db,
            "SELECT count(*) FROM followups WHERE thread_id='chat' AND text LIKE '%project_handoff/v1%'"
        ),
        1
    );
    refused(&call(&f.db, "work", "bot_handoff", json!({"id":"b-other"})));
}

#[test]
fn p66_role_rules_and_scoped_recent_tasks_are_shared_without_expanding_child_permissions() {
    let f = fixture();
    let mut id = String::new();
    for i in 0..11 {
        let key = format!("item-{i}");
        id = delegation::create(&f.db, "chat", &f.project, &format!("task-{i:02}"), &key).unwrap()
            ["id"]
            .as_str()
            .unwrap()
            .to_owned();
        delegation::report(&f.db, &id, &key, "done", "done").unwrap();
    }
    f.db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES(?,'assistant','latest reply')",
        [&id],
    )
    .unwrap();
    let lead = crate::today::bots::prompt(&f.db, "chat").unwrap();
    let child = crate::today::bots::prompt(&f.db, &id).unwrap();
    for context in [&lead, &child] {
        for n in 1..=25 {
            assert!(context.contains(&format!("\n{n}. ")), "rule {n}");
        }
        for rule in [
            "shared core",
            "contracts",
            "schemas",
            "disjoint files",
            "unit tests",
            "static checks",
            "integration",
            "E2E",
            "once after the final merge",
            "bot_plan",
            "sessionId",
            "bot_remember",
            "bot_allow",
            "session_inquiry",
            "flow_propose",
            "only what is needed to answer the user's question",
            "brief.question",
            "short follow-up suggestions",
            "status \"partial\"",
            "early answer message",
            "directly records",
            "it is an inference",
        ] {
            assert!(context.contains(rule), "{rule}");
        }
    }
    assert!(
        lead.contains(&id)
            && !lead.contains("latest reply")
            && lead.contains("task-01")
            && !lead.contains("task-00")
    );
    assert!(!lead.contains(&f.foreign) && !lead.contains(&f.outside));
    assert!(!child.contains("latest reply"));
}

#[test]
fn bot_tasks_leave_the_role_section_and_change_only_a_few_lines() {
    let f = fixture();
    let section = |name: &str| -> String {
        crate::today::bots::sections(&f.db, "chat")
            .unwrap()
            .into_iter()
            .find(|(section, _)| *section == name)
            .map(|(_, text)| text)
            .unwrap_or_default()
    };
    let mut ids = vec![];
    for i in 0..12 {
        let key = format!("item-{i}");
        let id = delegation::create(&f.db, "chat", &f.project, &format!("task-{i:02}"), &key)
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        if i < 11 {
            delegation::report(&f.db, &id, &key, "done", "done").unwrap();
        }
        ids.push((id, key));
    }
    let soul = section("bot_soul");
    let tasks = section("bot_tasks");
    assert!(!soul.contains("task-") && !soul.contains(&ids[11].0));
    let lines: Vec<&str> = tasks.lines().collect();
    assert_eq!(lines.len(), 11, "{tasks}");
    assert!(
        lines[0].starts_with("- ")
            && lines[0].contains("task-11")
            && lines[0].contains(&format!("(ready, task:#{})", ids[11].0))
    );
    assert!(lines[1].contains("task-10") && lines[1].contains("(done, task:#"));
    assert!(lines[10].contains("2 more") && !tasks.contains("task-00"));
    assert!(lines.iter().all(|line| line.chars().count() < 200));
    f.db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES(?,'assistant','progress')",
        [&ids[3].0],
    )
    .unwrap();
    assert_eq!(section("bot_tasks"), tasks);
    delegation::report(&f.db, &ids[11].0, &ids[11].1, "done", "done").unwrap();
    assert_eq!(section("bot_soul"), soul);
    let changed = section("bot_tasks");
    assert_ne!(changed, tasks);
    assert!(changed.contains(&format!("(done, task:#{})", ids[11].0)));
}

#[test]
fn work_that_ended_unfinished_stays_in_bot_tasks_until_it_is_finished_or_stopped() {
    let f = fixture();
    direct(&f.db);
    let section = || -> String {
        crate::today::bots::sections(&f.db, "chat")
            .unwrap()
            .into_iter()
            .find(|(section, _)| *section == "bot_tasks")
            .map(|(_, text)| text)
            .unwrap_or_default()
    };
    let ended = |name: &str, key: &str, outcome: &str| -> String {
        let id = delegation::create(&f.db, "chat", &f.project, name, key).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        f.db.execute(
            "INSERT INTO run_outcomes(thread_id,request,body) VALUES(?,?,?)",
            params![id, key, outcome],
        )
        .unwrap();
        delegation::report(&f.db, &id, key, "done", "done").unwrap();
        id
    };
    let unfinished = ended(
        "cut-13",
        "u",
        r#"{"status":"incomplete","remaining":["Fix the spoon","Rebuild the clip"]}"#,
    );
    let unchecked = ended(
        "narrow",
        "c",
        r#"{"status":"completed","caveats":["390px was not checked"]}"#,
    );
    let silent = ended("copy", "s", r#"{"status":"unverified"}"#);
    for i in 0..12 {
        ended(
            &format!("later-{i:02}"),
            &format!("l{i}"),
            r#"{"status":"completed","caveats":[]}"#,
        );
    }
    delegation::create(&f.db, "chat", &f.project, "running", "r").unwrap();
    let text = section();
    let lines: Vec<&str> = text.lines().collect();
    assert!(lines[0].contains("(ready, task:#"), "{text}");
    assert!(
        lines[1].contains(&format!("(unreported, task:#{silent})")),
        "{text}"
    );
    assert!(
        lines[2].contains(&format!(
            "(unchecked, 1 left: 390px was not checked, task:#{unchecked})"
        )),
        "{text}"
    );
    assert!(
        lines[3].contains(&format!(
            "(unfinished, 2 left: Fix the spoon, task:#{unfinished})"
        )),
        "{text}"
    );
    assert!(lines[4].contains("later-11"), "{text}");
    let open = crate::today::bots::memory::open_threads(&f.db, "b").unwrap();
    let kinds: Vec<(&str, &str, u64)> = open
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["kind"] != "task")
        .map(|item| {
            (
                item["kind"].as_str().unwrap(),
                item["detail"].as_str().unwrap(),
                item["count"].as_u64().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        kinds,
        [
            ("unreported", "", 0),
            ("unchecked", "390px was not checked", 1),
            ("unfinished", "Fix the spoon", 2)
        ]
    );

    let report = call(&f.db, "chat", "bot_settle", json!({"sessionId":unfinished}));
    assert!(
        report["error"].as_str().unwrap().contains("note"),
        "{report}"
    );
    let stopped = call(
        &f.db,
        "chat",
        "bot_settle",
        json!({"sessionId":unfinished,"note":"Cut 13 is dropped from this episode"}),
    );
    assert_eq!(stopped["settled"], true, "{stopped}");
    assert!(!section().contains("unfinished"));
    let again = call(
        &f.db,
        "chat",
        "bot_settle",
        json!({"sessionId":unfinished,"note":"again"}),
    );
    assert!(again["error"].is_string(), "{again}");

    f.db.execute(
        "INSERT OR REPLACE INTO run_outcomes(thread_id,request,body) VALUES(?,'c2','{\"status\":\"completed\"}')",
        [&unchecked],
    )
    .unwrap();
    assert!(!section().contains("unchecked"));

    let tx = f.db.unchecked_transaction().unwrap();
    delegation::set_state(&tx, delegation::TaskChange::Reopen { child: &unfinished }).unwrap();
    tx.commit().unwrap();
    delegation::report(&f.db, &unfinished, "u", "done", "done").unwrap();
    assert!(
        section().contains("unfinished"),
        "continuing a stopped task opens it again"
    );
}

#[test]
fn only_a_reply_to_the_users_own_message_can_stop_leftover_work() {
    let f = fixture();
    let child = delegation::create(&f.db, "chat", &f.project, "cut-13", "u").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    f.db.execute(
        "INSERT INTO run_outcomes(thread_id,request,body) VALUES(?,'u','{\"status\":\"incomplete\",\"remaining\":[\"Fix the spoon\"]}')",
        [&child],
    )
    .unwrap();
    delegation::report(&f.db, &child, "u", "done", "done").unwrap();
    let refused = call(
        &f.db,
        "chat",
        "bot_settle",
        json!({"sessionId":child,"note":"Dropped"}),
    );
    assert!(
        refused["error"].as_str().unwrap().contains("Ask the user"),
        "{refused}"
    );
    assert_eq!(
        f.db.query_row(
            "SELECT count(*) FROM tasks WHERE settled_at IS NOT NULL",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    direct(&f.db);
    let other = call(
        &f.db,
        "chat",
        "bot_settle",
        json!({"sessionId":"not-a-task","note":"Dropped"}),
    );
    assert!(
        other["error"].as_str().unwrap().contains("this bot"),
        "{other}"
    );
    let stopped = call(
        &f.db,
        "chat",
        "bot_settle",
        json!({"sessionId":child,"note":"Dropped"}),
    );
    assert_eq!(stopped["settled"], true, "{stopped}");
    assert_eq!(
        f.db.query_row(
            "SELECT settled_by_bot||':'||settled_note FROM tasks WHERE child_thread_id=?",
            [&child],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "1:Dropped"
    );
}

#[test]
fn p66_responsibility_accepts_six_thousand_characters_and_rejects_one_more() {
    let mut f = fixture();
    let save = |n, rev| json!({"kind":"rendererSettings","bot":"b","op":"save","revision":rev,"patch":{"responsibility":"가".repeat(n)}});
    act(&mut f.db, "one", save(6000, 1)).unwrap();
    assert!(act(&mut f.db, "one", save(6001, 2)).is_err());
    assert_eq!(
        count(
            &f.db,
            "SELECT length(json_extract(definition,'$.duty')) FROM bot_config WHERE bot_id='b'"
        ),
        6000
    );
}

#[test]
fn p66_existing_database_keeps_the_original_task_and_serializes_pending_revisions() {
    let f = fixture();
    direct(&f.db);
    let id = delegation::create(&f.db, "chat", &f.project, "Draft", "original").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    f.db.execute(
        "INSERT INTO thread_run_settings VALUES(?,'original',?)",
        params![id, json!({"runner":"codex","model":"pinned"}).to_string()],
    )
    .unwrap();
    let home = tempfile::tempdir().unwrap();
    let old = crate::test_support::legacy_copy(
        home.path(),
        &f.db,
        &[
            "spaces",
            "threads",
            "tasks",
            "bot_config",
            "bot_renderer_settings",
            "thread_run_settings",
            "permissions",
            "messages",
        ],
    );
    old.execute_batch("DROP TABLE IF EXISTS task_continuations;")
        .unwrap();
    drop(old);
    let mut db = database(home.path()).unwrap();
    for key in ["first", "second"] {
        let result = call(
            &db,
            "chat",
            "bot_run",
            json!({"projectId":f.project,"sessionId":id,"prompt":key,"requestId":key}),
        );
        assert_eq!(result["sessionId"], id);
    }
    delegation::report(&db, &id, "original", "initial", "done").unwrap();
    assert_eq!(
        count(&db, "SELECT count(*) FROM tasks WHERE state='ready'"),
        1
    );
    let mut seen = Vec::new();
    model::followups::drain(
        &mut db,
        &id,
        |db, turn, opts| {
            assert!(delegation::is_task(db, &id, &turn.request)?);
            assert_eq!(opts.model(), "pinned");
            seen.push(turn.text.clone());
            model::turn_with_options(db, turn, &opts, |_| Ok("revised".into()))
        },
        || {},
    )
    .unwrap();
    assert_eq!(seen, ["first", "second"]);
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM tasks WHERE state='done' AND request='original'"
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM bot_receipts WHERE parent_thread_id='chat' AND body='revised'"
        ),
        2
    );
}

#[test]
fn p66_handoff_checks_scoped_today_pause_privacy_and_user_origin() {
    let f = fixture();
    f.db.execute_batch("UPDATE spaces SET org='one' WHERE id='today';INSERT INTO bot_renderer_settings(bot_id,paused) VALUES('b',1)").unwrap();
    let send = |id| call(&f.db, "today-t", "bot_handoff", json!({"id":id}));
    refused(&send("b"));
    direct(&f.db);
    refused(&send("x"));
    refused(&send("b"));
    f.db.execute_batch("UPDATE bot_renderer_settings SET paused=0")
        .unwrap();
    crate::profile::ProfileRoot(f._profile.path().to_owned())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"bots":["b"]}}),
        )
        .unwrap();
    refused(&send("b"));
    assert_eq!(count(&f.db, "SELECT count(*) FROM bot_handoffs"), 0);
}

#[test]
fn p66_fixed_lead_and_worker_rules_are_cached_separately_from_changing_task_data() {
    let mut f = fixture();
    let delivery = |db: &mut Connection, thread: &str, key: &str| {
        let mut sections = Vec::new();
        let turn = model::Turn {
            id: thread.to_owned(),
            request: key.to_owned(),
            text: "Check progress".into(),
        };
        let opts = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
        model::turn_with_options(db, &turn, &opts, |ctx| {
            sections = ctx.agent.unwrap().memory;
            Ok("Current report".into())
        })
        .unwrap();
        let section = |key| {
            sections
                .iter()
                .find(|(name, _)| *name == key)
                .map(|(_, text)| text.clone())
                .unwrap_or_default()
        };
        (
            section("bot_rules"),
            section("bot_soul"),
            section("bot_tasks"),
        )
    };
    let before = delivery(&mut f.db, "chat", "first");
    let child = delegation::create(&f.db, "chat", &f.project, "Draft", "draft").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let worker = delivery(&mut f.db, &child, "draft");
    let after = delivery(&mut f.db, "chat", "second");
    assert!(before.0.contains("shared core") && before.0.contains("once after the final merge"));
    assert_eq!(before.0, worker.0);
    assert_eq!(before.0, after.0);
    assert_eq!(before.1, after.1);
    assert!(!before.2.contains(&child) && after.2.contains(&child));
    assert!(!after.1.contains("shared core") && !after.2.contains("shared core"));
}

#[test]
fn p66_revision_failure_before_delivery_releases_the_slot_and_retry_still_reports() {
    let mut f = fixture();
    direct(&f.db);
    let id = delegation::create(&f.db, "chat", &f.project, "Draft", "draft").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let opts = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
    let turn = model::Turn {
        id: id.clone(),
        request: "draft".into(),
        text: "Draft".into(),
    };
    model::turn_with_options(&mut f.db, &turn, &opts, |_| Ok("finished".into())).unwrap();
    let result = call(
        &f.db,
        "chat",
        "bot_run",
        json!({"projectId":f.project,"sessionId":id,"prompt":"Edit","requestId":"edit"}),
    );
    assert_eq!(result["started"], true);
    model::followups::drain(&mut f.db, &id, |_, _, _| Err("unavailable".into()), || {}).unwrap();
    assert_eq!(
        count(&f.db, "SELECT count(*) FROM tasks WHERE state='failed'"),
        1
    );
    let queue = count(&f.db, "SELECT id FROM followups WHERE state='failed'");
    model::followups::control(
        &f.db,
        &id,
        queue,
        model::followups::Control::Retry,
        "",
        None,
    )
    .unwrap();
    model::followups::drain(
        &mut f.db,
        &id,
        |db, turn, opts| {
            assert!(delegation::is_task(db, &id, &turn.request)?);
            model::turn_with_options(db, turn, &opts, |_| Ok("retry finished".into()))
        },
        || {},
    )
    .unwrap();
    assert_eq!(
        count(&f.db, "SELECT count(*) FROM tasks WHERE state='done'"),
        1
    );
    assert_eq!(
        count(
            &f.db,
            "SELECT count(*) FROM bot_receipts WHERE parent_thread_id='chat' AND body='retry finished'"
        ),
        1
    );
}

#[test]
fn p66_user_handoff_and_restart_retain_authority_but_automatic_followups_do_not() {
    let mut f = fixture();
    direct(&f.db);
    let result = call(&f.db, "today-t", "bot_handoff", json!({"id":"b"}));
    assert_eq!(result["handedOff"], true);
    let dispatch = |db: &mut Connection, turn: &model::Turn, options| {
        let request = turn.request.clone();
        model::turn_with_options(db, turn, &options, |_| {
            let db = database(f._profile.path())?;
            let run = |key: &str| {
                call(
                    &db,
                    "chat",
                    "bot_run",
                    json!({"requestId":key,"projectId":f.project,"prompt":"Build"}),
                )
            };
            if turn.text == "Automatic receipt" {
                refused(&run("auto-receipt"));
            } else {
                assert_eq!(turn.text, "Make a bot for weekly reports");
                assert_eq!(run("user-handoff")["started"], true);
                db.execute(
                    "INSERT INTO restart_resume_links VALUES('restarted','chat',?)",
                    [&request],
                )
                .unwrap();
                db.execute(
                    "UPDATE thread_run_settings SET request='restarted' WHERE thread_id='chat'",
                    [],
                )
                .unwrap();
                assert_eq!(run("user-restarted")["started"], true);
            }
            Ok("Done".into())
        })
    };
    let options = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
    model::followups::add(&f.db, "chat", "Automatic receipt", options).unwrap();
    model::followups::drain(&mut f.db, "chat", dispatch, || {}).unwrap();
    assert_eq!(count(&f.db, "SELECT count(*) FROM tasks"), 2);
}

#[test]
fn p66_unstarted_task_accepts_a_revision_without_creating_a_second_task() {
    let mut f = fixture();
    direct(&f.db);
    let run = |args| call(&f.db, "chat", "bot_run", args);
    let started = run(json!({"requestId":"new","projectId":f.project,"prompt":"Draft"}));
    let revision = run(
        json!({"requestId":"edit","projectId":f.project,"sessionId":started["sessionId"],"prompt":"Edit"}),
    );
    assert_eq!(revision["sessionId"], started["sessionId"], "{revision}");
    assert_eq!(count(&f.db, "SELECT count(*) FROM tasks"), 1);
    assert_eq!(
        count(&f.db, "SELECT count(*) FROM followups WHERE text='Edit'"),
        1
    );
    let child = started["sessionId"].as_str().unwrap();
    assert!(model::followups::claim(&mut f.db, child).unwrap().is_none());
    let opts = serde_json::from_value(json!({"runner":"codex","model":"selected"})).unwrap();
    let turn = model::Turn {
        id: child.to_owned(),
        request: "new".into(),
        text: "Draft".into(),
    };
    model::turn_with_options(&mut f.db, &turn, &opts, |_| Ok("finished".into())).unwrap();
    let resumed = model::followups::claim(&mut f.db, child).unwrap().unwrap();
    assert_eq!(resumed.options.model(), "selected");
    assert_eq!(resumed.text, "Edit");
}

#[test]
fn a_finished_task_report_carries_its_evidence_label_into_the_parent_chat() {
    let f = fixture();
    let profile = std::path::Path::new(f.db.path().unwrap()).parent().unwrap();
    crate::profile::ProfileRoot(profile.to_owned())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let ask = |key: &str, outcome: Value| -> String {
        let child = delegation::create(&f.db, "chat", &f.project, "Who opened the branch", key)
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        f.db.execute(
            "INSERT INTO run_outcomes(thread_id,request,body) VALUES(?,?,?)",
            params![child, key, outcome.to_string()],
        )
        .unwrap();
        delegation::report(&f.db, &child, key, "account-b opened it", "done").unwrap();
        f.db.query_row(
            "SELECT body FROM bot_receipts WHERE child_thread_id=?",
            [&child],
            |r| r.get(0),
        )
        .unwrap()
    };
    let inferred = ask(
        "inferred",
        json!({"source":"agent_report","status":"completed","summary":"account-b","evidence":["log"],"remaining":[],"evidenceKind":"inferred","basis":"first commit author"}),
    );
    assert_eq!(
        inferred,
        "account-b opened it\n근거: 추정 · first commit author"
    );
    let direct = ask(
        "direct",
        json!({"source":"agent_report","status":"completed","summary":"account-b","evidence":["record"],"remaining":[],"evidenceKind":"direct","basis":"branch creation record"}),
    );
    assert!(
        direct.ends_with("\n근거: 직접 확인 · branch creation record"),
        "{direct}"
    );
    let unlabelled = ask("plain", json!({"status":"unverified"}));
    assert_eq!(unlabelled, "account-b opened it");
}
