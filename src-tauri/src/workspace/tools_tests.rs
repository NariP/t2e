use super::*;
use crate::test_support::{conversation, folders, profile_database, project as create_project};
use crate::workspace::model::{self, database};
use tempfile::tempdir;

fn options() -> crate::workspace::Options {
    serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap()
}
fn call(db: &Connection, thread: &str, action: &str, args: &Value) -> Value {
    call_noting(db, thread, action, args, &|_| {})
}
pub(super) fn call_noting(
    db: &Connection,
    thread: &str,
    action: &str,
    args: &Value,
    notify: &dyn Fn(Effect),
) -> Value {
    call_as(db, thread, action, args, notify, false)
}
pub(super) fn call_as(
    db: &Connection,
    thread: &str,
    action: &str,
    args: &Value,
    notify: &dyn Fn(Effect),
    read_only: bool,
) -> Value {
    let root = db.path().map(std::path::PathBuf::from).unwrap();
    super::call(
        &Context {
            db,
            root: root.parent().unwrap(),
            thread,
            options: &options(),
            notify,
            read_only,
        },
        action,
        args,
    )
}

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    thread: String,
    sibling: String,
    foreign: String,
    other: String,
}
fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}
fn text(value: &Value) -> String {
    value.as_str().unwrap().to_owned()
}
fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    let folders = folders(2);
    let project = create_project(&mut db, folders[0].path(), "personal");
    let other = create_project(&mut db, folders[1].path(), "personal");
    let thread = conversation(&mut db, &project, "Release plan");
    let sibling = conversation(&mut db, &project, "Contract review");
    let foreign = conversation(&mut db, &other, "Private notes");
    for (id, role, body) in [
        (&thread, "user", "Plan the release"),
        (&thread, "assistant", "Drafted the plan"),
        (&sibling, "user", "Check the contract"),
        (&sibling, "assistant", "Two clauses need a second look"),
        (&foreign, "user", "Keep this elsewhere"),
    ] {
        db.execute(
            "INSERT INTO messages(thread_id,role,body) VALUES(?,?,?)",
            rusqlite::params![id, role, body],
        )
        .unwrap();
    }
    Fixture {
        profile,
        _folders: folders,
        db,
        thread,
        sibling,
        foreign,
        other,
    }
}
#[test]
fn sessions_lists_only_conversations_of_the_same_project() {
    let f = fixture();
    let listed = call(&f.db, &f.thread, "sessions", &json!({}));
    let rows = listed["sessions"].as_array().unwrap();
    let ids: Vec<_> = rows.iter().map(|r| text(&r["id"])).collect();
    assert!(ids.contains(&f.thread) && ids.contains(&f.sibling));
    assert!(!ids.contains(&f.foreign));
    assert_eq!(listed["total"], 2);
    let found = call(&f.db, &f.thread, "sessions", &json!({"query":"contract"}));
    assert_eq!(found["sessions"][0]["id"], json!(f.sibling));
    assert_eq!(
        found["sessions"][0]["lastReply"],
        "Two clauses need a second look"
    );
    f.db.execute("UPDATE threads SET archived=1 WHERE id=?", [&f.sibling])
        .unwrap();
    assert_eq!(call(&f.db, &f.thread, "sessions", &json!({}))["total"], 1);
    assert_eq!(
        call(
            &f.db,
            &f.thread,
            "sessions",
            &json!({"includeArchived":true})
        )["total"],
        2
    );
}
#[test]
fn history_reads_this_project_in_pages_and_refuses_another_project() {
    let f = fixture();
    let own = call(
        &f.db,
        &f.thread,
        "conversation_history",
        &json!({"limit":1}),
    );
    assert_eq!(own["messages"][0]["text"], "Plan the release");
    assert_eq!(own["messages"][0]["role"], "user");
    assert!(own["messages"][0]["id"].is_i64());
    assert_eq!(own["total"], 2);
    assert_eq!(own["nextOffset"], 1);
    let latest = call(
        &f.db,
        &f.thread,
        "session_messages",
        &json!({"sessionId":f.sibling,"latest":true,"limit":1}),
    );
    assert_eq!(
        latest["messages"][0]["text"],
        "Two clauses need a second look"
    );
    let refused = call(
        &f.db,
        &f.thread,
        "conversation_history",
        &json!({"sessionId":f.foreign}),
    );
    assert!(refused["error"].is_string());
    assert!(refused.get("messages").is_none());
}
#[test]
fn memory_is_saved_and_read_back_within_the_project() {
    let f = fixture();
    let saved = call(
        &f.db,
        &f.thread,
        "memory_save",
        &json!({"title":"Release day","content":"Ship on Thursdays","kind":"decision"}),
    );
    let id = saved["id"].as_i64().unwrap();
    let listed = call(
        &f.db,
        &f.thread,
        "memory_list",
        &json!({"query":"thursdays"}),
    );
    assert_eq!(listed["memories"][0]["id"], id);
    assert_eq!(listed["memories"][0]["kind"], "decision");
    let full = call(&f.db, &f.thread, "memory_list", &json!({"id":id}));
    assert_eq!(full["content"], "Release day\nShip on Thursdays");
    assert_eq!(
        call(&f.db, &f.foreign, "memory_list", &json!({}))["memories"],
        json!([])
    );
    assert!(call(&f.db, &f.foreign, "memory_list", &json!({"id":id}))["error"].is_string());
    assert!(call(
        &f.db,
        &f.thread,
        "memory_save",
        &json!({"title":"x","content":"y","kind":"secret"})
    )["error"]
        .is_string());
}
#[test]
fn an_unconnected_action_says_which_actions_work() {
    let f = fixture();
    let reply = call(
        &f.db,
        &f.thread,
        "playwright_browser",
        &json!({"action":"open"}),
    );
    let message = reply["error"].as_str().unwrap();
    for name in super::available() {
        assert!(message.contains(name));
    }
}
#[test]
fn the_key_entry_form_opens_as_a_panel_and_terminals_answer_in_the_conversation() {
    let f = fixture();
    let reply = call(
        &f.db,
        &f.thread,
        "open_panel",
        &json!({"panel":"vault-add"}),
    );
    assert_eq!(
        reply,
        json!({"panel":"vault-add","targetOrg":"personal","ui":null})
    );
    let listed = call(&f.db, &f.thread, "terminal", &json!({"action":"list"}));
    assert!(listed["terminals"].is_array(), "{listed}");
    assert!(call(&f.db, &f.thread, "request_secret", &json!({}))["error"].is_string());
}
#[test]
fn wait_for_parks_the_conversation_until_the_other_one_finishes() {
    let f = fixture();
    let parked = call(
        &f.db,
        &f.thread,
        "wait_for",
        &json!({"kind":"session","target":f.sibling,"reason":"Contract answer","timeoutMinutes":30}),
    );
    assert_eq!(parked["waiting"], true);
    let waiting: i64 = f
        .db
        .query_row(
            "SELECT count(*) FROM run_jobs j JOIN wait_resumes w ON w.job_id=j.id WHERE j.thread_id=? AND j.state='waiting'",
            [&f.thread],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(waiting, 1);
    for refused in [
        json!({"kind":"session","target":f.thread,"reason":"Myself"}),
        json!({"kind":"session","reason":"No target"}),
        json!({"kind":"time","reason":"Too long","timeoutMinutes":721}),
        json!({"kind":"moon","target":"x","reason":"Unknown"}),
        json!({"kind":"time","reason":"","timeoutMinutes":5}),
    ] {
        assert!(call(&f.db, &f.thread, "wait_for", &refused)["error"].is_string());
    }
    assert!(call(
        &f.db,
        &f.thread,
        "wait_for",
        &json!({"kind":"time","reason":"Deploy","timeoutMinutes":5})
    )["waiting"]
        .as_bool()
        .unwrap());
    let _ = &f.profile;
}
#[test]
fn send_session_queues_an_instruction_for_a_conversation_of_the_same_project() {
    let f = fixture();
    let started = std::cell::RefCell::new(vec![]);
    let sent = call_noting(
        &f.db,
        &f.thread,
        "send_session",
        &json!({"targetId":f.sibling,"instruction":"Summarise the open clauses"}),
        &|effect| {
            if let Effect::Drain(id) = effect {
                started.borrow_mut().push(id.to_owned())
            }
        },
    );
    assert_eq!(sent["queued"], true);
    assert_eq!(*started.borrow(), vec![f.sibling.clone()]);
    let queued = model::followups::list(&f.db, &f.sibling).unwrap();
    assert_eq!(queued[0]["text"], "Summarise the open clauses");
    f.db.execute("UPDATE threads SET archived=1 WHERE id=?", [&f.sibling])
        .unwrap();
    for (target, instruction) in [
        (&f.sibling, "Archived"),
        (&f.foreign, "Other project"),
        (&f.thread, "Myself"),
    ] {
        let refused = call_noting(
            &f.db,
            &f.thread,
            "send_session",
            &json!({"targetId":target,"instruction":instruction}),
            &|_| panic!("a refused instruction started a conversation"),
        );
        assert!(refused["error"].is_string());
    }
    assert!(model::followups::list(&f.db, &f.foreign)
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());
}
#[test]
fn a_routine_is_saved_for_this_project_and_listed_back() {
    let f = fixture();
    let woke = std::cell::Cell::new(false);
    let saved = call_noting(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"id":"","name":"Morning check","provider":"claude","prompt":"Check the build","nextRun":"2030-01-02T09:00:00+09:00","repeat":"daily","enabled":true}),
        &|effect| woke.set(woke.get() || matches!(effect, Effect::Routines)),
    );
    let id = saved["id"].as_str().unwrap().to_owned();
    assert!(woke.get());
    let listed = call(&f.db, &f.thread, "routines", &json!({}));
    let row = &listed["routines"][0];
    assert_eq!(row["id"], json!(id));
    assert_eq!(row["spec"]["name"], "Morning check");
    assert_eq!(row["spec"]["trigger"]["repeat"], "daily");
    assert_eq!(row["enabled"], true);
    let renamed = call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"id":id,"name":"Evening check","prompt":"Check the build","nextRun":"2030-01-02T18:00:00+09:00","repeat":"once","enabled":false,"targetSessionId":f.sibling}),
    );
    assert_eq!(renamed["id"], json!(id));
    let listed = call(&f.db, &f.thread, "routines", &json!({}));
    assert_eq!(listed["routines"].as_array().unwrap().len(), 1);
    assert_eq!(listed["routines"][0]["spec"]["sessionId"], json!(f.sibling));
    let canonical = call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"id":id,"name":"Evening check","prompt":"Check the build","nextRun":"2030-01-02T18:00:00+09:00","repeat":"once","enabled":false,"sessionId":f.sibling}),
    );
    assert_eq!(canonical["id"], json!(id));
    for refused in [
        json!({"id":"","name":"Bad time","prompt":"x","nextRun":"tomorrow","repeat":"daily","enabled":true}),
        json!({"id":"","name":"Elsewhere","prompt":"x","nextRun":"2030-01-02T09:00:00Z","repeat":"daily","enabled":true,"targetSessionId":f.foreign}),
        json!({"id":"","name":"Conflicting session","nextRun":"2030-01-02T09:00:00Z","sessionId":null,"targetSessionId":f.sibling}),
        json!({"id":"","name":"Bad repeat","prompt":"x","nextRun":"2030-01-02T09:00:00Z","repeat":"hourly","enabled":true}),
    ] {
        assert!(call(&f.db, &f.thread, "routine_save", &refused)["error"].is_string());
    }
}
#[test]
fn editing_a_routine_keeps_every_saved_value_the_edit_leaves_out() {
    let f = fixture();
    let saved = call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"id":"","name":"Morning check","provider":"claude","prompt":"Check the build","nextRun":"2030-01-02T09:00:00+09:00","repeat":"daily","enabled":true,"sessionId":f.sibling,"whenBusy":"skip","precheck":{"command":"true","timeoutSecs":5}}),
    );
    let id = saved["id"].as_str().unwrap().to_owned();
    f.db.execute(
        "UPDATE routines SET enabled=0,definition=json_set(definition,'$.options.model','sonnet','$.options.effort','high') WHERE id=?",
        [&id],
    )
    .unwrap();
    let before = call(&f.db, &f.thread, "routines", &json!({}))["routines"][0].clone();
    let renamed = call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"id":id,"name":"Evening check"}),
    );
    assert_eq!(renamed["id"], json!(id), "{renamed}");
    let after = call(&f.db, &f.thread, "routines", &json!({}))["routines"][0].clone();
    assert_eq!(after["spec"]["name"], "Evening check");
    assert_eq!(after["enabled"], false, "a paused routine stays paused");
    for kept in [
        "prompt",
        "options",
        "trigger",
        "sessionId",
        "whenBusy",
        "precheck",
    ] {
        assert_eq!(after["spec"][kept], before["spec"][kept], "{kept}");
    }
    assert_eq!(after["spec"]["options"]["model"], "sonnet");
    assert_eq!(after["spec"]["options"]["effort"], "high");
    call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"id":id,"provider":"codex","sessionId":null,"precheck":null,"enabled":true}),
    );
    let moved = call(&f.db, &f.thread, "routines", &json!({}))["routines"][0].clone();
    assert_eq!(moved["enabled"], true);
    assert_eq!(moved["spec"]["options"]["runner"], "codex");
    assert_eq!(
        moved["spec"]["options"]["model"], "",
        "a model belongs to its runner"
    );
    assert!(moved["spec"]["options"]["effort"].is_null());
    assert!(moved["spec"]["sessionId"].is_null());
    assert!(moved["spec"]["precheck"].is_null());
    assert_eq!(moved["spec"]["name"], "Evening check");
    assert_eq!(moved["spec"]["whenBusy"], "skip");
}
#[test]
fn todos_are_saved_finished_and_removed_within_the_conversation_scope() {
    let f = fixture();
    let saved = call(
        &f.db,
        &f.thread,
        "journal_save",
        &json!({"kind":"todo","date":"2030-01-02","title":"Send the notes","content":"After the review","topic":"release"}),
    );
    let id = saved["id"].as_i64().unwrap();
    let listed = call(&f.db, &f.thread, "journal_list", &json!({}));
    assert_eq!(listed["records"][0]["title"], "Send the notes");
    assert_eq!(listed["records"][0]["done"], false);
    assert_eq!(
        call(&f.db, &f.foreign, "journal_list", &json!({}))["records"],
        json!([])
    );
    for action in ["todo_update", "journal_delete"] {
        assert!(
            call(&f.db, &f.foreign, action, &json!({"id":id,"done":true}))["error"].is_string()
        );
    }
    call(
        &f.db,
        &f.thread,
        "todo_update",
        &json!({"id":id,"date":"2030-01-03","done":true,"evidence":"Sent on Thursday"}),
    );
    let row = &call(&f.db, &f.thread, "journal_list", &json!({}))["records"][0];
    assert_eq!(row["date"], "2030-01-03");
    assert_eq!(row["title"], "Send the notes");
    assert_eq!(row["done"], true);
    assert_eq!(row["evidence"], "Sent on Thursday");
    assert!(call(
        &f.db,
        &f.thread,
        "journal_save",
        &json!({"kind":"todo","date":"someday","title":"Bad date","content":""})
    )["error"]
        .is_string());
    assert_eq!(
        call(&f.db, &f.thread, "journal_delete", &json!({"id":id}))["deleted"],
        true
    );
    assert_eq!(
        call(&f.db, &f.thread, "journal_list", &json!({}))["records"],
        json!([])
    );
}
#[test]
fn a_task_is_handed_to_a_project_once_and_can_be_withdrawn_before_it_runs() {
    let f = fixture();
    let started = std::cell::RefCell::new(vec![]);
    let note = |effect: Effect| {
        if let Effect::Start { thread, text, .. } = effect {
            started
                .borrow_mut()
                .push((thread.to_owned(), text.to_owned()))
        }
    };
    let order =
        json!({"requestId":"job-1","projectId":f.other,"title":"Notes","prompt":"Draft the notes"});
    let first = call_noting(&f.db, &f.thread, "bot_run", &order, &note);
    let child = first["sessionId"].as_str().unwrap().to_owned();
    assert_eq!(first["started"], true);
    let again = call_noting(&f.db, &f.thread, "bot_run", &order, &note);
    assert_eq!(again["sessionId"], json!(child));
    assert_eq!(again["started"], false);
    assert_eq!(
        *started.borrow(),
        vec![(child.clone(), "Draft the notes".to_owned())]
    );
    let refused = call_noting(
        &f.db,
        &f.thread,
        "bot_run",
        &json!({"requestId":"job-2","projectId":"missing","title":"x","prompt":"y"}),
        &|_| panic!("a refused task was started"),
    );
    assert!(refused["error"].is_string());
    assert_eq!(
        call(
            &f.db,
            &f.thread,
            "bot_stop",
            &json!({"id":"any","sessionId":child})
        )["stopped"],
        true
    );
    let state: String =
        f.db.query_row("SELECT state FROM tasks WHERE request='job-1'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(state, "cancelled");
    let request = json!({"id":"any","sessionId":child});
    assert!(call(&f.db, &f.foreign, "bot_stop", &request)["error"].is_string());
    let away = call(&f.db, &f.thread, "bot_stop", &request);
    assert_eq!(away["putAway"], true);
    let archived: bool =
        f.db.query_row("SELECT archived FROM threads WHERE id=?", [&child], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(archived);
    assert!(call(&f.db, &f.thread, "bot_stop", &request)["error"].is_string());
    assert_eq!(
        call(&f.db, &f.thread, "bots", &json!({}))["bots"],
        json!([])
    );
}
#[test]
fn only_declared_project_scripts_run_in_the_background() {
    let f = fixture();
    std::fs::write(
        f._folders[0].path().join("package.json"),
        r#"{"scripts":{"render":"node render.mjs"}}"#,
    )
    .unwrap();
    let listed = call(&f.db, &f.thread, "background_tasks", &json!({}));
    assert_eq!(listed["scripts"]["render"], "node render.mjs");
    assert_eq!(listed["jobs"], json!([]));
    let refused = call(
        &f.db,
        &f.thread,
        "background_run",
        &json!({"command":"rm -rf build","requestId":"7f3c2f0e-6f0b-4a53-9d55-3b0a6f1f6a11"}),
    );
    assert!(refused["error"].as_str().unwrap().contains("render"));
    let queued = call(
        &f.db,
        &f.thread,
        "background_run",
        &json!({"command":"render","requestId":"7f3c2f0e-6f0b-4a53-9d55-3b0a6f1f6a11"}),
    );
    assert_eq!(queued["jobId"], "7f3c2f0e-6f0b-4a53-9d55-3b0a6f1f6a11");
    let listed = call(&f.db, &f.thread, "background_tasks", &json!({}));
    assert_eq!(listed["jobs"][0]["recipe"], "render");
    assert!(call(
        &f.db,
        &f.thread,
        "background_run",
        &json!({"command":"render","requestId":"not-a-uuid"})
    )["error"]
        .is_string());
}
#[test]
fn bot_stop_ends_a_started_task_by_its_conversation_and_frees_its_place() {
    let f = fixture();
    let order = json!({"requestId":"job-run","projectId":f.other,"title":"Notes","prompt":"Draft the notes"});
    let child = call(&f.db, &f.thread, "bot_run", &order)["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();
    f.db.execute(
        "INSERT INTO deliveries(request,thread_id,text,state) VALUES('job-run',?,'Draft the notes','submitted')",
        [&child],
    )
    .unwrap();
    model::followups::add(&f.db, &child, "Also add a summary", options()).unwrap();
    let stopped = call(
        &f.db,
        &f.thread,
        "bot_stop",
        &json!({"id":"any","sessionId":child}),
    );
    assert_eq!(stopped["stopped"], true);
    assert_eq!(stopped["droppedQueued"], 1);
    let state: String =
        f.db.query_row("SELECT state FROM tasks WHERE request='job-run'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(state, "cancelled");
    assert!(call(
        &f.db,
        &f.foreign,
        "bot_stop",
        &json!({"id":"any","sessionId":child})
    )["error"]
        .is_string());
}
#[test]
fn a_task_that_cannot_start_gives_its_place_back() {
    let f = fixture();
    let order =
        json!({"requestId":"job-dead","projectId":f.other,"title":"Notes","prompt":"Draft"});
    let child = call(&f.db, &f.thread, "bot_run", &order)["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();
    model::delegation::abandon(&f.db, &child, "job-dead", "The runner is not installed.").unwrap();
    let state: String =
        f.db.query_row(
            "SELECT state FROM tasks WHERE request='job-dead'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(state, "failed");
    let shown: String =
        f.db.query_row(
            "SELECT body FROM messages WHERE thread_id=? AND role='error'",
            [&child],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(shown, "The runner is not installed.");
}
#[test]
fn a_handed_off_task_runs_on_the_tier_the_bot_chose() {
    let f = fixture();
    crate::profile::ProfileRoot(f.profile.path().to_owned())
        .write(
            "preferences",
            &json!({"tiers":{"design":{"claude":{"model":"opus","effort":"high"}},"build":{"claude":{"model":"sonnet","effort":"low"}}}}),
        )
        .unwrap();
    let models = std::cell::RefCell::new(vec![]);
    let note = |effect: Effect| {
        if let Effect::Start { options, .. } = effect {
            models.borrow_mut().push(options.model().to_owned())
        }
    };
    for (request, tier) in [
        ("job-design", json!("design")),
        ("job-default", Value::Null),
    ] {
        call_noting(
            &f.db,
            &f.thread,
            "bot_run",
            &json!({"requestId":request,"projectId":f.other,"title":"Notes","prompt":request,"tier":tier}),
            &note,
        );
    }
    assert_eq!(
        *models.borrow(),
        vec!["opus".to_owned(), "sonnet".to_owned()]
    );
    assert!(call(
        &f.db,
        &f.thread,
        "bot_run",
        &json!({"requestId":"job-bad","projectId":f.other,"title":"Notes","prompt":"x","tier":"lead"})
    )["error"]
        .is_string());
}
#[test]
fn a_task_runs_on_the_ai_the_user_named_without_changing_the_model_table() {
    let f = fixture();
    let preferences = json!({"tierRunners":{"build":"gemini"},"tiers":{"build":{"codex":{"model":"codex-build","effort":"low"}}}});
    crate::profile::ProfileRoot(f.profile.path().to_owned())
        .write("preferences", &preferences)
        .unwrap();
    let ready = |id: &str| json!({"installed":true,"subscription":id != "claude"});
    std::fs::write(
        f.profile.path().join("fixture-engines.json"),
        json!({"claude":ready("claude"),"codex":ready("codex"),"gemini":ready("gemini")})
            .to_string(),
    )
    .unwrap();
    let started = std::cell::RefCell::new(vec![]);
    let note = |effect: Effect| {
        if let Effect::Start { options, .. } = effect {
            let runner = serde_json::to_value(&options).unwrap()["runner"].clone();
            started
                .borrow_mut()
                .push((runner, options.model().to_owned()));
        }
    };
    let run = |request: &str, runner: Value, session: Value| {
        let mut order = json!({"requestId":request,"projectId":f.other,"prompt":"Draw one image","runner":runner});
        if !session.is_null() {
            order["sessionId"] = session;
        }
        call_noting(&f.db, &f.thread, "bot_run", &order, &note)
    };
    let named = run("named", json!("codex"), Value::Null);
    run("default", Value::Null, Value::Null);
    let unavailable = run("missing", json!("claude"), Value::Null);
    let reason = unavailable["error"].as_str().unwrap();
    assert!(
        reason.contains("Claude") && reason.contains("Ready: Codex, Gemini"),
        "{reason}"
    );
    assert!(run("unknown", json!("other"), Value::Null)["error"].is_string());
    assert!(run("again", json!("codex"), named["sessionId"].clone())["error"].is_string());
    let started = started.borrow();
    assert_eq!(started.len(), 2);
    assert_eq!(started[0], (json!("codex"), "codex-build".to_owned()));
    assert_eq!(started[1].0, json!("gemini"));
}
#[test]
fn a_background_command_this_conversation_started_can_be_stopped() {
    let f = fixture();
    std::fs::write(
        f._folders[0].path().join("package.json"),
        r#"{"scripts":{"render":"node render.mjs"}}"#,
    )
    .unwrap();
    call(&f.db, &f.thread, "background_tasks", &json!({}));
    let mut sleeper = std::process::Command::new("/bin/sleep");
    std::os::unix::process::CommandExt::process_group(&mut sleeper, 0);
    let mut child = sleeper.arg("30").spawn().unwrap();
    f.db.execute(
        "INSERT INTO background_commands(id,thread_id,recipe,script,cwd,state,pid,started) VALUES('11111111-1111-4111-8111-111111111111',?,'render','node render.mjs','/tmp','running',?,unixepoch())",
        rusqlite::params![f.thread, child.id()],
    )
    .unwrap();
    f.db.execute(
        "INSERT INTO background_commands(id,thread_id,recipe,script,cwd,state) VALUES('22222222-2222-4222-8222-222222222222',?,'render','node render.mjs','/tmp','queued')",
        [&f.thread],
    )
    .unwrap();
    assert!(call(
        &f.db,
        &f.foreign,
        "background_stop",
        &json!({"jobId":"11111111-1111-4111-8111-111111111111"})
    )["error"]
        .is_string());
    for id in [
        "11111111-1111-4111-8111-111111111111",
        "22222222-2222-4222-8222-222222222222",
    ] {
        assert_eq!(
            call(&f.db, &f.thread, "background_stop", &json!({"jobId":id}))["stopped"],
            true
        );
    }
    let status = child.wait().unwrap();
    assert!(!status.success());
    let states: Vec<String> =
        f.db.prepare("SELECT state FROM background_commands ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
    assert_eq!(states, vec!["cancelled", "cancelled"]);
}
#[test]
fn a_repeating_reminder_is_a_routine_marked_as_a_reminder() {
    let f = fixture();
    let saved = call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"id":"","purpose":"reminder","name":"Stand-up","prompt":"Remind me about the stand-up","nextRun":"2030-01-02T09:00:00+09:00","repeat":"weekdays","enabled":true}),
    );
    assert!(saved["id"].is_string(), "{saved}");
    let listed = call(&f.db, &f.thread, "routines", &json!({}));
    assert_eq!(listed["routines"][0]["spec"]["purpose"], "reminder");
    assert_eq!(
        listed["routines"][0]["spec"]["trigger"]["repeat"],
        "weekdays"
    );
    assert!(call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"id":"","purpose":"alarm","name":"x","prompt":"y","nextRun":"2030-01-02T09:00:00Z","repeat":"daily","enabled":true})
    )["error"]
        .is_string());
}

#[test]
fn a_saved_script_runs_its_tool_steps_without_the_model_and_stops_at_the_failed_step() {
    let f = fixture();
    let save = |thread: &str, body: Value| call(&f.db, thread, "script_save", &body);
    for bad in [
        json!({"name":"loop","steps":[{"action":"script_run","input":{}}]}),
        json!({"name":"park","steps":[{"action":"wait_for","input":{}}]}),
        json!({"name":"missing","steps":[{"action":"memory_list","input":{"query":"{{inputs.day}}"}}]}),
        json!({"name":"ahead","steps":[{"action":"memory_list","input":{"query":"{{steps.0.total}}"}}]}),
        json!({"name":"","steps":[{"action":"memory_list","input":{}}]}),
    ] {
        assert!(save(&f.thread, bad.clone())["error"].is_string(), "{bad}");
    }
    let saved = save(
        &f.thread,
        json!({"name":"Note release","description":"Save the release day","scope":"project",
        "inputs":{"day":{"type":"string","description":"Weekday"}},
        "steps":[
            {"action":"memory_save","input":{"title":"Release day","content":"Ship on {{inputs.day}}","kind":"decision"}},
            {"action":"memory_list","input":{"query":"{{inputs.day}}"}},
            {"action":"journal_delete","input":{"id":"{{steps.1.total}}"}}
        ]}),
    );
    assert_eq!(saved["version"], 1, "{saved}");
    save(
        &f.thread,
        json!({"name":"Everywhere","scope":"global","steps":[{"action":"bots","input":{}}]}),
    );
    let names = |thread: &str| -> Vec<String> {
        call(&f.db, thread, "script_list", &json!({}))["scripts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| text(&r["name"]))
            .collect()
    };
    assert_eq!(names(&f.sibling), ["Everywhere", "Note release"]);
    assert_eq!(names(&f.foreign), ["Everywhere"]);
    assert!(call(
        &f.db,
        &f.foreign,
        "script_run",
        &json!({"name":"Note release","inputs":{"day":"Thursday"}})
    )["error"]
        .is_string());
    assert!(call(
        &f.db,
        &f.thread,
        "script_run",
        &json!({"name":"Note release"})
    )["error"]
        .is_string());
    let out = call(
        &f.db,
        &f.thread,
        "script_run",
        &json!({"name":"Note release","inputs":{"day":"Thursday"}}),
    );
    assert_eq!(out["ok"], false, "{out}");
    assert_eq!(out["failedStep"], 2);
    assert_eq!(out["completedSteps"], 2);
    assert_eq!(out["results"][1]["total"], 1);
    let memory = call(
        &f.db,
        &f.sibling,
        "memory_list",
        &json!({"query":"thursday"}),
    );
    assert_eq!(memory["total"], 1);
    let listed = call(&f.db, &f.thread, "script_list", &json!({}));
    let stats = &listed["scripts"][1]["stats"];
    assert_eq!(
        (stats["runs"].as_i64(), stats["failures"].as_i64()),
        (Some(1), Some(1))
    );
    let again = save(
        &f.thread,
        json!({"name":"Note release","scope":"project","steps":[{"action":"bots","input":{}}]}),
    );
    assert_eq!(again["version"], 2);
    let ran = call(
        &f.db,
        &f.thread,
        "script_run",
        &json!({"name":"Note release"}),
    );
    assert_eq!(ran["ok"], true, "{ran}");
}

#[test]
fn a_run_is_told_which_saved_scripts_it_can_use_here() {
    let f = fixture();
    assert_eq!(super::script_context(&f.db, &f.thread).unwrap(), "");
    call(
        &f.db,
        &f.thread,
        "script_save",
        &json!({"name":"Note release","description":"Save the release day","scope":"project",
            "inputs":{"day":{"type":"string","description":"Weekday"}},
            "steps":[{"action":"memory_save","input":{"title":"Release day","content":"Ship on {{inputs.day}}"}}]}),
    );
    let here = super::script_context(&f.db, &f.sibling).unwrap();
    assert!(here.contains("script_run"), "{here}");
    assert!(
        here.contains("- Note release: Save the release day (inputs: day)"),
        "{here}"
    );
    assert_eq!(super::script_context(&f.db, &f.foreign).unwrap(), "");
}

#[test]
fn storage_is_reported_and_previewed_in_chat_and_cleaned_only_through_the_reviewed_card() {
    let f = fixture();
    let root = f.profile.path();
    std::fs::create_dir_all(root.join("managed/cache")).unwrap();
    std::fs::write(root.join("managed/cache/old.bin"), vec![0u8; 100]).unwrap();
    std::fs::write(root.join("managed/cache/new.bin"), vec![0u8; 40]).unwrap();
    let report = call(&f.db, &f.thread, "storage", &json!({"action":"report"}));
    assert_eq!(report["totals"]["cache"], 140, "{report}");
    assert_eq!(report["reclaimable"], 140);
    assert!(call(
        &f.db,
        &f.thread,
        "storage",
        &json!({"action":"preview","selected":[]})
    )["error"]
        .is_string());
    assert!(call(&f.db, &f.thread, "storage", &json!({"action":"clean"}))["error"].is_string());
    let preview = call(
        &f.db,
        &f.thread,
        "storage",
        &json!({"action":"preview","selected":["cache/old.bin"]}),
    );
    let ticket = text(&preview["ticket"]);
    assert_eq!(preview["items"][0]["id"], "cache/old.bin", "{preview}");
    assert_eq!(
        preview["card"],
        format!("```t2e-storage\n{}\n```", json!({"ticket":ticket}))
    );
    assert!(
        root.join("managed/cache/old.bin").exists(),
        "a preview deletes nothing"
    );
    let review = crate::storage::review_items(root, &ticket).unwrap();
    assert_eq!(review["items"][0]["bytes"], 100);
    crate::storage::clean_reviewed(root, &ticket).unwrap();
    assert!(!root.join("managed/cache/old.bin").exists());
    assert!(root.join("managed/cache/new.bin").exists());
    assert!(
        crate::storage::clean_reviewed(root, &ticket).is_err(),
        "a ticket is used once"
    );
    let again = call(
        &f.db,
        &f.thread,
        "storage",
        &json!({"action":"preview","selected":["cache/new.bin"]}),
    );
    std::fs::write(root.join("managed/cache/new.bin"), vec![0u8; 41]).unwrap();
    let changed = crate::storage::clean_reviewed(root, &text(&again["ticket"])).unwrap_err();
    assert!(changed.contains("Review the selection again"), "{changed}");
    assert!(root.join("managed/cache/new.bin").exists());
}

#[test]
fn every_tool_the_app_handles_is_declared_once_with_its_own_description() {
    let declared = super::declared().unwrap();
    let names: Vec<&str> = declared.iter().map(|t| t.name.as_str()).collect();
    let unique: std::collections::BTreeSet<&str> = names.iter().copied().collect();
    assert_eq!(unique.len(), names.len(), "a tool is declared twice");
    for tool in declared {
        assert!(
            tool.description.starts_with(&format!("{}:", tool.name)),
            "{}",
            tool.name
        );
        assert!(
            tool.description.len() > 40,
            "{} needs a real description",
            tool.name
        );
    }
    assert!(
        declared
            .iter()
            .find(|t| t.name == "memory_save")
            .unwrap()
            .mutating
    );
    assert!(
        !declared
            .iter()
            .find(|t| t.name == "sessions")
            .unwrap()
            .mutating
    );
}

fn fake_desktop() -> std::sync::MutexGuard<'static, ()> {
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("t2e-desktop-double-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("agent-desktop");
        std::fs::write(
            &path,
            r#"#!/bin/sh
[ "$3" = daemon ] || exit 1
mkdir -p "$AGENT_DESKTOP_HOME/sessions/$2"
pending='[]'
while IFS= read -r request; do
  events="$pending"
  pending='[]'
  id=${request#*'"id":'}
  id=${id%%,*}
  case "$request" in
    *'--app=Refused"'*)
      result='{"ok":false,"error":{"code":"PERM_DENIED","message":"denied"}}'
      ;;
    *'"argv":["snapshot"'*)
      result='{"ok":true,"data":{"app":{"name":"Fixture","bundle_id":"example.fixture"},"snapshot_id":"s1","ref_count":1,"tree":{"role":"window","children":[{"role":"button","name":"Go","ref_id":"@s1:e1"}]}}}'
      ;;
    *'"argv":["batch"'*)
      case "$request" in
        *'@s1:e1'*) next='@s2:e1' ;;
        *'@s2:e1'*) next='@s3:e1' ;;
        *) exit 1 ;;
      esac
      pending='[{"kind":"window-created","app":"Fixture","bundle_id":"example.fixture","title":"private"}]'
      result=$(printf '{"ok":true,"data":{"results":[{"index":1,"execution":"completed","ok":true,"data":{"delivery":"delivered"}},{"index":2,"execution":"completed","ok":true,"data":{"surfaces":[]}},{"index":3,"execution":"completed","ok":true,"data":{"app":{"name":"Fixture","bundle_id":"example.fixture"},"snapshot_id":"%s","ref_count":1,"tree":{"role":"window","children":[{"role":"button","name":"Go","ref_id":"%s"}]}}}]}}' "${next%:e1}" "$next")
      ;;
    *) result='{"ok":true,"data":{"argv":"fixture status"}}' ;;
  esac
  printf '{"id":%s,"result":%s,"events":%s}\n' "$id" "$result" "$events"
done
"#,
        )
        .unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        crate::agent_desktop::use_binary(path);
    });
    ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner())
}

#[test]
fn a_mac_control_call_refused_for_accessibility_gives_a_chat_its_card_and_the_overlay_its_line() {
    let _one = fake_desktop();
    let mut f = fixture();
    let refused = json!({"action":"snapshot","app":"Refused"});
    let chat = call(&f.db, &f.thread, "desktop", &refused);
    assert_eq!(chat["error"]["code"], "PERM_DENIED", "{chat}");
    assert_eq!(
        chat["card"],
        "```t2e-permission\n{\"permission\":\"accessibility\"}\n```"
    );
    assert!(chat["instruction"]
        .as_str()
        .unwrap()
        .starts_with("Put the card block in your reply exactly as given."));
    assert!(!crate::command_bar::permission::shown(Some(&f.thread)));
    let fine = call(&f.db, &f.thread, "desktop", &json!({"action":"status"}));
    assert_eq!(fine["ok"], true, "{fine}");
    assert!(fine.get("card").is_none() && fine.get("instruction").is_none());

    let overlay = conversation(&mut f.db, crate::workspace::model::OVERLAY_SPACE, "Overlay");
    f.db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES(?,'user','Open the fixture')",
        [&overlay],
    )
    .unwrap();
    let line = call(&f.db, &overlay, "desktop", &refused);
    assert_eq!(line["error"]["code"], "PERM_DENIED", "{line}");
    assert!(line.get("card").is_none() && line.get("instruction").is_none());
    assert!(crate::command_bar::permission::shown(Some(&overlay)));
    crate::command_bar::permission::clear();
}

#[test]
fn desktop_acts_on_fresh_refs_from_this_conversation_and_returns_the_next_snapshot() {
    let _one = fake_desktop();
    let f = fixture();
    let press = json!({"action":"click","ref":"@s1:e1"});
    let status = call(&f.db, &f.thread, "desktop", &json!({"action":"status"}));
    assert_eq!(status["ok"], true, "{status}");
    assert!(status["data"]["argv"]
        .as_str()
        .unwrap()
        .ends_with(" status"));
    assert!(call(&f.db, &f.thread, "desktop", &press)["error"].is_string());
    let snapshot = call(
        &f.db,
        &f.thread,
        "desktop",
        &json!({"action":"snapshot","app":"Fixture"}),
    );
    assert_eq!(snapshot["data"]["tree"]["children"][0]["ref_id"], "@s1:e1");
    assert!(
        call(&f.db, &f.sibling, "desktop", &press)["error"].is_string(),
        "another conversation cannot use this snapshot's refs"
    );
    let pressed = call(&f.db, &f.thread, "desktop", &press);
    assert_eq!(pressed["ok"], true, "{pressed}");
    assert_eq!(pressed["actionExecuted"], true);
    assert_eq!(
        pressed["postObservation"]["tree"]["children"][0]["ref_id"],
        "@s2:e1"
    );
    assert!(
        call(&f.db, &f.thread, "desktop", &press)["error"].is_string(),
        "a delivered action invalidates every older ref"
    );
    let sibling = call(&f.db, &f.sibling, "desktop", &json!({"action":"status"}));
    assert_eq!(sibling["eventsSinceLastCall"], json!([]));
    let observed = call(&f.db, &f.thread, "desktop", &json!({"action":"status"}));
    assert_eq!(
        observed["eventsSinceLastCall"],
        json!([{"kind":"window-created","app":"Fixture","bundle_id":"example.fixture"}])
    );
    let drained = call(&f.db, &f.thread, "desktop", &json!({"action":"status"}));
    assert_eq!(drained["eventsSinceLastCall"], json!([]));
    let next = call(
        &f.db,
        &f.thread,
        "desktop",
        &json!({"action":"click","ref":"@s2:e1"}),
    );
    assert_eq!(next["actionExecuted"], true, "{next}");
    assert!(call(
        &f.db,
        &f.thread,
        "desktop",
        &json!({"action":"snapshot","app":"Keychain Access"})
    )["error"]
        .is_string());
}

#[test]
fn archiving_a_conversation_removes_its_desktop_session() {
    let _one = fake_desktop();
    let mut f = fixture();
    let look = json!({"action":"snapshot","app":"Fixture"});
    assert_eq!(call(&f.db, &f.sibling, "desktop", &look)["ok"], true);
    let sessions = f.profile.path().join("agent-desktop/sessions");
    assert_eq!(std::fs::read_dir(&sessions).unwrap().count(), 1);
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.sibling,"archived":true}),
    );
    assert_eq!(std::fs::read_dir(&sessions).unwrap().count(), 0);
    act(
        &mut f.db,
        json!({"kind":"archiveThread","id":f.sibling,"archived":false}),
    );
    let old = call(
        &f.db,
        &f.sibling,
        "desktop",
        &json!({"action":"click","ref":"@s1:e1"}),
    );
    assert!(old["error"].is_string(), "{old}");
}

#[test]
fn a_read_only_run_can_look_at_an_app_but_not_press() {
    let _one = fake_desktop();
    let f = fixture();
    let look = |args: Value| call_as(&f.db, &f.thread, "desktop", &args, &|_| {}, true);
    assert_eq!(
        look(json!({"action":"snapshot","app":"Fixture"}))["ok"],
        true
    );
    assert!(look(json!({"action":"click","ref":"@s1:e1"}))["error"].is_string());
}

#[test]
fn briefing_reads_the_today_overview_only_within_the_conversations_organization() {
    let profile = tempdir().unwrap();
    let folders = [tempdir().unwrap(), tempdir().unwrap()];
    let mut db = database(profile.path()).unwrap();
    let mine = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[0].path(),"org":"personal"}),
    );
    let theirs = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[1].path(),"org":"company"}),
    );
    let new = |db: &mut Connection, space: &Value, title: &str| {
        text(&act(db, json!({"kind":"newThread","space":space,"title":title}))["id"])
    };
    let here = new(&mut db, &mine["id"], "Release plan");
    let elsewhere = new(&mut db, &theirs["id"], "Quarterly budget");
    let today = new(&mut db, &json!("today"), "Morning");
    for (thread, id) in [(&here, "ask1"), (&elsewhere, "ask2")] {
        db.execute("INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?1,?2,?1,?1,'approval','Review','[]','{}')",rusqlite::params![id,thread]).unwrap();
    }
    let titles = |v: &Value| -> Vec<String> {
        v["cards"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| text(&c["title"]))
            .collect()
    };
    let project = call(&db, &here, "briefing", &json!({}));
    assert_eq!(project["projects"], 1, "{project}");
    assert_eq!(project["waiting"], 1);
    assert!(!titles(&project).contains(&"Quarterly budget".to_owned()));
    let escape = call(&db, &here, "briefing", &json!({"org":"company"}));
    assert!(escape["error"].is_string(), "{escape}");
    let all = call(&db, &today, "briefing", &json!({}));
    assert_eq!(
        (all["projects"].as_i64(), all["waiting"].as_i64()),
        (Some(2), Some(2))
    );
    let company = call(&db, &today, "briefing", &json!({"org":"company"}));
    assert_eq!(company["projects"], 1);
    assert_eq!(titles(&company), ["Quarterly budget"]);
}

#[test]
fn memory_delete_removes_only_this_projects_memory_and_refuses_read_only() {
    let mut f = fixture();
    let other_dir = tempfile::tempdir().unwrap();
    let other_proj = act(
        &mut f.db,
        json!({"kind":"connectProject","path":other_dir.path(),"org":"personal"}),
    );
    let other_thread = text(
        &act(
            &mut f.db,
            json!({"kind":"newThread","space":other_proj["id"],"title":"Other"}),
        )["id"],
    );
    let mine = call(
        &f.db,
        &f.thread,
        "memory_save",
        &json!({"kind":"note","content":"Mine to delete"}),
    );
    let my_id = mine["id"].as_i64().unwrap();
    let theirs = call(
        &f.db,
        &other_thread,
        "memory_save",
        &json!({"kind":"note","content":"Theirs stays"}),
    );
    let their_id = theirs["id"].as_i64().unwrap();

    assert!(call_as(
        &f.db,
        &f.thread,
        "memory_delete",
        &json!({"id": my_id}),
        &|_| {},
        true
    )["error"]
        .is_string());
    assert!(call(&f.db, &f.thread, "memory_delete", &json!({"id": their_id}))["error"].is_string());

    let deleted = call(&f.db, &f.thread, "memory_delete", &json!({"id": my_id}));
    assert_eq!(deleted, json!({"id": my_id, "deleted": true}));
    let list_mine = call(&f.db, &f.thread, "memory_list", &json!({}));
    assert_eq!(list_mine["total"], 0);
    let list_theirs = call(&f.db, &other_thread, "memory_list", &json!({}));
    assert_eq!(list_theirs["total"], 1);
}

#[test]
fn routine_manage_pauses_resumes_and_deletes_only_in_scope_and_notifies_scheduler() {
    let mut f = fixture();
    let other_dir = tempfile::tempdir().unwrap();
    let other_proj = act(
        &mut f.db,
        json!({"kind":"connectProject","path":other_dir.path(),"org":"personal"}),
    );
    let other_thread = text(
        &act(
            &mut f.db,
            json!({"kind":"newThread","space":other_proj["id"],"title":"Other"}),
        )["id"],
    );
    let saved = call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"id":"","name":"Check","provider":"claude","prompt":"Run","nextRun":"2030-01-02T09:00:00+09:00","repeat":"daily","enabled":true}),
    );
    let id = saved["id"].as_str().unwrap().to_owned();

    assert!(call_as(
        &f.db,
        &f.thread,
        "routine_manage",
        &json!({"id": id, "action": "pause"}),
        &|_| {},
        true
    )["error"]
        .is_string());
    assert!(call(
        &f.db,
        &other_thread,
        "routine_manage",
        &json!({"id": id, "action": "pause"})
    )["error"]
        .is_string());

    let woke = std::cell::Cell::new(false);
    let paused = call_noting(
        &f.db,
        &f.thread,
        "routine_manage",
        &json!({"id": id, "action": "pause"}),
        &|effect| woke.set(woke.get() || matches!(effect, Effect::Routines)),
    );
    assert_eq!(paused, json!({"id": id, "action": "pause", "ok": true}));
    assert!(woke.get());
    assert_eq!(
        call(&f.db, &f.thread, "routines", &json!({}))["routines"][0]["enabled"],
        false
    );

    let resumed = call(
        &f.db,
        &f.thread,
        "routine_manage",
        &json!({"id": id, "action": "resume"}),
    );
    assert_eq!(resumed, json!({"id": id, "action": "resume", "ok": true}));
    assert_eq!(
        call(&f.db, &f.thread, "routines", &json!({}))["routines"][0]["enabled"],
        true
    );

    let deleted = call(
        &f.db,
        &f.thread,
        "routine_manage",
        &json!({"id": id, "action": "delete"}),
    );
    assert_eq!(deleted, json!({"id": id, "action": "delete", "ok": true}));
    assert_eq!(
        call(&f.db, &f.thread, "routines", &json!({}))["routines"],
        json!([])
    );
}

#[test]
fn read_only_blocks_all_mutating_and_side_effect_tools() {
    let f = fixture();
    let cases = [
        ("github_connection", json!({"action":"connect"})),
        ("overlay_settings", json!({"action":"set","remember":false})),
        (
            "overlay_settings",
            json!({"action":"forget_request","all":true}),
        ),
        ("memory_save", json!({"title":"t","content":"c"})),
        (
            "journal_save",
            json!({"kind":"todo","date":"2026-04-01","title":"t","content":"c"}),
        ),
        ("todo_update", json!({"id":1,"done":true})),
        ("journal_delete", json!({"id":1})),
        (
            "routine_save",
            json!({"id":"","name":"r","prompt":"p","nextRun":"2030-01-01T00:00:00Z"}),
        ),
        (
            "send_session",
            json!({"targetId": f.sibling, "instruction":"hi"}),
        ),
        (
            "background_run",
            json!({"command":"test","requestId":"00000000-0000-4000-8000-000000000001"}),
        ),
        (
            "background_stop",
            json!({"jobId":"00000000-0000-4000-8000-000000000001"}),
        ),
        (
            "bot_run",
            json!({"requestId":"00000000-0000-4000-8000-000000000002","projectId":"p","prompt":"go"}),
        ),
        ("bot_stop", json!({"id":"b","sessionId":"s"})),
        ("bot_propose", json!({"key":"k"})),
        ("bot_remember", json!({"id":"b","add":["x"]})),
        (
            "bot_suggest_change",
            json!({"id":"b","field":"responsibility","value":"v","reason":"r"}),
        ),
        ("bot_allow", json!({"id":"b","allow":[]})),
        (
            "bot_plan",
            json!({"id":"b","title":"t","steps":[{"title":"s"}]}),
        ),
        (
            "bot_next",
            json!({"phase":"build","text":"t","recommendation":"r","risk":"read"}),
        ),
        ("flow_propose", json!({"title":"f","steps":[]})),
        ("flow_cancel", json!({"flowId":"f1"})),
        (
            "script_save",
            json!({"name":"s","description":"d","scope":"project","inputs":{},"steps":[{"action":"sessions","input":{}}]}),
        ),
        ("script_run", json!({"name":"s","inputs":{}})),
        (
            "wait_for",
            json!({"kind":"time","reason":"wait","timeoutMinutes":5}),
        ),
        ("polish_text", json!({"text":"hello"})),
    ];
    for (action, args) in cases {
        let out = call_as(&f.db, &f.thread, action, &args, &|_| {}, true);
        let err = out["error"].as_str().unwrap_or("");
        assert!(
            err.to_lowercase().contains("read-only"),
            "{action} should reject read_only: {out}"
        );
    }
}

#[test]
fn organization_scope_today_journal_empty_org_script_and_project_routines_are_enforced() {
    let mut f = fixture();
    let root = crate::profile::ProfileRoot(f.profile.path().to_path_buf());
    root.write(
        "organizations",
        &json!({
            "organizations": [
                {"id": "personal", "name": "Personal", "color": "#487b69"},
                {"id": "work", "name": "Work", "color": "#224466"},
                {"id": "secret", "name": "Secret", "color": "#111111"}
            ],
            "accounts": [
                {"id": "acc-work", "label": "Work Key", "scope": ["work"], "service": "openai"},
                {"id": "acc-secret", "label": "Secret Key", "scope": ["secret"], "service": "openai"}
            ],
            "defaults": []
        }),
    )
    .unwrap();
    root.write(
        "preferences",
        &json!({"privacy": {"enabled": true, "organizations": ["secret"], "bots": []}}),
    )
    .unwrap();

    let today = text(
        &act(
            &mut f.db,
            json!({"kind":"newThread","space":"today","title":"Unified Today"}),
        )["id"],
    );

    assert!(call(&f.db, &today, "journal_list", &json!({"org":"all"}))["error"].is_string());
    assert!(
        call(&f.db, &today, "journal_list", &json!({"org":"nonexistent"}))["error"].is_string()
    );
    assert!(call(&f.db, &today, "journal_list", &json!({"org":"secret"}))["error"].is_string());
    assert!(call(&f.db, &f.thread, "journal_list", &json!({"org":"work"}))["error"].is_string());

    let saved_today = call(
        &f.db,
        &today,
        "journal_save",
        &json!({"org":"work","kind":"todo","date":"2026-04-02","title":"From Today","content":"body"}),
    );
    assert_eq!(saved_today["saved"], true, "{saved_today}");
    let listed_today = call(&f.db, &today, "journal_list", &json!({"org":"work"}));
    assert_eq!(listed_today["records"].as_array().unwrap().len(), 1);

    assert!(call(
        &f.db,
        &today,
        "script_save",
        &json!({"name":"bad","description":"d","scope":"global","inputs":{},"steps":[{"action":"sessions","input":{}}]})
    )["error"]
        .is_string());

    let peer_folder = tempdir().unwrap();
    let peer_project = act(
        &mut f.db,
        json!({"kind":"connectProject","path":peer_folder.path(),"org":"personal"}),
    );
    let peer_thread = text(
        &act(
            &mut f.db,
            json!({"kind":"newThread","space":peer_project["id"],"title":"Peer"}),
        )["id"],
    );
    let saved_r = call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"id":"","name":"Mine","prompt":"Do it","nextRun":"2030-01-01T00:00:00Z"}),
    );
    let rid = text(&saved_r["id"]);
    assert_eq!(
        call(&f.db, &peer_thread, "routines", &json!({}))["routines"],
        json!([])
    );
    assert!(call(
        &f.db,
        &peer_thread,
        "routine_save",
        &json!({"id":rid,"name":"Hijack","prompt":"Nope","nextRun":"2030-01-01T00:00:00Z"})
    )["error"]
        .is_string());

    let listed_settings = call(&f.db, &f.thread, "settings", &json!({}));
    let keys: Vec<&str> = listed_settings["settings"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|row| row["key"].as_str())
        .collect();
    assert!(!keys.contains(&"org.secret.name"));
    assert!(!keys.contains(&"account.acc-secret.organizations"));
    assert!(keys.contains(&"org.personal.name"));

    assert!(call(
        &f.db,
        &f.thread,
        "settings",
        &json!({"changes":[{"key":"org.work.name","value":"Hijacked"}]})
    )["error"]
        .is_string());
    assert!(call(
        &f.db,
        &f.thread,
        "settings",
        &json!({"changes":[{"key":"account.acc-work.organizations","value":"personal"}]})
    )["error"]
        .is_string());

    assert!(call(
        &f.db,
        &today,
        "open_panel",
        &json!({"panel":"todo","org":"secret"})
    )["error"]
        .is_string());
}

#[test]
fn the_all_today_chat_lists_and_resumes_a_routine_by_organization() {
    let mut f = fixture();
    let saved = call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"id":"","name":"Morning brief","provider":"claude","prompt":"Run","nextRun":"2030-01-02T08:00:00+09:00","repeat":"daily","enabled":false}),
    );
    let id = saved["id"].as_str().unwrap().to_owned();
    let today = text(
        &act(
            &mut f.db,
            json!({"kind":"newThread","space":"today","title":"Unified Today"}),
        )["id"],
    );

    assert!(call(&f.db, &today, "routines", &json!({}))["error"].is_string());
    let listed = call(&f.db, &today, "routines", &json!({"org":"personal"}));
    assert_eq!(listed["routines"][0]["id"], json!(id), "{listed}");
    assert_eq!(listed["routines"][0]["enabled"], false);

    let resumed = call(
        &f.db,
        &today,
        "routine_manage",
        &json!({"id": id, "action": "resume", "org": "personal"}),
    );
    assert_eq!(resumed["ok"], true, "{resumed}");
    assert_eq!(
        call(&f.db, &today, "routines", &json!({"org":"personal"}))["routines"][0]["enabled"],
        true
    );
}

#[test]
fn a_today_chat_saves_a_routine_for_a_project_or_shared_today() {
    let mut f = fixture();
    crate::profile::ProfileRoot(f.profile.path().to_path_buf())
        .write(
            "organizations",
            &json!({
                "organizations": [{"id": "personal", "name": "Personal", "color": "#487b69"},{"id":"work","name":"Work","color":"#224466"}],
                "accounts": [],
                "defaults": []
            }),
        )
        .unwrap();
    let project: String =
        f.db.query_row(
            "SELECT space_id FROM threads WHERE id=?",
            [&f.thread],
            |r| r.get(0),
        )
        .unwrap();
    let today = text(
        &act(
            &mut f.db,
            json!({"kind":"newThread","space":"today","title":"Unified Today"}),
        )["id"],
    );
    let routine = |name: &str, extra: Value| {
        let mut args = json!({"id":"","name":name,"provider":"claude","prompt":"Run","nextRun":"2030-01-02T08:00:00+09:00","repeat":"daily"});
        for (key, value) in extra.as_object().unwrap() {
            args[key] = value.clone();
        }
        args
    };
    let home = |id: &str| {
        let listed = call(&f.db, &today, "routines", &json!({"org":"personal"}));
        listed["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == id)
            .map(|row| row["spec"].clone())
            .unwrap()
    };
    let save = |args: Value| call(&f.db, &today, "routine_save", &args);

    let defaulted = save(routine("Morning", json!({})));
    assert_eq!(
        home(defaulted["id"].as_str().expect("personal owner"))["spaceId"],
        "today"
    );
    assert!(save(routine("No account", json!({"projectId":project})))["error"].is_string());
    let mut scheduler = crate::workspace::model::database(f.profile.path()).unwrap();
    let turn = crate::routines::model::claim(
        &mut scheduler,
        chrono::DateTime::parse_from_rfc3339("2030-01-02T08:00:00+09:00")
            .unwrap()
            .timestamp(),
    )
    .unwrap()
    .unwrap()
    .turn;
    assert_eq!(
        call(&f.db, &turn.id, "journal_list", &json!({"org":"work"}))["records"],
        json!([])
    );
    let placed = save(routine(
        "Project check",
        json!({"org":"personal","projectId":project}),
    ));
    let placed = placed["id"]
        .as_str()
        .expect("saved for the project")
        .to_owned();
    assert_eq!(home(&placed)["spaceId"], json!(project));
    let shared: String=f.db.query_row("SELECT json_extract(definition,'$.spaceId') FROM routines WHERE org='personal' AND id=?",[defaulted["id"].as_str().unwrap()],|r|r.get(0)).unwrap();
    assert_eq!(shared, "today");
    assert!(!f
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM spaces WHERE org='personal' AND id='today:personal')",
            [],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
    let general = save(routine("Morning brief", json!({"org":"personal"})));
    let general = general["id"].as_str().expect("saved for Today").to_owned();
    assert_eq!(home(&general)["spaceId"], "today");

    let renamed = save(json!({"id":placed,"org":"personal","name":"Renamed check"}));
    assert_eq!(renamed["saved"], true, "{renamed}");
    assert_eq!(home(&placed)["name"], "Renamed check");
    assert_eq!(home(&placed)["spaceId"], json!(project));

    for refused in [
        routine(
            "Unknown project",
            json!({"org":"personal","projectId":"missing"}),
        ),
        routine("Unknown account", json!({"org":"nowhere"})),
    ] {
        assert!(save(refused)["error"].is_string());
    }
    let elsewhere = call(
        &f.db,
        &f.thread,
        "routine_save",
        &routine("Other project", json!({"projectId":f.other})),
    );
    assert!(elsewhere["error"].is_string(), "{elsewhere}");
}

#[test]
fn adding_a_tool_means_declaring_it_and_giving_it_one_dispatch_arm() {
    let declared: std::collections::BTreeSet<&str> = super::available().into_iter().collect();
    let routed: std::collections::BTreeSet<&str> = super::ROUTED.iter().copied().collect();
    assert_eq!(
        routed.len(),
        super::ROUTED.len(),
        "a dispatch arm is repeated"
    );
    assert_eq!(
        declared.difference(&routed).collect::<Vec<_>>(),
        Vec::<&&str>::new(),
        "declared in core-tools.json without a dispatch arm"
    );
    assert_eq!(
        routed.difference(&declared).collect::<Vec<_>>(),
        Vec::<&&str>::new(),
        "dispatched without a declaration in core-tools.json"
    );
    for name in super::IN_BRIDGE {
        assert!(!declared.contains(name), "{name} is handled in the bridge");
    }
    assert_eq!(
        super::offered(),
        super::available()
            .into_iter()
            .chain(super::IN_BRIDGE)
            .collect::<Vec<_>>()
    );
}

#[test]
fn codemode_batch_chains_real_scoped_reads_and_stops_on_a_tool_error() {
    let f = fixture();
    let declared = declared()
        .unwrap()
        .iter()
        .find(|t| t.name == "codemode_batch")
        .unwrap();
    assert!(!declared.mutating);
    let plan = json!({"steps":[
        {"id":"matches","tool":"sessions","args":{"query":"contract"}},
        {"id":"history","tool":"conversation_history","args":{"sessionId":"$prev.matches.sessions.0.id","latest":true,"limit":1}},
        {"id":"blocked","tool":"session_messages","args":{"sessionId":f.foreign}},
        {"id":"later","tool":"memory_list","args":{}}
    ]});
    let result = call_as(
        &f.db,
        &f.thread,
        "codemode_batch",
        &plan,
        &|_| panic!("unexpected effect"),
        true,
    );
    assert_eq!(result["status"], "executed", "{result}");
    assert_eq!(
        result["completed"][1]["output"]["messages"][0]["text"],
        "Two clauses need a second look"
    );
    assert_eq!(result["failedStepId"], "blocked");
    assert!(result["completed"][2]["error"].is_string());
    assert_eq!(result["skippedStepIds"], json!(["later"]));
    assert!(!result.to_string().contains("Keep this elsewhere"));
}

#[test]
fn codemode_batch_preflights_the_whole_plan_even_in_writable_conversations() {
    let f = fixture();
    for (tool, args, class) in [
        (
            "memory_save",
            json!({"title":"blocked","content":"fixture"}),
            "write",
        ),
        (
            "send_session",
            json!({"targetId":f.sibling,"instruction":"fixture"}),
            "external_send",
        ),
        ("inbox_reply", json!({}), "external_send"),
        (
            "wait_for",
            json!({"kind":"time","reason":"fixture","timeoutMinutes":1}),
            "wait",
        ),
        ("bot_propose", json!({}), "approval_required"),
        ("codemode_batch", json!({"steps":[]}), "approval_required"),
        ("terminal", json!({"action":"write"}), "write"),
        ("skills", json!({"action":"$prev.first.action"}), "write"),
        ("git", json!({"operation":"push"}), "external_send"),
        ("generate", json!({}), "approval_required"),
        ("session_manage", json!({}), "approval_required"),
        ("github_actions", json!({"request":{}}), "approval_required"),
        ("unknown", json!({}), "approval_required"),
    ] {
        let changes = f.db.total_changes();
        let result = call_noting(
            &f.db,
            &f.thread,
            "codemode_batch",
            &json!({"steps":[
                {"id":"first","tool":"sessions","args":{"query":"$prev.missing.id"}},
                {"id":"unsafe","tool":tool,"args":args}
            ]}),
            &|_| panic!("unexpected effect"),
        );
        assert_eq!(result["status"], "needs_approval", "{tool}: {result}");
        assert_eq!(result["blockedStepId"], "unsafe");
        assert_eq!(result["safetyClass"], class, "{tool}");
        assert_eq!(f.db.total_changes(), changes);
    }
}

#[test]
fn codemode_batch_accepts_only_static_read_actions_on_mixed_tools() {
    let f = fixture();
    let result = call(
        &f.db,
        &f.thread,
        "codemode_batch",
        &json!({"steps":[
            {"id":"list","tool":"terminal","args":{"action":"list"}},
            {"id":"sessions","tool":"sessions","args":{"projectId":"$prev.list.projectId"}}
        ]}),
    );
    assert_eq!(result["status"], "executed", "{result}");
    assert_eq!(result["completed"][1]["output"]["total"], 2);
}

#[test]
fn script_stops_before_approval_and_does_not_run_the_next_write() {
    let f = fixture();
    let folder = tempdir().unwrap();
    let saved = call(
        &f.db,
        &f.thread,
        "script_save",
        &json!({"name":"Connect","steps":[
            {"action":"start_project","input":{"action":"connect","path":folder.path(),"org":"personal"}},
            {"action":"journal_save","input":{"kind":"todo","date":"2030-01-01","title":"Later"}}
        ]}),
    );
    assert_eq!(saved["version"], 1, "{saved}");
    let result = call(&f.db, &f.thread, "script_run", &json!({"name":"Connect"}));
    assert_eq!(result["ok"], false, "{result}");
    assert_eq!(result["failedStep"], 0);
    assert!(result["approvalRequired"]["token"].is_string(), "{result}");
    assert_eq!(
        call(&f.db, &f.thread, "journal_list", &json!({}))["records"],
        json!([])
    );
    assert_eq!(
        f.db.query_row(
            "SELECT count(*) FROM spaces WHERE path=?",
            [folder.path().canonicalize().unwrap().to_str().unwrap()],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn journal_retries_update_the_scoped_key_and_completion_needs_evidence() {
    let f = fixture();
    let save = |thread: &str, kind: &str, title: &str| {
        call(
            &f.db,
            thread,
            "journal_save",
            &json!({"recordKey":"followup","kind":kind,"date":"2030-01-01","title":title}),
        )
    };
    let row = save(&f.thread, "todo", "One");
    assert!(row["id"].is_number(), "{row}");
    assert_eq!(save(&f.thread, "todo", "Two"), row);
    assert_ne!(save(&f.foreign, "todo", "Three"), row);
    let memo = save(&f.thread, "journal", "First");
    assert_ne!(memo, row);
    assert_eq!(save(&f.thread, "journal", "Second"), memo);
    for action in ["todo_update", "journal_save"] {
        let refused = call(
            &f.db,
            &f.thread,
            action,
            &json!({"id":row["id"],"title":"Rejected","done":true,"evidence":" "}),
        );
        assert!(refused["error"].is_string(), "{refused}");
    }
    let listed = call(&f.db, &f.thread, "journal_list", &json!({}));
    assert_eq!(listed["records"].as_array().unwrap().len(), 2);
    assert!(listed.to_string().contains("Two"));
    let rejected = call(
        &f.db,
        &f.thread,
        "journal_save",
        &json!({"kind":"todo","date":"2030-01-01","title":"Invalid","status":"done"}),
    );
    assert!(rejected["error"].is_string());
    assert_eq!(call(&f.db, &f.thread, "journal_list", &json!({})), listed);
    f.db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES(?,'user','Another request')",
        [&f.thread],
    )
    .unwrap();
    assert_ne!(save(&f.thread, "todo", "New"), row);
}

#[test]
fn a_new_user_message_retires_the_parked_wait() {
    let mut f = fixture();
    let wait = call(
        &f.db,
        &f.thread,
        "wait_for",
        &json!({"kind":"time","reason":"Review later","timeoutMinutes":2}),
    );
    assert_eq!(wait["waiting"], true);
    act(
        &mut f.db,
        json!({"kind":"queueMessage","id":f.thread,"text":"Instead","options":options()}),
    );
    assert_eq!(
        f.db.query_row(
            "SELECT count(*) FROM run_jobs WHERE subject IS NOT NULL",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn workflows_checkpoint_in_the_workspace_database() {
    let dir = tempdir().unwrap();
    let db = database(dir.path()).unwrap();
    let count: i64 = db
        .query_row("SELECT count(*) FROM workflow_runs", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn workflows_are_scoped_and_auto_mode_requires_the_user() {
    let f = fixture();
    f.db.execute(
        "UPDATE spaces SET org=? WHERE id=?",
        rusqlite::params!["outside", f.other],
    )
    .unwrap();
    let org: String =
        f.db.query_row(
            "SELECT org FROM spaces WHERE id=(SELECT space_id AS space FROM threads WHERE id=?)",
            [&f.thread],
            |r| r.get(0),
        )
        .unwrap();
    let id = uuid::Uuid::new_v4();
    crate::artifacts::handle(f.profile.path(), json!({"op":"create","requestId":id,"context":{"organization":org},"bundle":{"manifest":{"schemaVersion":1,"kind":"workflow","packageId":id,"name":"Example","version":"1.0.0","steps":[{"id":"list","do":"sessions","input":{}}]}}})).unwrap();
    let list = call(&f.db, &f.thread, "workflows", &json!({}));
    assert_eq!(list["workflows"][0]["id"], json!(id), "{list}");
    assert_eq!(list["workflows"][0]["auto"], false);
    let foreign = call(&f.db, &f.foreign, "workflow_run", &json!({"id":id}));
    assert!(foreign["error"].is_string());
    let started = call(
        &f.db,
        &f.thread,
        "workflow_run",
        &json!({"id":id,"auto":true,"test":true}),
    );
    assert_eq!(started["run"]["auto"], false);
    let run = started["run"]["id"].clone();
    let request = json!({"action":"auto","runId":run,"enabled":true});
    assert!(call(&f.db, &f.thread, "workflow_control", &request)["error"].is_string());
    let direct =
        super::workflows::user_call(f.profile.path(), &f.thread, &request, &|_| {}).unwrap();
    assert_eq!(direct["auto"], true);
    let say = |text: &str, request: Option<&str>| {
        f.db.execute(
            "INSERT INTO messages(thread_id,role,body,request) VALUES(?,'user',?,?)",
            rusqlite::params![f.thread, text, request],
        )
        .unwrap();
    };
    let off = json!({"action":"auto","id":id,"enabled":false});
    let on = json!({"action":"auto","id":id,"enabled":true});
    say("Example 오토모드 꺼줘", None);
    assert_eq!(
        call(&f.db, &f.thread, "workflow_control", &off)["auto"],
        false
    );
    assert!(call(&f.db, &f.thread, "workflow_control", &on)["error"].is_string());
    say("다른 것도 오토모드로 해줘", None);
    assert!(call(&f.db, &f.thread, "workflow_control", &on)["error"].is_string());
    say("Example 오토모드로 해줘", Some("delegated"));
    f.db.execute(
        "INSERT INTO followups(thread_id,text,options,rank,state,request) VALUES(?,'x','{}',0,'running','delegated')",
        [&f.thread],
    )
    .unwrap();
    assert!(call(&f.db, &f.thread, "workflow_control", &on)["error"].is_string());
    say("Example 오토모드로 해줘", None);
    assert_eq!(
        call(&f.db, &f.thread, "workflow_control", &on)["auto"],
        true
    );
}

#[test]
fn workflow_routines_start_the_saved_steps_without_a_model_turn() {
    let f = fixture();
    let id = uuid::Uuid::new_v4();
    crate::artifacts::handle(f.profile.path(), json!({"op":"create","requestId":id,"context":{"organization":"personal"},"bundle":{"manifest":{"schemaVersion":1,"kind":"workflow","packageId":id,"name":"Scheduled","version":"1.0.0","steps":[{"id":"list","do":"sessions","input":{}}]}}})).unwrap();
    let toggled = crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"workflowAuto","id":id,"enabled":true,"context":{"organization":"personal"}}),
    )
    .unwrap();
    assert_eq!(toggled["auto"], true);
    let saved = call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({"name":"Scheduled","workflowId":id,"nextRun":"2026-01-02T03:00:00Z","targetSessionId":f.thread}),
    );
    assert_eq!(saved["saved"], true, "{saved}");
    let mut db = database(f.profile.path()).unwrap();
    assert!(crate::routines::dispatch_due(
        &mut db,
        f.profile.path(),
        || 1_800_000_000,
        |_| {},
        |_, _| panic!("runnable workflow must not start a model turn")
    )
    .unwrap());
    let body: String = db
        .query_row(
            "SELECT body FROM workflow_runs WHERE thread_id=?",
            [&f.thread],
            |r| r.get(0),
        )
        .unwrap();
    let run: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(run["artifact"], json!(id));
    assert_eq!(run["auto"], true);
    assert_eq!(run["sessionId"], f.thread);
    assert_eq!(run["state"], "running");
    crate::routines::model::reconcile(&mut db, 1_800_000_000, true).unwrap();
    assert_eq!(
        db.query_row("SELECT state AS status FROM routine_runs", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "waiting"
    );
    db.execute("UPDATE workflow_runs SET state='done'", [])
        .unwrap();
    crate::routines::model::reconcile(&mut db, 1_800_000_000, false).unwrap();
    assert_eq!(
        db.query_row("SELECT state AS status FROM routine_runs", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "succeeded"
    );
}

#[test]
fn s5_conversation_can_change_schedule_zones_only_with_write_access() {
    let f = fixture();
    let seed = json!({"name":"Daily","prompt":"Check in","cron":"0 9 * * *","tz":"UTC"});
    let repeated = call(
        &f.db,
        &f.thread,
        "routine_save",
        &json!({
            "name":"New York", "prompt":"Check in", "nextRun":"2036-12-20T09:00:00-05:00", "repeat":"daily", "tz":"America/New_York"
        }),
    );
    let repeated = repeated["id"].as_str().unwrap();
    let timezone: String =
        f.db.query_row(
            "SELECT json_extract(definition,'$.trigger.tz') FROM routines WHERE id=?",
            [repeated],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(timezone, "America/New_York");
    let saved = call(&f.db, &f.thread, "routine_save", &seed);
    let id = saved["id"].as_str().unwrap();
    let change = json!({"tz":"America/New_York"});
    let denied = call_as(
        &f.db,
        &f.thread,
        "routine_set_timezone",
        &change,
        &|_| {},
        true,
    );
    assert!(denied["error"].is_string());
    let changed = call(&f.db, &f.thread, "routine_set_timezone", &change);
    assert_eq!(changed["routines"], 1);
    let zone: String =
        f.db.query_row(
            "SELECT json_extract(definition,'$.trigger.tz') FROM routines WHERE id=?",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(zone, "America/New_York");
}

#[test]
fn an_overlay_conversation_is_told_in_english_that_other_tools_are_unavailable() {
    let (_profile, mut db) = profile_database();
    let thread = conversation(&mut db, model::OVERLAY_SPACE, "Overlay");
    assert_eq!(
        call(&db, &thread, "sessions", &json!({}))["error"],
        "sessions is not available in the Tii Overlay. Actions that work there: desktop, wait, help."
    );
}

#[test]
fn substring_messages() {
    let f = fixture();
    let search = |q: &str| {
        call(
            &f.db,
            &f.thread,
            "message_search",
            &json!({"query":q,"limit":1}),
        )
    };
    let body = format!("{}부분환불 hobby 프로필", "🙂".repeat(250));
    f.db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES(?,'user',?)",
        [&f.thread, &body],
    )
    .unwrap();
    let id = f.db.last_insert_rowid();
    let hits = search("환불");
    assert_eq!(hits["total"], 1, "{hits}");
    assert_eq!(hits["matches"][0]["sessionId"], f.thread);
    assert!(hits["matches"][0]["snippet"]
        .as_str()
        .unwrap()
        .contains("환불"));
    assert_eq!(search("hobby 프로필")["total"], 1);
    assert_eq!(search("elsewhere")["total"], 0);
    assert_eq!(search("plan")["nextOffset"], 1);
    f.db.execute("UPDATE messages SET body='changed' WHERE id=?", [id])
        .unwrap();
    assert_eq!(search("hobby")["total"], 0);
    for internal in [1, 0] {
        f.db.execute("UPDATE messages SET internal=? WHERE id=?", [internal, id])
            .unwrap();
        assert_eq!(search("changed")["total"], 1 - internal);
    }
    f.db.execute("UPDATE threads SET archived=1 WHERE id=?", [&f.thread])
        .unwrap();
    assert_eq!(search("changed")["total"], 0);
    assert_eq!(
        call(
            &f.db,
            &f.thread,
            "message_search",
            &json!({"query":"changed","includeArchived":true})
        )["total"],
        1
    );
    f.db.execute("DELETE FROM messages WHERE id=?", [id])
        .unwrap();
    assert_eq!(
        f.db.query_row(
            "SELECT count(*) FROM messages_fts WHERE messages_fts MATCH 'changed'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn substring_visibility() {
    let mut f = fixture();
    f.db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('reader','bot','Reader','personal'),('private','bot','Private','personal'),('world','bot','World','other'),('hidden','bot','Hidden','hidden');
INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES('today','bot','Today','');").unwrap();
    let other = call(
        &f.db,
        &f.thread,
        "message_search",
        &json!({"query":"elsewhere","sessionId":f.foreign}),
    );
    assert!(other["error"].is_string());
    let bot = conversation(&mut f.db, "reader", "Reader");
    let today = conversation(&mut f.db, "today", "Today");
    for space in ["private", "world", "hidden"] {
        let id = conversation(&mut f.db, space, space);
        f.db.execute(
            "INSERT INTO messages(thread_id,role,body) VALUES(?,'user','elsewhere')",
            [id],
        )
        .unwrap();
    }
    let ov = conversation(&mut f.db, crate::workspace::model::OVERLAY_SPACE, "Overlay");
    f.db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES(?,'user','elsewhere')",
        [&ov],
    )
    .unwrap();
    let hidden_bot_thread: String =
        f.db.query_row(
            "SELECT id FROM threads WHERE space_id='private' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    crate::profile::ProfileRoot(f.profile.path().to_owned())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"bots":["private"],"organizations":["hidden"]}}),
        )
        .unwrap();
    let hidden_bot_hits = call(
        &f.db,
        &hidden_bot_thread,
        "message_search",
        &json!({"query":"elsewhere"}),
    );
    assert_eq!(hidden_bot_hits["total"], 1, "{hidden_bot_hits}");
    assert!(call(
        &f.db,
        &hidden_bot_thread,
        "conversation_history",
        &json!({"sessionId":f.foreign})
    )["error"]
        .is_string());
    assert_eq!(
        call(
            &f.db,
            &hidden_bot_thread,
            "conversation_history",
            &json!({"sessionId":hidden_bot_thread})
        )["total"],
        1
    );
    assert_eq!(
        call(
            &f.db,
            &today,
            "message_search",
            &json!({"query":"elsewhere","projectId":"","sessionId":""})
        )["total"],
        2
    );
    let filtered = call(
        &f.db,
        &today,
        "message_search",
        &json!({"query":"elsewhere","projectId":"world"}),
    );
    assert_eq!(filtered["total"], 1, "{filtered}");
    assert!(call(
        &f.db,
        &bot,
        "message_search",
        &json!({"query":"elsewhere","org":"other"})
    )["error"]
        .is_string());
    for (caller, n) in [(&bot, 1), (&today, 2)] {
        let result = call(
            &f.db,
            caller,
            "message_search",
            &json!({"query":"elsewhere"}),
        );
        assert_eq!(result["total"], n, "{result}");
        assert_eq!(
            call(
                &f.db,
                caller,
                "conversation_history",
                &json!({"sessionId":f.foreign})
            )["total"],
            1
        );
        assert_eq!(
            call(&f.db, caller, "sessions", &json!({"query":"Private notes"}))["total"],
            1
        );
    }
    assert_eq!(
        call(
            &f.db,
            &today,
            "message_search",
            &json!({"query":"elsewhere","org":"personal"})
        )["total"],
        1
    );
}

#[test]
fn code_graph_languages() {
    let f = fixture();
    let dir = f._folders[0].path();
    for (path, source) in [
        (
            "a.rs",
            "/* /* ghost */ ghost */ use crate::lib;\npub fn run(){let _=('…','가'); real(); let x=r#\"ghost\"#;}",
        ),
        (
            "b.tsx",
            "import { real } from './lib'; // ghost\nexport function run(){real(); `ghost`;}",
        ),
        (
            "c.py",
            "from lib import real # ghost\ndef run():\n    \"\"\"ghost\"\"\"\n    real()",
        ),
        (
            "d.go",
            "import \"lib\"\nfunc run(){real(); println(`ghost`)}",
        ),
        (
            "lib.ts",
            "export function real(){} export function ghost(){}",
        ),
        ("lib.rs", "fn real(){} fn ghost(){}"),
        ("lib.py", "def real(): pass\ndef ghost(): pass"),
        ("lib/l.go", "func real(){} func ghost(){}"),
    ] {
        let file = dir.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, source).unwrap();
    }
    let map = call(&f.db, &f.thread, "code_map", &json!({}));
    assert_eq!(map["indexedFiles"], 8, "{map}");
    for file in map["files"].as_array().unwrap() {
        if file["path"].as_str().unwrap().len() <= 5
            && !file["path"].as_str().unwrap().starts_with("lib")
        {
            assert_eq!(file["symbols"][0]["line"], 2, "{file}");
            assert!(!file["imports"].as_array().unwrap().is_empty(), "{file}");
        }
    }
    let impact = |symbol: &str| call(&f.db, &f.thread, "symbol_impact", &json!({"symbol":symbol}));
    assert_eq!(impact("ghost")["summary"]["affectedFiles"], 0);
    assert_eq!(impact("real")["summary"]["affectedFiles"], 4);
}

#[test]
fn code_graph_overlay() {
    let f = fixture();
    let dir = f._folders[0].path();
    let git = |args: &[&str]| {
        assert!(crate::git_pool::command()
            .current_dir(dir)
            .args(args)
            .status()
            .unwrap()
            .success())
    };
    git(&["init", "-q"]);
    for name in ["keep", "edit", "remove"] {
        std::fs::write(dir.join(format!("{name}.rs")), format!("fn {name}(){{}}")).unwrap();
    }
    git(&["add", "."]);
    git(&[
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-qm",
        "base",
    ]);
    let map = || call(&f.db, &f.thread, "code_map", &json!({}));
    assert_eq!(map()["indexedFiles"], 3);
    let cache = f.profile.path().join("managed/cache");
    let entry = std::fs::read_dir(cache)
        .unwrap()
        .flatten()
        .find(|e| e.file_name().to_string_lossy().starts_with("code-graph-"))
        .unwrap();
    let original_inode = entry.metadata().unwrap().ino();
    let linked = f._folders[1].path().join("linked");
    git(&["worktree", "add", "--detach", linked.to_str().unwrap()]);
    let other = || call(&f.db, &f.foreign, "code_map", &json!({}));
    assert_eq!(other()["indexedFiles"], 3);
    use std::os::unix::fs::MetadataExt;
    assert_eq!(original_inode, entry.metadata().unwrap().ino());
    assert!(crate::storage::report(f.profile.path())
        .unwrap()
        .items
        .iter()
        .any(|item| item.id == format!("cache/{}", entry.file_name().to_string_lossy())));
    assert_eq!(
        std::fs::read_dir(entry.path().parent().unwrap())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("code-graph-"))
            .count(),
        1
    );
    std::fs::remove_file(linked.join("remove.rs")).unwrap();
    for n in ["edit", "new"] {
        std::fs::write(linked.join(format!("{n}.rs")), "fn changed(){}").unwrap();
    }
    let delta = other();
    assert_eq!(delta["dirtyOverlayFiles"], 2);
    assert_eq!(delta["files"][0]["dirty"], true);
    assert!(!delta.to_string().contains("remove.rs"));
    assert!(delta.to_string().contains("changed"));
    assert_eq!(map()["dirtyOverlayFiles"], 0);
    assert_eq!(other()["repositoryCount"], 1);
    std::fs::write(linked.join("edit.rs"), "fn another(){}").unwrap();
    assert!(other().to_string().contains("another"));
}

#[test]
fn code_graph_batch() {
    let f = fixture();
    for (name, body) in [
        ("api", "export function api(){}"),
        ("mid", "import {api} from './api'; function mid(){api()}"),
        ("app", "import {mid} from './mid'; function app(){mid()}"),
        ("alone", "function alone(){}"),
        ("api.test", "api()"),
    ] {
        std::fs::write(f._folders[0].path().join(format!("{name}.ts")), body).unwrap();
    }
    let run = |tool, args: Value| call(&f.db, &f.thread, tool, &args);
    assert!(run("code_map", json!({"projectId":f.other}))["error"].is_string());
    assert!(run("code_map", json!({"projectId":null,"org":null}))["files"].is_array());
    assert!(run("code_map", json!({"projectId":"","org":""}))["files"].is_array());
    let map = run("code_map", json!({}));
    assert_eq!(map["files"][0]["path"], "api.ts", "{map}");
    assert_eq!(
        run("code_map", json!({"focusFiles":["alone.ts"]}))["files"][0]["path"],
        "alone.ts"
    );
    let impact = |args| run("symbol_impact", args);
    let direct = impact(json!({"symbol":"api","depth":1,"includeTests":false}));
    assert_eq!(direct["summary"]["affectedFiles"], 1);
    assert_eq!(direct["summary"]["relatedTestFiles"], 0);
    let result = run(
        "codemode_batch",
        json!({"steps":[{"id":"map","tool":"code_map","args":{}},{"id":"impact","tool":"symbol_impact","args":{"symbol":"api"}}]}),
    );
    assert!(
        result.to_string().contains("\"affectedFiles\":2"),
        "{result}"
    );
    assert!(result.to_string().contains("\"relatedTestFiles\":1"));
    std::fs::write(
        f._folders[0].path().join("other.ts"),
        "export function api(){}",
    )
    .unwrap();
    let isolated = impact(json!({"symbol":"api","file":"other.ts"}));
    assert_eq!(isolated["summary"]["totalDefinitions"], 1);
    assert_eq!(isolated["summary"]["affectedFiles"], 0);
    assert_eq!(
        impact(json!({"symbol":"api","file":"api.ts"}))["summary"]["affectedFiles"],
        2
    );
}
