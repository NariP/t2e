use super::*;
use crate::onboarding::RunnerId::{Claude, Codex, Gemini};
use serde_json::json;
use tempfile::tempdir;

#[test]
fn runner_lanes_limit_delegation_borrow_for_direct_dialogue_and_free_waiting_slots() {
    let policy = Policy::default();
    let direct = (0..12)
        .map(|_| Active {
            runner: Claude,
            delegated: false,
            started: 0,
        })
        .collect::<Vec<_>>();
    assert!(!policy.permits(&direct, Claude, false, 20));
    assert!(policy.permits(&direct, Gemini, false, 20));
    let delegated = (0..3)
        .map(|_| Active {
            runner: Claude,
            delegated: true,
            started: 0,
        })
        .collect::<Vec<_>>();
    assert!(!policy.permits(&delegated, Claude, true, 599));
    assert!(policy.permits(&delegated, Claude, true, 600));
    assert!(policy.permits(&delegated, Codex, false, 40));
}
#[test]
fn scoped_jobs_use_one_runner_and_reject_changed_retries() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let id = crate::workspace::model::mutate(
        &mut db,
        crate::workspace::model::Mutation::NewThread {
            space: "today".into(),
            title: "Test".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut turn = Turn {
        id,
        request: "fixture-id".into(),
        text: "hello".into(),
    };
    with_slot(root.path(), &turn, Codex, false, || Ok(())).unwrap();
    with_slot(root.path(), &turn, Codex, false, || {
        panic!("duplicate execution")
    })
    .unwrap();
    turn.text = "changed".into();
    assert!(with_slot(root.path(), &turn, Codex, false, || panic!(
        "conflicting execution"
    ))
    .is_err());
}
#[test]
fn short_and_durable_waits_survive_restarts_and_deliver_only_once() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let mut thread = |title: &str| {
        crate::workspace::model::mutate(
            &mut db,
            crate::workspace::model::Mutation::NewThread {
                space: "today".into(),
                title: title.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let owner = thread("Owner");
    let target = thread("Target");
    init(&db).unwrap();
    let run = Turn {
        id: owner.clone(),
        request: "run".into(),
        text: "ask".into(),
    };
    let job = enroll(&mut db, &run, Claude, false, 1).unwrap();
    let claimed = admit(&mut db, &job.id, 1).unwrap().unwrap();
    short_wait(&mut db, &claimed.id, 30).unwrap();
    short_wait(&mut db, &claimed.id, 30).unwrap();
    short_wait(&mut db, &claimed.id, 60).unwrap();
    assert!(short_wait(&mut db, &claimed.id, 1).is_err());
    let waiting = WaitFor::Conversation { id: target.clone() };
    wait_for(&mut db, &claimed.id, &waiting, None, 10).unwrap();
    assert!(short_wait(&mut db, &claimed.id, 1).is_err());
    drop(db);
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    assert_eq!(wake(&mut db, 11).unwrap(), 0);
    signal(
        &mut db,
        &WaitFor::Conversation { id: target },
        "Finished",
        12,
    )
    .unwrap();
    assert_eq!(wake(&mut db, 13).unwrap(), 1);
    assert_eq!(wake(&mut db, 14).unwrap(), 0);
    let value = crate::workspace::model::query(
        &db,
        crate::workspace::model::Query::Messages {
            id: owner,
            before: None,
        },
    )
    .unwrap();
    assert!(value
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["text"].as_str().is_some_and(|s| s.contains("Finished"))));
    assert!(
        serde_json::from_value::<WaitFor>(json!({"kind":"system","command":"unexpected"})).is_err()
    );
}

#[test]
fn chat_wait_command_yields_without_starting_a_cli_and_wakes_to_the_same_thread() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let thread = crate::workspace::model::mutate(
        &mut db,
        crate::workspace::model::Mutation::NewThread {
            space: "today".into(),
            title: "Wake here".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let turn = Turn {
        id: thread.clone(),
        request: "watch".into(),
        text: "/wait_for time 5".into(),
    };
    with_slot(root.path(), &turn, Gemini, false, || {
        panic!("A wait must not start an AI CLI")
    })
    .unwrap();
    let before = list(&db).unwrap();
    assert_eq!(before["jobs"][0]["state"], "waiting");
    with_slot(root.path(), &turn, Gemini, false, || {
        panic!("retry must not start a CLI")
    })
    .unwrap();
    assert_eq!(wake(&mut db, now() + 6).unwrap(), 1);
    let messages = crate::workspace::model::query(
        &db,
        crate::workspace::model::Query::Messages {
            id: thread,
            before: None,
        },
    )
    .unwrap();
    assert_eq!(messages[0]["text"], "/wait_for time 5");
    assert_eq!(
        messages.as_array().unwrap().last().unwrap()["text"],
        "Scheduled time reached"
    );
}

#[test]
fn idle_profiles_have_no_maintenance_deadline_and_timer_cancellation_removes_its_deadline() {
    let root = tempdir().unwrap();
    assert_eq!(next_due(root.path()).unwrap(), None);
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    init(&db).unwrap();
    assert_eq!(next_due(root.path()).unwrap(), None);
    let id = crate::workspace::model::mutate(
        &mut db,
        crate::workspace::model::Mutation::NewThread {
            space: "today".into(),
            title: "Wake".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    register_watch(&mut db, id, &WaitFor::Timer { at: 55 }, None, 10).unwrap();
    assert_eq!(next_due(root.path()).unwrap(), Some(55));
    let job = list(&db).unwrap()["jobs"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    cancel(&mut db, &job).unwrap();
    assert_eq!(next_due(root.path()).unwrap(), None);
}

#[test]
fn worker_routes_persist_explicit_alias_and_scope_without_overwriting_mac_defaults() {
    let root = tempdir().unwrap();
    let remote = tempdir().unwrap();
    let calls = std::cell::Cell::new(0);
    let transport = |alias: &str, operation: t2e_worker::Input| {
        assert_eq!(alias, "test-remote");
        calls.set(calls.get() + 1);
        let mut db = t2e_worker::open(remote.path())?;
        let service = worker::LocalService::new(remote.path());
        let mut value = t2e_worker::command(&mut db, &service, now(), operation)?;
        value["serviceRunning"] = json!(true);
        value["capabilities"]["browser"] = json!(false);
        Ok(value)
    };
    let id =
        worker::connect_with(root.path(), "mint", "Server", "test-remote", &transport).unwrap();
    assert!(worker::connect_with(
        root.path(),
        "mint",
        "bad",
        "-oProxyCommand=evil",
        &transport
    )
    .is_err());
    assert_eq!(calls.get(), 1);
    assert_eq!(
        worker::locations(root.path(), "mint")
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        worker::locations(root.path(), "rose")
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let task = t2e_worker::Input::Submit {
        organization: "mint".into(),
        id: "single".into(),
        operation: t2e_worker::Operation::Record { text: "one".into() },
        when: t2e_worker::When::Once,
    };
    worker::send_with(root.path(), "mint", &id, task.clone(), &transport).unwrap();
    assert!(worker::send_with(root.path(), "rose", &id, task, &transport).is_err());
    let remote_state = worker::send_with(
        root.path(),
        "mint",
        &id,
        t2e_worker::Input::State {
            organization: "mint".into(),
        },
        &transport,
    )
    .unwrap();
    assert_eq!(remote_state["jobs"].as_array().unwrap().len(), 1);
    let mac = worker::send_with(
        root.path(),
        "mint",
        "mac",
        t2e_worker::Input::State {
            organization: "mint".into(),
        },
        &transport,
    )
    .unwrap();
    assert!(mac["jobs"].as_array().unwrap().is_empty());
    assert!(mac["results"].as_array().unwrap().is_empty());
}

#[test]
fn generation_completion_restores_original_runner_settings_and_queues_one_scoped_resume() {
    use crate::workspace::model::{self, followups, Mutation};
    let root = tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let thread = model::mutate(
        &mut db,
        Mutation::NewThread {
            space: "today:work".into(),
            title: "Report".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let item = uuid::Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO creative_jobs(id,org,thread_id,input,state,due,created_at)VALUES(?,'work',?,'{}','polling',0,0)",
        rusqlite::params![item, thread],
    )
    .unwrap();
    let turn = crate::workspace::model::Turn {
        id: thread.clone(),
        request: "gen-resume-test".into(),
        text: format!("/wait_for generation {item}"),
    };
    let opts = serde_json::from_value(json!({"runner":"gemini","model":"fixture","effort":"low"}))
        .unwrap();
    with_options(root.path(), &turn, &opts, false, || {
        panic!("wait may not invoke AI")
    })
    .unwrap();
    assert_eq!(wake(&mut db, now()).unwrap(), 0);
    db.execute(
        "UPDATE creative_jobs SET org='other',state='done' WHERE id=?",
        [&item],
    )
    .unwrap();
    assert_eq!(wake(&mut db, now()).unwrap(), 0);
    db.execute("UPDATE creative_jobs SET org='work' WHERE id=?", [&item])
        .unwrap();
    assert!(next_due(root.path()).unwrap().unwrap() <= now());
    assert_eq!(wake(&mut db, now()).unwrap(), 1);
    assert_eq!(wake(&mut db, now()).unwrap(), 0);
    assert_eq!(
        resume::dispatchable(&mut db, now()).unwrap(),
        vec![thread.clone()]
    );
    assert!(resume::dispatchable(&mut db, now()).unwrap().is_empty());
    let job = followups::claim(&mut db, &thread).unwrap().unwrap();
    assert!(job.text.contains("done"));
    assert_eq!(
        serde_json::to_value(&job.options).unwrap()["model"],
        "fixture"
    );
    followups::finish(&db, &job, Ok(())).unwrap();
    assert!(next_due(root.path()).unwrap().is_none());
}

#[test]
fn background_wait_observes_the_independent_project_worker_and_rejects_another_organization() {
    use crate::workspace::model::{self, Mutation};
    let root = tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let make = |db: &mut rusqlite::Connection, org: &str| {
        model::mutate(
            db,
            Mutation::NewThread {
                space: format!("today:{org}"),
                title: "Reports".into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let thread = make(&mut db, "own");
    let other = make(&mut db, "other");
    let external = uuid::Uuid::new_v4().to_string();
    db.execute("INSERT INTO background_commands(id,thread_id,recipe,code,output,state,script,cwd)VALUES(?,?,'build',0,'','running','build','.')",rusqlite::params![external,thread]).unwrap();
    init(&db).unwrap();
    let wait = WaitFor::Background {
        id: external.clone(),
    };
    assert!(register_watch(&mut db, other, &wait, None, now()).is_err());
    register_watch(&mut db, thread.clone(), &wait, None, now()).unwrap();
    assert!(next_due(root.path()).unwrap().unwrap() <= now() + 3);
    crate::organizations::background::finish(&mut db, &external, "complete", Some(0), "last log")
        .unwrap();
    assert_eq!(wake(&mut db, now()).unwrap(), 1);
    assert_eq!(wake(&mut db, now()).unwrap(), 0);
    let content: String = db
        .query_row(
            "SELECT body FROM messages WHERE thread_id=? ORDER BY id DESC LIMIT 1",
            [thread],
            |r| r.get(0),
        )
        .unwrap();
    assert!(content.contains("last log") && content.contains("complete") && content.contains('0'));
    assert!(next_due(root.path()).unwrap().is_none());
}

#[test]
fn short_chat_wait_holds_one_run_without_a_runner_and_rejects_excess_before_sleep() {
    use crate::workspace::model::{self, Mutation, Turn};
    let root = tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let thread = model::mutate(
        &mut db,
        Mutation::NewThread {
            space: "today:work".into(),
            title: "Wait".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut turn = Turn {
        id: thread.clone(),
        request: "short-1".into(),
        text: "/wait 1".into(),
    };
    with_slot(root.path(), &turn, Codex, false, || {
        panic!("no AI for short wait")
    })
    .unwrap();
    let elapsed: i64 = db
        .query_row(
            "SELECT short_seconds FROM run_jobs WHERE id='short-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(elapsed, 1);
    for (idx, text) in ["/wait 61 60", "/wait 1 1 1 1", "/wait invalid"]
        .iter()
        .enumerate()
    {
        turn.request = format!("short-invalid-{idx}");
        turn.text = text.to_string();
        assert!(with_slot(root.path(), &turn, Codex, false, || panic!(
            "no AI on invalid wait"
        ))
        .is_err());
    }
}

#[test]
fn pending_approval_frees_the_runner_and_only_its_final_answer_wakes_the_watcher() {
    use crate::workspace::model::{self, decisions, Mutation};
    let root = tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let mut create = |title: &str| {
        model::mutate(
            &mut db,
            Mutation::NewThread {
                space: "today:work".into(),
                title: title.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let actor = create("Actor");
    let observer = create("Observer");
    let opts =
        serde_json::from_value(json!({"runner":"codex","model":"fixture","effort":"low"})).unwrap();
    let target = WaitFor::Conversation { id: actor.clone() };
    init(&db).unwrap();
    register_watch(&mut db, observer, &target, None, now()).unwrap();
    let run = Turn {
        id: actor.clone(),
        request: "approval-test".into(),
        text: "Review my change".into(),
    };
    let reply="\u{60}\u{60}\u{60}t2e-decision\n{\"kind\":\"approval\",\"prompt\":\"Use the edited copy?\"}\n\u{60}\u{60}\u{60}";
    with_options(root.path(), &run, &opts, false, || {
        model::turn_with_options(&mut db, &run, &opts, |_| Ok(reply.into()))
    })
    .unwrap();
    let items = list(&db).unwrap();
    assert!(items["jobs"]
        .as_array()
        .unwrap()
        .iter()
        .all(|j| j["lane"].is_null()));
    let pending = decisions::pending(&db, None, Some(&actor)).unwrap();
    assert_eq!(pending[0]["state"], "pending");
    assert_eq!(wake(&mut db, now()).unwrap(), 0);
    decisions::answer(&db, &actor, pending[0]["id"].as_str().unwrap(), "approve").unwrap();
    let job = model::followups::claim(&mut db, &actor).unwrap().unwrap();
    let run = Turn {
        id: actor.clone(),
        request: job.request.clone(),
        text: job.text.clone(),
    };
    with_options(root.path(), &run, &opts, false, || {
        model::turn_with_options(&mut db, &run, &opts, |_| {
            Ok("Completed the approved change.".into())
        })
    })
    .unwrap();
    assert_eq!(wake(&mut db, now()).unwrap(), 0);
    model::followups::finish(&db, &job, Ok(())).unwrap();
    assert_eq!(wake(&mut db, now()).unwrap(), 1);
    assert_eq!(wake(&mut db, now()).unwrap(), 0);
}

#[test]
fn watching_a_completed_delegated_job_delivers_once_and_preserves_organization_scope() {
    use crate::workspace::model::{self, Mutation};
    let root = tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let mut create = |org: &str| {
        model::mutate(
            &mut db,
            Mutation::NewThread {
                space: format!("today:{org}"),
                title: "Job".into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let child = create("team");
    let own = create("team");
    let other = create("other");
    let run = Turn {
        id: child,
        request: "finished-delegated".into(),
        text: "Generate fixture".into(),
    };
    with_slot(root.path(), &run, Gemini, true, || Ok(())).unwrap();
    let target = WaitFor::Background { id: run.request };
    assert!(register_watch(&mut db, other, &target, None, now()).is_err());
    register_watch(&mut db, own, &target, None, now()).unwrap();
    assert_eq!(wake(&mut db, now()).unwrap(), 1);
    assert_eq!(wake(&mut db, now()).unwrap(), 0);
}

#[test]
fn an_agent_parks_its_conversation_once_and_resumes_on_the_same_runner() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    init(&db).unwrap();
    let thread = crate::workspace::model::mutate(
        &mut db,
        crate::workspace::model::Mutation::NewThread {
            space: "today".into(),
            title: "Deploy watch".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":Gemini,"model":"","effort":null})).unwrap();
    park(
        &mut db,
        &thread,
        &WaitFor::Timer { at: 1300 },
        Some(5),
        &options,
        1000,
    )
    .unwrap();
    park(
        &mut db,
        &thread,
        &WaitFor::Timer { at: 1600 },
        Some(10),
        &options,
        1000,
    )
    .unwrap();
    assert_eq!(wake(&mut db, 1301).unwrap(), 0);
    assert_eq!(wake(&mut db, 1601).unwrap(), 1);
    let queued = crate::workspace::model::followups::list(&db, &thread).unwrap();
    assert_eq!(queued.as_array().unwrap().len(), 1);
    assert!(queued[0]["text"]
        .as_str()
        .unwrap()
        .contains("Scheduled time reached"));
    use crate::workspace::model;
    assert_eq!(
        model::query(&db, model::Query::Followups { id: thread.clone() }).unwrap(),
        json!([])
    );
    assert_eq!(
        resume::dispatchable(&mut db, 2000).unwrap(),
        vec![thread.clone()]
    );
    model::followups::drain(
        &mut db,
        &thread,
        |db, turn, opts| model::turn_with_options(db, turn, &opts, |_| Ok("resumed".into())),
        || {},
    )
    .unwrap();
    let visible = model::feed::page(&db, &thread, None, None, None).unwrap();
    assert_eq!(visible["messages"].as_array().unwrap().len(), 1);
    assert_eq!(visible["messages"][0]["text"], "resumed");
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM messages WHERE internal=1 AND thread_id=?",
            [&thread],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );
    let legacy_root = tempdir().unwrap();
    let legacy = crate::test_support::legacy_copy(
        legacy_root.path(),
        &db,
        &["spaces", "threads", "messages", "deliveries", "run_jobs"],
    );
    let copied = "0123456789abcdef0123456789abcdef";
    legacy
        .execute(
            "UPDATE messages SET internal=0 WHERE thread=? AND role='user'",
            [&thread],
        )
        .unwrap();
    legacy
        .execute(
            "INSERT INTO deliveries VALUES(?,?,?,'done')",
            rusqlite::params![copied, thread, queued[0]["text"].as_str()],
        )
        .unwrap();
    legacy
        .execute(
            "INSERT INTO renderer_queue_submissions VALUES(?,?,?,0)",
            rusqlite::params![copied, thread, queued[0]["text"].as_str()],
        )
        .unwrap();
    legacy
        .execute(
            "INSERT INTO messages(thread,role,body,request) VALUES(?,'user',?,?)",
            rusqlite::params![thread, queued[0]["text"].as_str(), copied],
        )
        .unwrap();
    legacy
        .execute_batch("DROP TRIGGER IF EXISTS bot_report_fallback; DROP TABLE bot_report_batches;")
        .unwrap();
    crate::today::bots::autonomy::install(&legacy).unwrap();
    drop(legacy);
    let db = crate::workspace::model::database(legacy_root.path()).unwrap();
    let page = model::feed::page(&db, &thread, None, None, None).unwrap();
    assert_eq!(page["messages"].as_array().unwrap().len(), 2);
    assert_eq!(page["messages"][1]["text"], queued[0]["text"]);
}

#[test]
fn a_run_that_outlives_its_lease_still_finishes_while_the_app_runs_it() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let thread = crate::workspace::model::mutate(
        &mut db,
        crate::workspace::model::Mutation::NewThread {
            space: "today".into(),
            title: "Long run".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let turn = Turn {
        id: thread,
        request: "long-run".into(),
        text: "Render everything".into(),
    };
    with_slot(root.path(), &turn, Claude, false, || {
        let db = crate::workspace::model::database(root.path())?;
        db.execute(
            "UPDATE run_jobs SET record=json_set(record,'$.leaseUntil',0) WHERE id='long-run'",
            [],
        )
        .map_err(|e| e.to_string())?;
        let listed = list(&db)?;
        assert_eq!(listed["jobs"][0]["state"], "running");
        Ok(())
    })
    .unwrap();
    assert_eq!(list(&db).unwrap()["jobs"][0]["state"], "succeeded");
}

#[test]
fn a_run_waiting_for_the_user_gives_its_seat_to_the_next_task() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let thread = crate::workspace::model::mutate(
        &mut db,
        crate::workspace::model::Mutation::NewThread {
            space: "today".into(),
            title: "Seats".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let start = |db: &mut rusqlite::Connection, request: &str| {
        let turn = Turn {
            id: thread.clone(),
            request: request.into(),
            text: format!("Task {request}"),
        };
        enroll(db, &turn, Claude, true, 100).unwrap();
        admit(db, request, 100).unwrap()
    };
    for request in ["one", "two", "three"] {
        assert!(start(&mut db, request).is_some());
    }
    assert!(start(&mut db, "four").is_none());
    let one = Running::hold("one");
    awaiting_user("one", true);
    assert!(admit(&mut db, "four", 100).unwrap().is_some());
    awaiting_user("one", false);
    drop(one);
}

#[test]
fn a_queued_job_keeps_waiting_while_the_store_is_busy_and_starts_once_it_is_free() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let other = crate::workspace::model::database(root.path()).unwrap();
    let thread = crate::test_support::conversation(&mut db, "today", "Waiting task");
    let turn = Turn {
        id: thread,
        request: "waiting".into(),
        text: "Task".into(),
    };
    enroll(&mut db, &turn, Codex, true, 100).unwrap();
    db.busy_timeout(std::time::Duration::ZERO).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();

    assert!(admit(&mut db, "waiting", 100).unwrap().is_none());

    other.execute_batch("ROLLBACK").unwrap();
    assert!(admit(&mut db, "waiting", 100).unwrap().is_some());
}

#[test]
fn a_job_that_leaves_before_it_starts_is_not_left_queued() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let thread = crate::test_support::conversation(&mut db, "today", "Gave up waiting");
    let turn = Turn {
        id: thread,
        request: "gave-up".into(),
        text: "Task".into(),
    };
    enroll(&mut db, &turn, Codex, true, 100).unwrap();
    assert_eq!(left_queued(&db).unwrap().len(), 1);

    close_job_that_never_started(&mut db, "gave-up");

    assert!(left_queued(&db).unwrap().is_empty());
    assert_eq!(list(&db).unwrap()["jobs"][0]["state"], "cancelled");
}

#[test]
fn reopening_the_app_closes_runs_left_from_the_last_session() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let thread = crate::workspace::model::mutate(
        &mut db,
        crate::workspace::model::Mutation::NewThread {
            space: "today".into(),
            title: "Before quit".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let turn = Turn {
        id: thread.clone(),
        request: "left-running".into(),
        text: "Long task".into(),
    };
    enroll(&mut db, &turn, Claude, false, now()).unwrap();
    admit(&mut db, "left-running", now()).unwrap().unwrap();
    db.execute(
        "INSERT INTO deliveries(request,thread_id,text,state) VALUES('left-running',?,'Long task','submitted')",
        [&thread],
    )
    .unwrap();
    drop(db);
    crate::workspace::model::recover_after_restart(root.path()).unwrap();
    let db = crate::workspace::model::database(root.path()).unwrap();
    assert_eq!(list(&db).unwrap()["jobs"][0]["state"], "uncertain");
    let delivery: String = db
        .query_row(
            "SELECT state FROM deliveries WHERE request='left-running'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(delivery, "uncertain");
    let notices = || {
        db.prepare("SELECT role,body FROM messages WHERE thread_id=? AND role IN ('system','error') ORDER BY id")
            .unwrap()
            .query_map([&thread], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
    };
    let expected = [(
        "system".to_owned(),
        super::interruption::notice(crate::language::Language::English).to_owned(),
    )];
    assert_eq!(notices(), expected);
    crate::workspace::model::recover_after_restart(root.path()).unwrap();
    assert_eq!(notices(), expected);
    let empty = tempdir().unwrap();
    crate::workspace::model::recover_after_restart(empty.path()).unwrap();
    assert!(!empty.path().join("workspace.sqlite3").exists());
}

#[test]
fn a_run_still_waiting_for_a_seat_can_be_stopped() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let thread = |db: &mut rusqlite::Connection, title: &str| {
        crate::workspace::model::mutate(
            db,
            crate::workspace::model::Mutation::NewThread {
                space: "today".into(),
                title: title.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let busy = thread(&mut db, "Busy");
    for request in ["busy-one", "busy-two", "busy-three"] {
        let turn = Turn {
            id: busy.clone(),
            request: request.into(),
            text: format!("Task {request}"),
        };
        enroll(&mut db, &turn, Claude, true, now()).unwrap();
        assert!(admit(&mut db, request, now()).unwrap().is_some());
    }
    let waiting = thread(&mut db, "Waiting");
    let stopper = {
        let waiting = waiting.clone();
        std::thread::spawn(move || {
            crate::test_support::until_true("the waiting run to be stoppable", || {
                crate::workspace::cancel::stop_work(waiting.clone()).is_ok()
            });
            true
        })
    };
    let turn = Turn {
        id: waiting,
        request: "stopped-four".into(),
        text: "Queued task".into(),
    };
    let started = std::time::Instant::now();
    let stopped = with_slot(root.path(), &turn, Claude, true, || {
        panic!("a stopped run must not start its runner")
    });
    assert!(stopper.join().unwrap());
    assert!(stopped.is_err());
    assert!(started.elapsed() < Duration::from_secs(4));
    let state = list(&db).unwrap()["jobs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|j| j["id"] == "stopped-four")
        .unwrap()["state"]
        .clone();
    assert_eq!(state, "cancelled");
}

#[test]
fn reopening_the_app_resumes_recent_quit_runs_once_and_skips_the_rest() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    init(&db).unwrap();
    let thread = |db: &mut rusqlite::Connection, title: &str| {
        crate::workspace::model::mutate(
            db,
            crate::workspace::model::Mutation::NewThread {
                space: "today".into(),
                title: title.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let quit = |db: &mut rusqlite::Connection, id: &str, request: &str, started: i64| {
        let turn = Turn {
            id: id.into(),
            request: request.into(),
            text: "Work".into(),
        };
        enroll(db, &turn, Codex, false, started).unwrap();
        admit(db, request, started).unwrap().unwrap();
        db.execute(
            "INSERT INTO deliveries(request,thread_id,text,state) VALUES(?,?,'Work','submitted')",
            rusqlite::params![request, id],
        )
        .unwrap();
        db.execute(
            "INSERT INTO thread_run_settings(thread_id,request,settings) VALUES(?,?,?) ON CONFLICT(thread_id) DO UPDATE SET request=excluded.request,settings=excluded.settings",
            rusqlite::params![id, request, json!({"runner":"codex","model":"gpt-test","effort":"high"}).to_string()],
        )
        .unwrap();
    };
    let at = now();
    let recent = thread(&mut db, "Recent");
    let stale = thread(&mut db, "Stale");
    let archived = thread(&mut db, "Archived");
    let stopped = thread(&mut db, "Stopped");
    quit(&mut db, &recent, "recent-run", at - 60);
    quit(&mut db, &stale, "stale-run", at - 3600);
    quit(&mut db, &archived, "archived-run", at - 60);
    db.execute("UPDATE threads SET archived=1 WHERE id=?", [&archived])
        .unwrap();
    db.execute(
        "INSERT INTO deliveries(request,thread_id,text,state) VALUES('stopped-run',?,'Work','failed')",
        [&stopped],
    )
    .unwrap();
    drop(db);
    let resumed = crate::workspace::model::recover_after_restart(root.path()).unwrap();
    assert_eq!(resumed, vec![recent.clone()]);
    let db = crate::workspace::model::database(root.path()).unwrap();
    let queued = crate::workspace::model::followups::list(&db, &recent).unwrap();
    assert_eq!(
        queued[0]["text"],
        "The app restarted and the run was cut off. Don't repeat finished work. Check the chat history and the files, then continue what is left."
    );
    assert_eq!(
        crate::workspace::model::resume_prompt(crate::language::Language::Korean),
        "앱이 다시 시작되면서 실행이 끊겼어요. 이미 끝낸 작업은 반복하지 말고, 대화 기록과 파일 상태를 확인해서 남은 일을 이어서 해 주세요."
    );
    let options: String = db
        .query_row(
            "SELECT options FROM followups WHERE thread_id=?",
            [&recent],
            |r| r.get(0),
        )
        .unwrap();
    let options: serde_json::Value = serde_json::from_str(&options).unwrap();
    assert_eq!(
        (
            options["runner"].as_str(),
            options["model"].as_str(),
            options["effort"].as_str()
        ),
        (Some("codex"), Some("gpt-test"), Some("high"))
    );
    let notes: Vec<String> = db
        .prepare("SELECT body FROM messages WHERE thread_id=? AND role='system' ORDER BY id")
        .unwrap()
        .query_map([&recent], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(
        notes,
        vec![
            super::interruption::notice(crate::language::Language::English).to_owned(),
            "The app restarted, so the work continues where it left off.".to_owned(),
        ]
    );
    let again: String = db
        .query_row(
            "SELECT request FROM followups WHERE thread_id=?",
            [&recent],
            |r| r.get(0),
        )
        .unwrap();
    drop(db);
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute("DELETE FROM followups", []).unwrap();
    quit(&mut db, &recent, &again, now() - 30);
    drop(db);
    assert!(crate::workspace::model::recover_after_restart(root.path())
        .unwrap()
        .is_empty());
    let failed = |root: &std::path::Path| {
        crate::workspace::model::resume_failed(root, &recent, "runner missing").unwrap();
        let db = crate::workspace::model::database(root).unwrap();
        db.query_row(
            "SELECT body FROM messages WHERE thread_id=? ORDER BY id DESC LIMIT 1",
            [&recent],
            |r| r.get::<_, String>(0),
        )
        .unwrap()
    };
    assert_eq!(failed(root.path()), "Couldn't resume: runner missing");
    crate::profile::ProfileRoot(root.path().into())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    assert_eq!(
        failed(root.path()),
        "이어서 시작하지 못했어요: runner missing"
    );
}

#[test]
fn a_long_run_that_keeps_working_is_not_marked_stalled() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let thread = crate::workspace::model::mutate(
        &mut db,
        crate::workspace::model::Mutation::NewThread {
            space: "today".into(),
            title: "Long".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let at = now();
    for request in ["busy-long", "quiet-long"] {
        let turn = Turn {
            id: thread.clone(),
            request: request.into(),
            text: format!("Run {request}"),
        };
        enroll(&mut db, &turn, Gemini, false, at - 7200).unwrap();
        admit(&mut db, request, at - 7200).unwrap().unwrap();
        db.execute(
            "UPDATE run_jobs SET record=json_set(record,'$.leaseUntil',?) WHERE id=?",
            rusqlite::params![at + 600, request],
        )
        .unwrap();
    }
    db.execute(
        "INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES(?,'busy-long','Bash','build',?)",
        rusqlite::params![thread, at - 60],
    )
    .unwrap();
    let listed = list(&db).unwrap();
    let stalled = |id: &str| {
        listed["jobs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|j| j["id"] == id)
            .unwrap()["stalled"]
            .clone()
    };
    assert_eq!(stalled("busy-long"), false);
    assert_eq!(stalled("quiet-long"), true);
}
#[test]
fn array_wait_all_settled_waits_for_every_target_and_wakes_with_summary() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let mut make_thread = |title: &str| {
        crate::workspace::model::mutate(
            &mut db,
            crate::workspace::model::Mutation::NewThread {
                space: "today".into(),
                title: title.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let owner = make_thread("Owner");
    let first = make_thread("First");
    let second = make_thread("Second");
    init(&db).unwrap();
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let group = WaitFor::Group {
        policy: WaitPolicy::AllSettled,
        targets: vec![
            WaitFor::Conversation { id: first.clone() },
            WaitFor::Conversation { id: second.clone() },
        ],
    };
    park(&mut db, &owner, &group, Some(60), &options, 100).unwrap();
    signal(
        &mut db,
        &WaitFor::Conversation { id: first },
        "First done",
        110,
    )
    .unwrap();
    assert_eq!(wake(&mut db, 111).unwrap(), 0);
    signal(
        &mut db,
        &WaitFor::Conversation { id: second },
        "Second done",
        120,
    )
    .unwrap();
    assert_eq!(wake(&mut db, 121).unwrap(), 1);
    let wake_msg: String = db
        .query_row(
            "SELECT body FROM messages WHERE thread_id=? AND role='system' ORDER BY id DESC LIMIT 1",
            [&owner],
            |r| r.get(0),
        )
        .unwrap();
    assert!(wake_msg.contains("First done"));
    assert!(wake_msg.contains("Second done"));
}
#[test]
fn array_wait_fail_fast_wakes_immediately_on_first_failure() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let mut make_thread = |title: &str| {
        crate::workspace::model::mutate(
            &mut db,
            crate::workspace::model::Mutation::NewThread {
                space: "today".into(),
                title: title.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let owner = make_thread("Owner");
    let first = make_thread("First");
    let second = make_thread("Second");
    init(&db).unwrap();
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let group = WaitFor::Group {
        policy: WaitPolicy::FailFast,
        targets: vec![
            WaitFor::Conversation { id: first.clone() },
            WaitFor::Conversation { id: second },
        ],
    };
    park(&mut db, &owner, &group, Some(60), &options, 100).unwrap();
    signal(
        &mut db,
        &WaitFor::Conversation { id: first },
        "Conversation run failed",
        110,
    )
    .unwrap();
    assert_eq!(wake(&mut db, 111).unwrap(), 1);
    let wake_msg: String = db
        .query_row(
            "SELECT body FROM messages WHERE thread_id=? AND role='system' ORDER BY id DESC LIMIT 1",
            [&owner],
            |r| r.get(0),
        )
        .unwrap();
    assert!(wake_msg.contains("failed"));
}
#[test]
fn array_wait_any_wakes_on_first_completion() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let mut make_thread = |title: &str| {
        crate::workspace::model::mutate(
            &mut db,
            crate::workspace::model::Mutation::NewThread {
                space: "today".into(),
                title: title.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let owner = make_thread("Owner");
    let first = make_thread("First");
    let second = make_thread("Second");
    init(&db).unwrap();
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let group = WaitFor::Group {
        policy: WaitPolicy::Any,
        targets: vec![
            WaitFor::Conversation { id: first.clone() },
            WaitFor::Conversation { id: second },
        ],
    };
    park(&mut db, &owner, &group, Some(60), &options, 100).unwrap();
    signal(
        &mut db,
        &WaitFor::Conversation { id: first },
        "Winner branch ready",
        110,
    )
    .unwrap();
    assert_eq!(wake(&mut db, 111).unwrap(), 1);
}
#[test]
fn long_term_wait_until_accepts_multi_day_deadline_up_to_90_days() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let owner = crate::workspace::model::mutate(
        &mut db,
        crate::workspace::model::Mutation::NewThread {
            space: "today".into(),
            title: "Owner".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    init(&db).unwrap();
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let start = 1_000_000;
    let three_days_later = start + 3 * 86_400;
    park_until(
        &mut db,
        &owner,
        &WaitFor::Timer {
            at: three_days_later,
        },
        None,
        Some(three_days_later),
        (&options, ""),
        start,
    )
    .unwrap();
    assert_eq!(wake(&mut db, three_days_later - 1).unwrap(), 0);
    assert_eq!(wake(&mut db, three_days_later).unwrap(), 1);

    let too_far = start + 91 * 86_400;
    assert!(park_until(
        &mut db,
        &owner,
        &WaitFor::Timer { at: too_far },
        None,
        Some(too_far),
        (&options, ""),
        start,
    )
    .is_err());
    assert!(park(
        &mut db,
        &owner,
        &WaitFor::Timer {
            at: start + 721 * 60
        },
        Some(721),
        &options,
        start,
    )
    .is_err());
}
#[test]
fn the_retired_interrupted_notice_table_is_dropped_from_existing_profiles() {
    let root = tempdir().unwrap();
    let db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch(
        "CREATE TABLE interrupted_notices_ack(job TEXT PRIMARY KEY,acked_at INTEGER NOT NULL)",
    )
    .unwrap();
    init(&db).unwrap();
    let left: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='interrupted_notices_ack')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!left);
}

fn exercise_reused_followup(legacy: bool) {
    use crate::workspace::model::{self, followups, Mutation};
    let root = tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let mut thread = |title: &str| {
        model::mutate(
            &mut db,
            Mutation::NewThread {
                space: "today".into(),
                title: title.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let owner = thread("Watcher");
    let target = WaitFor::Conversation {
        id: thread("Target"),
    };
    init(&db).unwrap();
    if legacy {
        db.execute_batch("DROP TRIGGER IF EXISTS wait_resumes_clear_deleted_followup")
            .unwrap();
    }
    let mut dispatched = Vec::new();
    let reopened = tempdir().unwrap();
    for (time, result) in [(1000, "first"), (1010, "second")] {
        let options =
            serde_json::from_value(json!({"runner":Gemini,"model":result,"effort":null})).unwrap();
        park(&mut db, &owner, &target, Some(5), &options, time).unwrap();
        if legacy && time == 1010 {
            assert_eq!(
                db.query_row(
                    "SELECT count(*) FROM wait_resumes WHERE followup_id=1",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
            let old = crate::test_support::legacy_copy(
                reopened.path(),
                &db,
                &[
                    "spaces",
                    "threads",
                    "run_jobs",
                    "run_origins",
                    "wait_resumes",
                    "wait_roots",
                    "wait_group_items",
                ],
            );
            old.execute_batch("DROP TRIGGER IF EXISTS wait_resumes_clear_deleted_followup")
                .unwrap();
            drop(old);
            db = model::database(reopened.path()).unwrap();
        }
        signal(&mut db, &target, result, time + 1).unwrap();
        assert_eq!(wake(&mut db, time + 1).unwrap(), 1);
        assert_eq!(followups::list(&db, &owner).unwrap()[0]["id"], 1);
        assert_eq!(
            resume::dispatchable(&mut db, time + 1).unwrap(),
            std::slice::from_ref(&owner)
        );
        assert!(resume::dispatchable(&mut db, time + 1).unwrap().is_empty());
        followups::drain(
            &mut db,
            &owner,
            |_, turn, opts| {
                assert!(turn.text.contains(result));
                assert_eq!(opts.runner, Gemini);
                dispatched.push(serde_json::to_value(opts).unwrap()["model"].clone());
                Ok(())
            },
            || {},
        )
        .unwrap();
        assert_eq!(followups::list(&db, &owner).unwrap(), json!([]));
    }
    assert_eq!(dispatched, [json!("first"), json!("second")]);
    assert_eq!(
        db.query_row("SELECT count(*) FROM wait_resumes", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn consecutive_conversation_wakes_can_reuse_a_drained_followup_id() {
    exercise_reused_followup(false);
}

#[test]
fn initializing_a_legacy_queue_prunes_stale_links_and_preserves_parked_waits() {
    exercise_reused_followup(true);
}

#[test]
fn conversation_wakes_immediately_with_reason_only_after_pending_input_drains() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('s','project','Project','org');
    INSERT INTO threads(id,space_id,title) VALUES('a','s','A'),('b','s','B');
    INSERT INTO messages(thread_id,role,body) VALUES('b','assistant','Reviewed')",
    )
    .unwrap();
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
    for pending in [true, false] {
        if pending {
            crate::workspace::model::followups::add(&db, "b", "More", options.clone()).unwrap();
        }
        let receipt = crate::workspace::tools::call(
            &crate::workspace::tools::Context {
                db: &db,
                root: root.path(),
                thread: "a",
                options: &options,
                notify: &|_| {},
                read_only: false,
            },
            "wait_for",
            &json!({"kind":"session","target":"b","reason":"Check status"}),
        );
        assert_eq!(receipt["waiting"], true, "{receipt}");
        if pending {
            assert_eq!(wake(&mut db, now()).unwrap(), 0);
            db.execute("DELETE FROM followups WHERE thread_id='b'", [])
                .unwrap();
        }
        assert_eq!(wake(&mut db, now()).unwrap(), 1);
        assert_eq!(wake(&mut db, now()).unwrap(), 0);
        let text: String = db
            .query_row("SELECT text FROM followups WHERE thread_id='a'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(
            text.contains("Check status")
                && text.contains("Reviewed")
                && text.contains("completed"),
            "{text}"
        );
        db.execute("DELETE FROM followups", []).unwrap();
    }
}

#[test]
fn idle_background_deadline_is_scheduled_and_result_is_delivered_once_after_reopen() {
    let root = tempdir().unwrap();
    let db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('s','project','Project','org');
    INSERT INTO threads(id,space_id,title) VALUES('a','s','A');
    INSERT INTO thread_run_settings VALUES('a','first','{\"runner\":\"codex\",\"model\":\"selected\"}');
    INSERT INTO background_commands(id,thread_id,recipe,script,cwd,state,started) VALUES('build','a','build','build','.','running',unixepoch()-7201)").unwrap();
    drop(db);
    assert!(next_due(root.path()).unwrap().is_some_and(|at| at <= now()));
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    wake(&mut db, now()).unwrap();
    assert_eq!(
        db.query_row("SELECT state FROM background_commands", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "failed"
    );
    wake(&mut db, now()).unwrap();
    let receipt:String=db.query_row("SELECT text FROM followups WHERE thread_id='a' AND json_extract(options,'$.model')='selected'",[],|r|r.get(0)).unwrap();
    assert!(
        receipt.contains("two hours") && receipt.contains("failed"),
        "{receipt}"
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM followups", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn generation_terminal_transitions_return_each_result_to_its_origin_once() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch(r#"INSERT INTO spaces(id,kind,name,org) VALUES('s','project','Project','org');
    INSERT INTO threads(id,space_id,title) VALUES('a','s','A');
    INSERT INTO thread_run_settings VALUES('a','first','{"runner":"codex","model":"selected"}');
    INSERT INTO creative_jobs(id,thread_id,org,input,state,due,created_at,outputs)
    VALUES('one','a','org','{}','polling',1,1,'["result.wav"]'),('two','a','org','{}','polling',1,1,'[]');"#).unwrap();
    crate::storage::creative::set_test_state(&db, "one", "done", "").unwrap();
    crate::storage::creative::set_test_state(&db, "two", "failed", "provider error").unwrap();
    for _ in 0..2 {
        wake(&mut db, now()).unwrap();
    }
    let (n, text): (i64, String) = db
        .query_row(
            "SELECT count(*),coalesce(group_concat(text),'') FROM followups WHERE thread_id='a'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(n, 2);
    assert!(
        text.contains("result.wav") && text.contains("provider error"),
        "{text}"
    );
    assert_eq!(resume::dispatchable(&mut db, now()).unwrap(), ["a"]);
    assert!(resume::dispatchable(&mut db, now()).unwrap().is_empty());
}

#[test]
fn stop_clears_both_parked_and_ready_wakes_without_dropping_unrelated_input() {
    use crate::workspace::{
        cancel,
        model::{database, followups},
    };
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES('watcher','today','Watch')")
        .unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
    for ready in [false, true] {
        park(
            &mut db,
            "watcher",
            &WaitFor::Timer { at: 15 },
            None,
            &opts,
            1,
        )
        .unwrap();
        if ready {
            assert_eq!(wake(&mut db, 15).unwrap(), 1);
        }
        followups::add(&db, "watcher", "Unrelated", opts.clone()).unwrap();
        cancel::stop_in(root.path(), "watcher".into()).unwrap();
        assert_eq!(wake(&mut db, 100).unwrap(), 0);
        assert!(resume::dispatchable(&mut db, 100).unwrap().is_empty());
        assert_eq!(
            followups::list(&db, "watcher").unwrap()[0]["text"],
            "Unrelated"
        );
        db.execute("DELETE FROM followups", []).unwrap();
    }
}

#[test]
fn existing_profile_preserves_records_and_avoids_duplicate_group_result_on_upgrade() {
    use crate::workspace::model::{database, followups};
    let (_profile, mut db) = crate::test_support::profile_database();
    db.execute(
        "INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES('today','today','Today','')",
        [],
    )
    .unwrap();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES('a','today','Original');
    INSERT INTO journal(kind,org,day,tag,title,body) VALUES('todo','personal','2030-01-01','','Original','');
    INSERT INTO background_commands(id,thread_id,recipe,script,cwd,state) VALUES('check','a','check','check','.','running')").unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
    let group = WaitFor::Group {
        policy: WaitPolicy::AllSettled,
        targets: vec![WaitFor::Background { id: "check".into() }],
    };
    park_until(
        &mut db,
        "a",
        &group,
        None,
        None,
        (&opts, "Review result"),
        now(),
    )
    .unwrap();
    let new = tempdir().unwrap();
    let old = crate::test_support::legacy_copy(
        new.path(),
        &db,
        &[
            "spaces",
            "threads",
            "journal",
            "background_commands",
            "run_jobs",
            "run_origins",
            "wait_group_items",
            "wait_resumes",
            "wait_roots",
        ],
    );
    old.execute_batch(
        "DROP TRIGGER background_receipt; DROP TABLE async_results; DROP TABLE journal_record_keys;",
    ).unwrap();
    drop(old);
    let mut db = database(new.path()).unwrap();
    crate::organizations::background::finish(&mut db, "check", "failed", Some(7), "log tail")
        .unwrap();
    assert_eq!(wake(&mut db, now()).unwrap(), 1);
    assert_eq!(wake(&mut db, now()).unwrap(), 0);
    let rows = followups::list(&db, "a").unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    let content = rows[0]["text"].as_str().unwrap();
    for expected in ["Review result", "failed", "exit 7", "log tail"] {
        assert!(content.contains(expected), "{content}");
    }
    assert_eq!(
        db.query_row("SELECT title FROM journal", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "Original"
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM journal_record_keys", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn one_automatic_success_is_not_replayed_after_the_receipt_is_drained() {
    use crate::workspace::model::{database, followups};
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES('a','today','Command');
        INSERT INTO thread_run_settings VALUES('a','first','{\"runner\":\"codex\",\"model\":\"selected\"}');
        INSERT INTO background_commands(id,thread_id,recipe,script,cwd,state) VALUES('test','a','test','test','.','running');").unwrap();
    crate::organizations::background::finish(&mut db, "test", "complete", Some(0), "passed")
        .unwrap();
    assert_eq!(wake(&mut db, now()).unwrap(), 1);
    let claim = followups::claim(&mut db, "a").unwrap().unwrap();
    assert!(claim.text.contains("passed"));
    followups::finish(&db, &claim, Ok(())).unwrap();
    assert_eq!(wake(&mut db, now()).unwrap(), 0);
    assert!(followups::claim(&mut db, "a").unwrap().is_none());
}

#[test]
fn an_early_timer_does_not_end_a_group_with_a_held_instruction() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO threads(id,space_id,title) VALUES('a','today','A'),('b','today','B');
    INSERT INTO messages(thread_id,role,body) VALUES('b','assistant','Earlier');
    INSERT INTO followups(thread_id,text,options,rank,state) VALUES('b','Editing','{}',1,'held')",
    )
    .unwrap();
    let options = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
    let group = WaitFor::Group {
        policy: WaitPolicy::AllSettled,
        targets: vec![
            WaitFor::Timer { at: 10 },
            WaitFor::Conversation { id: "b".into() },
        ],
    };
    park(&mut db, "a", &group, None, &options, 1).unwrap();
    assert_eq!(wake(&mut db, 10).unwrap(), 0);
    db.execute_batch("DELETE FROM followups WHERE thread_id='b'; INSERT INTO messages(thread_id,role,body) VALUES('b','assistant','Later')").unwrap();
    assert_eq!(wake(&mut db, 12).unwrap(), 1);
    let text: String = db
        .query_row("SELECT text FROM followups WHERE thread_id='a'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(text.contains("Later") && !text.contains("Earlier"));
}

#[test]
fn f04_05_swarm_board_wait_parks_and_resumes_when_board_integrates() {
    let root = tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES
         ('p1','project','Repo One','org_a','/tmp/r1'),
         ('p2','project','Repo Two','org_b','/tmp/r2');
         INSERT INTO threads(id,space_id,title) VALUES('a','p1','Lead'),('foreign','p2','Other');
         INSERT INTO swarm_boards(id,org,repo_root,title,created_at,project_id,lead_thread_id,staging_branch,state,updated_at) VALUES
         ('b-team','org_a','/tmp/r1','Team','10','p1','a','team/b-team','active',10);",
    )
    .unwrap();
    let options = serde_json::from_value(json!({"runner":"codex","model":""})).unwrap();
    let target = WaitFor::SwarmBoard {
        id: "b-team".into(),
    };
    assert!(park(&mut db, "foreign", &target, None, &options, 10).is_err());

    park(&mut db, "a", &target, None, &options, 10).unwrap();
    assert_eq!(wake(&mut db, 11).unwrap(), 0);

    db.execute(
        "UPDATE swarm_boards SET state='done', summary='Merged 2 branches', updated_at=12 WHERE id='b-team'",
        [],
    )
    .unwrap();
    assert_eq!(wake(&mut db, 13).unwrap(), 1);
    let text: String = db
        .query_row("SELECT text FROM followups WHERE thread_id='a'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(
        text.contains("team/b-team") && text.contains("Merged 2 branches"),
        "{text}"
    );
}

#[test]
fn f03_03_wire_packet_forwards_structured_lead_items_and_plan() {
    let report = json!({
        "source": "agent_report",
        "status": "partial",
        "summary": "Investigated root cause",
        "lead": "Two bottlenecks found in synthesis.",
        "items": [
            { "label": "Synth", "detail": "Fixed sine oscillator" },
            { "label": "Camera", "detail": "Only 5 presets" }
        ],
        "plan": "Add presets and wavetable variation",
        "evidence": ["checked render.rs"],
        "evidenceKind": "direct",
        "basis": "source read",
        "remaining": ["render v5"]
    })
    .to_string();
    let encoded = resume::wire_packet("t1", "running", Some(&report)).unwrap();
    let decoded: serde_json::Value = serde_json::from_str(&encoded).unwrap();
    assert_eq!(decoded["lead"], "Two bottlenecks found in synthesis.");
    assert_eq!(decoded["plan"], "Add presets and wavetable variation");
    assert_eq!(decoded["items"][0]["label"], "Synth");
    assert_eq!(decoded["items"][1]["detail"], "Only 5 presets");
}
