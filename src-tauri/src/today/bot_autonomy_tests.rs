use super::*;
use crate::workspace::model;

fn decide(db: &Connection, org: &str, bot: &str, id: &str, yes: bool) -> Result<()> {
    immediate(db, |tx| approve(tx, org, bot, id, yes))
}
#[test]
fn opted_in_bot_follows_recommendations_but_waits_at_design_handoff_and_risky_actions() {
    let home = tempfile::tempdir().unwrap();
    let mut db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',1);").unwrap();
    let first =
        model::delegation::create(&db, "parent", "p", "Design the release summary", "initial")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
    model::delegation::report(&db, &first, "initial", "Design complete", "done").unwrap();
    model::delegation::report(&db, &first, "initial", "Design complete", "done").unwrap();
    let review = claim(&mut db).unwrap().unwrap();
    assert_eq!(review.kind, "review");
    let next = json!({"phase":"build","text":"Draft the release note locally","recommendation":"Use the revised introduction","risk":"read"});
    assert!(provide(&db, &review.turn.id, &review.turn.request, &next)
        .unwrap()
        .unwrap()
        .contains("Continuing with this recommendation"));
    let build = claim(&mut db).unwrap().unwrap();
    assert_eq!(build.kind, "work");
    model::delegation::report(
        &db,
        &build.turn.id,
        &build.turn.request,
        "Release draft",
        "done",
    )
    .unwrap();
    let review = claim(&mut db).unwrap().unwrap();
    provide(&db,&review.turn.id,&review.turn.request,&json!({"phase":"review","text":"Compare the draft","recommendation":"Review clarity","risk":"read"})).unwrap();
    db.execute("INSERT INTO bot_ask(bot_id,kind) VALUES('b','merge')", [])
        .unwrap();
    let quality = claim(&mut db).unwrap().unwrap();
    assert_eq!(quality.kind, "work");
    model::delegation::report(
        &db,
        &quality.turn.id,
        &quality.turn.request,
        "Quality checked",
        "done",
    )
    .unwrap();
    let review = claim(&mut db).unwrap().unwrap();
    provide(
        &db,
        &review.turn.id,
        &review.turn.request,
        &json!({"phase":"build","text":"Merge approved branch","recommendation":"Fast-forward merge","risk":"merge"}),
    )
    .unwrap();
    let merge_work = claim(&mut db).unwrap().unwrap();
    assert_eq!(merge_work.kind, "work");
    model::delegation::report(
        &db,
        &merge_work.turn.id,
        &merge_work.turn.request,
        "Merged cleanly",
        "done",
    )
    .unwrap();
    let review = claim(&mut db).unwrap().unwrap();
    provide(
        &db,
        &review.turn.id,
        &review.turn.request,
        &json!({"phase":"review","text":"Send the draft","recommendation":"Send","risk":"send"}),
    )
    .unwrap();
    assert!(claim(&mut db).unwrap().is_none());
    let gate = gates(&db, "one", "b").unwrap()[0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(decide(&db, "two", "b", &gate, true).is_err());
    decide(&db, "one", "b", &gate, false).unwrap();
    assert!(claim(&mut db).unwrap().is_none());
    db.execute("UPDATE bot_config SET autonomous=0 WHERE bot_id='b'", [])
        .unwrap();
    immediate(&db, |tx| {
        finished(
            tx, "parent", &first, "another", "Review", "Result", "done", None,
        )
    })
    .unwrap();
    assert!(claim(&mut db).unwrap().is_none());
}
#[test]
fn a_claimed_bot_task_is_settled_apart_from_the_step_that_claimed_it() {
    let home = tempfile::tempdir().unwrap();
    let mut db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',1);").unwrap();
    let first =
        model::delegation::create(&db, "parent", "p", "Design the release summary", "initial")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
    model::delegation::report(&db, &first, "initial", "Design complete", "done").unwrap();
    model::delegation::report(&db, &first, "initial", "Design complete", "done").unwrap();
    let state = |db: &Connection, id: &str| -> String {
        db.query_row("SELECT state FROM bot_auto WHERE id=?", [id], |r| r.get(0))
            .unwrap()
    };
    let start = begin(home.path(), &mut db, false).unwrap().unwrap();
    assert_eq!(state(&db, &start.job.turn.request), "running");
    assert!(begin(home.path(), &mut db, false).unwrap().is_none());
    assert_eq!(state(&db, &start.job.turn.request), "running");
    let failure = start.options.err().unwrap();
    conclude(&db, &start.job, Err(failure.clone())).unwrap();
    assert_eq!(state(&db, &start.job.turn.request), "blocked");
    let shown: String = db
        .query_row(
            "SELECT body FROM messages WHERE thread_id=? AND internal=0",
            [&start.job.turn.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(shown, "Design complete");
}
#[test]
fn a_bot_task_that_fails_before_it_starts_gives_its_place_back() {
    let home = tempfile::tempdir().unwrap();
    let mut db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',1);").unwrap();
    let first =
        model::delegation::create(&db, "parent", "p", "Design the release summary", "initial")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
    model::delegation::report(&db, &first, "initial", "Design complete", "done").unwrap();
    model::delegation::report(&db, &first, "initial", "Design complete", "done").unwrap();
    let review = claim(&mut db).unwrap().unwrap();
    let next = json!({"phase":"build","text":"Send the release note","recommendation":"Use the revised introduction","risk":"send"});
    provide(&db, &review.turn.id, &review.turn.request, &next).unwrap();
    let gate = gates(&db, "one", "b").unwrap()[0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    decide(&db, "one", "b", &gate, true).unwrap();
    let held = |db: &Connection| -> i64 {
        db.query_row("SELECT count(*) FROM tasks t JOIN threads p ON p.id=t.parent_thread_id WHERE p.space_id='b' AND t.state='ready'",[],|r|r.get(0)).unwrap()
    };
    let start = begin(home.path(), &mut db, false).unwrap().unwrap();
    assert_eq!(start.job.kind, "work");
    assert_eq!(held(&db), 1);
    conclude(
        &db,
        &start.job,
        Err("Connect an AI before starting the next bot task.".into()),
    )
    .unwrap();
    assert_eq!(held(&db), 0);
}
#[test]
fn a_bot_and_the_tasks_it_handed_off_share_its_do_not_ask_list_and_lead_tier() {
    let home = tempfile::tempdir().unwrap();
    let mut db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',1);INSERT INTO bot_ask(bot_id,kind) VALUES('b','merge'),('b','publish');").unwrap();
    let first =
        model::delegation::create(&db, "parent", "p", "Design the release summary", "initial")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
    assert_eq!(
        crate::today::bots::allowed_actions(&db, "parent").unwrap(),
        vec!["merge".to_owned(), "publish".to_owned()]
    );
    assert_eq!(
        crate::today::bots::allowed_actions(&db, &first).unwrap(),
        vec!["merge".to_owned(), "publish".to_owned()]
    );
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES('loose','p','Other')",
        [],
    )
    .unwrap();
    assert!(crate::today::bots::allowed_actions(&db, "loose")
        .unwrap()
        .is_empty());
    crate::profile::ProfileRoot(home.path().to_owned())
        .write("onboarding", &json!({"runner":"codex"}))
        .unwrap();
    crate::profile::ProfileRoot(home.path().to_owned())
        .write(
            "preferences",
            &json!({"tiers":{"lead":{"codex":{"model":"gpt-lead","effort":"medium"}}}}),
        )
        .unwrap();
    model::delegation::report(&db, &first, "initial", "Design complete", "done").unwrap();
    let start = begin(home.path(), &mut db, false).unwrap().unwrap();
    assert_eq!(start.job.kind, "review");
    assert_eq!(start.options.unwrap().model(), "gpt-lead");
}
#[test]
fn a_paused_bot_does_not_hand_off_work_or_report() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_renderer_settings(bot_id,meta,paused) VALUES('b','{}',1);").unwrap();
    let refused = model::delegation::create(&db, "parent", "p", "Draft the notes", "paused-job");
    assert!(refused.is_err());
    db.execute(
        "UPDATE bot_renderer_settings SET paused=0 WHERE bot_id='b'",
        [],
    )
    .unwrap();
    assert!(model::delegation::create(&db, "parent", "p", "Draft the notes", "paused-job").is_ok());
    let members = crate::today::bots::active_members(&db, "one").unwrap();
    assert_eq!(members, vec!["b".to_owned()]);
    db.execute(
        "UPDATE bot_renderer_settings SET paused=1 WHERE bot_id='b'",
        [],
    )
    .unwrap();
    assert!(crate::today::bots::active_members(&db, "one")
        .unwrap()
        .is_empty());
}
#[test]
fn a_task_a_bot_handed_off_works_with_that_bot_s_role_and_memory() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org,memory) VALUES ('b','bot','Planner','one','Ship on Thursdays'),('p','project','Release','one','');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,definition,revision) VALUES('b','{\"name\":\"Planner\",\"duty\":\"Plan releases\",\"skills\":[],\"projects\":[],\"runner\":null}',1);").unwrap();
    let child = model::delegation::create(&db, "parent", "p", "Draft the notes", "ctx-job")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let context = crate::today::bots::prompt(&db, &child).unwrap();
    assert!(context.contains("Plan releases"));
    assert!(context.contains("Ship on Thursdays"));
    assert!(context.contains("bot_remember"));
    assert_eq!(
        crate::today::bots::calls::remembering_bot(&db, &child).unwrap(),
        Some(("b".to_owned(), "one".to_owned()))
    );
}
#[test]
fn a_bot_chat_is_told_how_proactive_the_bot_should_be() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one');INSERT INTO threads(id,space_id,title)VALUES('chat','b','Plan');INSERT INTO bot_config(bot_id,definition,revision) VALUES('b','{\"name\":\"Planner\",\"duty\":\"Plan releases\",\"skills\":[],\"projects\":[],\"runner\":null}',1);").unwrap();
    let rule = |db: &Connection| crate::today::bots::prompt(db, "chat").unwrap();
    assert!(rule(&db).contains("Proactivity: suggest"));
    for (mode, expected) in [
        ("quiet", "Proactivity: quiet"),
        ("auto", "Proactivity: on its own"),
    ] {
        db.execute(
            "INSERT INTO bot_renderer_settings(bot_id,meta,paused) VALUES('b',?,0) ON CONFLICT(bot_id) DO UPDATE SET meta=excluded.meta",
            [json!({"autonomy":mode}).to_string()],
        )
        .unwrap();
        assert!(rule(&db).contains(expected), "{mode}");
    }
}

#[test]
fn bot_autonomy_isolates_build_work_but_not_design_or_reviews() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    crate::organizations::project_git::tests::repository(source.path());
    let mut db = model::database(home.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Project','one',?)",
        [source.path().to_str().unwrap()],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('b','bot','Planner','one');
    INSERT INTO threads(id,space_id,title) VALUES('parent','b','Plan');
    INSERT INTO bot_config(bot_id,autonomous) VALUES('b',1);",
    )
    .unwrap();
    ProfileRoot(home.path().to_owned())
        .write("onboarding", &json!({"runner":"codex"}))
        .unwrap();
    for (kind, phase) in [
        ("review", "build"),
        ("work", "design"),
        ("work", "review"),
        ("work", "build"),
    ] {
        let key = format!("{kind}-{phase}");
        db.execute("INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state) VALUES(?1,?1,'b','parent','p',?2,?3,'Task','','ready')",params![key,kind,phase]).unwrap();
        let start = begin(home.path(), &mut db, false).unwrap().unwrap();
        start.options.unwrap();
        let turn = start.job.turn;
        assert_eq!(turn.request, key);
        let active: i64 = db
            .query_row(
                "SELECT count(*) FROM project_features WHERE state='active'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        if kind == "work" && phase == "build" {
            assert_eq!(active, 1);
            let tree = home
                .path()
                .canonicalize()
                .unwrap()
                .join("worktrees")
                .join(&turn.id);
            assert!(tree.join("example").is_file());
            assert!(turn.text.starts_with("Task\n\n"));
            assert!(turn.text.contains(tree.to_str().unwrap()));
            assert!(turn.text.contains(&format!("feat/task-{}", &turn.id[..8])));
            assert!(turn
                .text
                .contains("Do not merge directly into main or the base branch"));
            db.execute(
                "UPDATE threads SET draft='Next task' WHERE id=?",
                [&turn.id],
            )
            .unwrap();
            model::turn(&mut db, &turn, |ctx| {
                assert_eq!(ctx.cwd.as_deref(), tree.to_str());
                Ok("Done".into())
            })
            .unwrap();
            let draft: String = db
                .query_row("SELECT draft FROM threads WHERE id=?", [&turn.id], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(draft, "Next task");
        } else {
            assert_eq!(active, 0);
            assert_eq!(turn.text, "Task");
        }
    }
}

#[path = "bot_review_tests.rs"]
mod review_cases;

#[test]
fn p78_a12_disabled_bot_can_reject_but_not_accept() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',0);INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state) VALUES('a','x','b','parent','p','work','build','build','do','gated');").unwrap();
    assert!(decide(&db, "one", "b", "a", true).is_err());
    decide(&db, "one", "b", "a", false).unwrap();
    assert_eq!(gates(&db, "one", "b").unwrap(), json!([]));
}

#[test]
fn a_bot_working_on_its_own_checks_out_only_what_its_next_task_names() {
    let home = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    for name in ["alpha", "beta"] {
        std::fs::create_dir(folder.path().join(name)).unwrap();
        crate::organizations::project_git::tests::repository(&folder.path().join(name));
    }
    let mut db = model::database(home.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Project','one',?)",
        [folder.path().to_str().unwrap()],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('b','bot','Planner','one');
    INSERT INTO threads(id,space_id,title) VALUES('parent','b','Plan');
    INSERT INTO bot_config(bot_id,autonomous) VALUES('b',1);",
    )
    .unwrap();
    ProfileRoot(home.path().to_owned())
        .write("onboarding", &json!({"runner":"codex"}))
        .unwrap();
    let cases: [(&str, Option<&str>, &[&str]); 3] = [
        ("look", Some("[]"), &[]),
        ("edit", Some("[\"beta\"]"), &["beta"]),
        ("unnamed", None, &["alpha", "beta"]),
    ];
    for (key, named, expected) in cases {
        db.execute("INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state) VALUES(?1,?1,'b','parent','p','work','build','Task','','ready')",[key]).unwrap();
        if let Some(named) = named {
            db.execute(
                "INSERT INTO bot_auto_risk(job_id,category,design,changes) VALUES(?1,'read',0,?2)",
                params![key, named],
            )
            .unwrap();
        }
        let start = begin(home.path(), &mut db, false).unwrap().unwrap();
        start.options.unwrap();
        let turn = start.job.turn;
        let tree = home
            .path()
            .canonicalize()
            .unwrap()
            .join("worktrees")
            .join(&turn.id);
        let mut found: Vec<String> = std::fs::read_dir(&tree)
            .map(|entries| {
                entries
                    .flatten()
                    .map(|entry| entry.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        found.sort();
        assert_eq!(found, expected, "{key}");
        assert_eq!(turn.text == "Task", expected.is_empty(), "{key}");
    }
}
#[test]
fn a_reply_without_a_runner_asks_to_choose_one_in_the_display_language() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES('chat','today','Chat');")
        .unwrap();
    let refusal = || review_reply_options(&db, "chat").err().unwrap();
    assert_eq!(refusal(), "Choose a runner in the chat first.");
    crate::profile::ProfileRoot(home.path().into())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    assert_eq!(refusal(), "먼저 대화에서 실행기를 선택해 주세요.");
}
