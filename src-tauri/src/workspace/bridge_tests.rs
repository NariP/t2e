use super::*;
use crate::test_support::{conversation, profile_database, project as create_project};
use crate::workspace::model::{self, database};
use rusqlite::OptionalExtension;
use std::{fs, os::unix::fs::PermissionsExt};
use tempfile::tempdir;

fn context_update(
    db: &Connection,
    request: &Request,
    resuming: bool,
) -> Result<Option<String>, String> {
    let mut update = prepare_update(db, request, resuming, false)?;
    update.received(db, request, false)?;
    Ok(update.text)
}

struct Fixture {
    profile: tempfile::TempDir,
    folder: tempfile::TempDir,
    thread: String,
    options: crate::workspace::Options,
}
fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    let folder = tempdir().unwrap();
    let project = create_project(&mut db, folder.path(), "personal");
    let thread = conversation(&mut db, &project, "Bridge");
    Fixture {
        profile,
        folder,
        thread,
        options: serde_json::from_value(json!({"runner":"claude","model":"","effort":null}))
            .unwrap(),
    }
}
fn pending_card(db: &Connection, thread: &str) -> Value {
    crate::test_support::until("a card to answer", || {
        let pending = model::query(
            db,
            serde_json::from_value(json!({"kind":"pendingDecisions","thread":thread})).unwrap(),
        )
        .unwrap();
        pending.as_array().and_then(|rows| rows.first()).cloned()
    })
}
fn agent(permission: &str) -> Agent {
    Agent {
        overlay: false,
        all_organizations: false,
        message: "Fix the failing check".into(),
        preface: "Follow the workspace rules.".into(),
        memory: vec![
            ("bot_soul", "Plan releases".into()),
            ("pinned_notes", "none".into()),
            ("scripts", String::new()),
        ],
        history: "Earlier conversation summary:\nolder".into(),
        permission: permission.into(),
        org: "personal".into(),
        bot: false,
        allow: vec!["publish".into()],
        read_only: false,
        task: "Release checklist".into(),
    }
}
fn fake(dir: &Path, body: &str) -> Command {
    let path = dir.join("bridge");
    fs::write(&path, format!("#!/bin/sh\nset -eu\n{body}")).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    let mut cmd = Command::new(path);
    cmd.env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("OUT", dir)
        .env("ANTHROPIC_API_KEY", "synthetic-key");
    cmd
}
fn request<'a>(fixture: &'a Fixture, agent: &'a Agent, runner: RunnerId) -> Request<'a> {
    Request {
        root: fixture.profile.path(),
        thread: &fixture.thread,
        request: "request-1",
        runner,
        model: "example-model",
        effort: Some("high"),
        cwd: fixture.folder.path(),
        agent,
        attachments: vec![],
        options: &fixture.options,
        notify: &|_| {},
    }
}

#[test]
fn a_turn_starts_a_tool_using_agent_and_streams_each_message_once() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let cmd = fake(
        out.path(),
        r#"if [ -n "${ANTHROPIC_API_KEY:-}" ]; then exit 7; fi
IFS= read -r start
printf '%s' "$start" > "$OUT/start"
printf '%s\n' '{"type":"session","id":"remote-1"}'
printf '%s\n' '{"type":"message","id":"a","text":"Reading"}'
printf '%s\n' '{"type":"message","id":"a","text":"Reading the file"}'
printf '%s\n' '{"type":"usage","data":{"input_tokens":12,"context":{"usedTokens":900,"windowTokens":200000}}}'
printf '%s\n' '{"type":"message","id":"b","text":"Fixed it"}'
printf '%s\n' '{"type":"result","text":"Fixed it"}'
printf '%s\n' '{"type":"done","status":"completed"}'
"#,
    );
    let agent = agent("allow");
    let mut seen = vec![];
    let finished = run(
        cmd,
        &request(&fixture, &agent, RunnerId::Claude),
        |reset, text| seen.push((reset, text.to_owned())),
    )
    .unwrap();
    assert_eq!(finished.reply, "Reading the file\n\nFixed it");
    assert_eq!(
        seen,
        vec![
            (false, "Reading".to_owned()),
            (false, " the file".to_owned()),
            (false, "\n\nFixed it".to_owned())
        ]
    );
    assert_eq!(finished.meter.used, Some(900));
    assert_eq!(finished.meter.window, Some(200000));
    let start: Value =
        serde_json::from_str(&fs::read_to_string(out.path().join("start")).unwrap()).unwrap();
    assert_eq!(start["type"], "start");
    assert_eq!(start["provider"], "claude");
    assert_eq!(start["permissionMode"], "bypass");
    assert_eq!(start["readOnly"], false);
    let tools = start["tools"].as_array().unwrap();
    assert_eq!(tools.len(), crate::workspace::tools::available().len());
    let memory = tools.iter().find(|t| t["name"] == "memory_save").unwrap();
    assert!(memory["description"]
        .as_str()
        .unwrap()
        .starts_with("memory_save:"));
    assert_eq!(memory["mutating"], true);
    assert_eq!(start["prompt"], "Fix the failing check");
    assert_eq!(start["task"], "Release checklist");
    assert_eq!(start["context"], "Follow the workspace rules.");
    assert_eq!(start["allowActions"], json!(["publish"]));
    assert_eq!(start["conversationHistory"], agent.history);
    assert_eq!(start["resume"], Value::Null);
    assert_eq!(start["model"], "example-model");
    assert_eq!(start["effort"], "high");
    assert_eq!(start["sessionId"], fixture.thread);
    let db = database(fixture.profile.path()).unwrap();
    let claude_profile =
        crate::onboarding::profiles::active_profile(fixture.profile.path(), RunnerId::Claude)
            .unwrap();
    let codex_profile =
        crate::onboarding::profiles::active_profile(fixture.profile.path(), RunnerId::Codex)
            .unwrap();
    assert_eq!(
        resume(&db, &fixture.thread, RunnerId::Claude, &claude_profile.id)
            .unwrap()
            .as_deref(),
        Some("remote-1")
    );
    assert_eq!(
        resume(&db, &fixture.thread, RunnerId::Codex, &codex_profile.id).unwrap(),
        None
    );
}

#[test]
fn the_next_turn_resumes_the_runner_session_without_resending_history() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let script = r#"IFS= read -r start
printf '%s' "$start" > "$OUT/start"
printf '%s\n' '{"type":"session","id":"remote-7"}' '{"type":"message","id":"a","text":"ok"}' '{"type":"done","status":"completed"}'
"#;
    let first = agent("risky");
    let mut sent = vec![];
    for _ in 0..2 {
        run(
            fake(out.path(), script),
            &request(&fixture, &first, RunnerId::Codex),
            |_, _| {},
        )
        .unwrap();
        let start: Value =
            serde_json::from_str(&fs::read_to_string(out.path().join("start")).unwrap()).unwrap();
        sent.push(start["contextUpdate"].clone());
    }
    assert_eq!(
        sent,
        vec![
            json!("## Role and work context\nPlan releases\n\n## Pinned notes\nnone"),
            Value::Null
        ]
    );
    let mut changed = agent("risky");
    changed.memory[1].1 = "Ship on Thursdays".into();
    run(
        fake(out.path(), script),
        &request(&fixture, &changed, RunnerId::Codex),
        |_, _| {},
    )
    .unwrap();
    let start: Value =
        serde_json::from_str(&fs::read_to_string(out.path().join("start")).unwrap()).unwrap();
    assert_eq!(
        start["contextUpdate"],
        "Only these context sections changed; each replaces its earlier version.\n\n## Pinned notes\nShip on Thursdays"
    );
    assert_eq!(start["resume"], "remote-7");
    assert_eq!(start["conversationHistory"], Value::Null);
    assert_eq!(start["permissionMode"], "guarded");
}

#[test]
fn a_resumed_turn_gets_only_the_changed_sections_and_is_told_when_one_empties() {
    let fixture = fixture();
    let db = database(fixture.profile.path()).unwrap();
    let mut current = agent("allow");
    current.memory[2].1 = "- build".into();
    let update = |agent: &Agent, runner, resuming| {
        context_update(&db, &request(&fixture, agent, runner), resuming).unwrap()
    };
    let first = update(&current, RunnerId::Claude, false).unwrap();
    assert!(first.contains("Plan releases") && first.contains("- build"));
    assert_eq!(update(&current, RunnerId::Claude, true), None);
    current.memory[2].1.clear();
    let emptied = update(&current, RunnerId::Claude, true).unwrap();
    assert!(emptied.ends_with("## Scripts\n(now empty)"));
    assert!(!emptied.contains("Plan releases"));
    assert_eq!(update(&current, RunnerId::Claude, true), None);
    let switched = update(&current, RunnerId::Codex, false).unwrap();
    assert!(switched.contains("Plan releases") && !switched.contains("now empty"));
    let again = update(&current, RunnerId::Claude, false).unwrap();
    assert!(again.contains("Plan releases"));
}

#[test]
fn the_work_log_index_is_its_own_section_sent_again_only_when_it_changes() {
    let fixture = fixture();
    let db = database(fixture.profile.path()).unwrap();
    let mut current = agent("allow");
    current
        .memory
        .push(("bot_log", "- v2-9 · v2.9 shipped · 2026-12-18".into()));
    let update = |agent: &Agent, resuming| {
        context_update(&db, &request(&fixture, agent, RunnerId::Claude), resuming).unwrap()
    };
    let first = update(&current, false).unwrap();
    assert!(
        first.contains("## Work log\n- v2-9 · v2.9 shipped · 2026-12-18"),
        "{first}"
    );
    assert_eq!(update(&current, true), None);
    current.memory[3].1 =
        "- v3-0 · v3.0 shipped · 2026-12-19\n- v2-9 · v2.9 shipped · 2026-12-18".into();
    let changed = update(&current, true).unwrap();
    assert!(changed.contains("## Work log\n- v3-0"), "{changed}");
    assert!(!changed.contains("Plan releases"));
}

#[test]
fn after_a_native_compaction_the_scripts_list_is_left_to_its_tool() {
    let fixture = fixture();
    let db = database(fixture.profile.path()).unwrap();
    let mut current = agent("allow");
    current.memory[2].1 = "- build".into();
    let mut update = prepare_update(
        &db,
        &request(&fixture, &current, RunnerId::Claude),
        true,
        true,
    )
    .unwrap();
    update
        .received(&db, &request(&fixture, &current, RunnerId::Claude), false)
        .unwrap();
    let text = update.text.unwrap();
    assert!(text.contains("Plan releases") && text.contains("## Pinned notes"));
    assert!(!text.contains("- build") && text.contains("script_list"));
    let again = context_update(&db, &request(&fixture, &current, RunnerId::Claude), true).unwrap();
    assert_eq!(again, None);
    current.memory[2].1 = "- build\n- lint".into();
    let changed = context_update(&db, &request(&fixture, &current, RunnerId::Claude), true)
        .unwrap()
        .unwrap();
    assert!(changed.contains("- lint"));
}

#[test]
fn open_items_stay_within_the_project_and_are_capped() {
    let item = |n: usize, project: Option<&str>| crate::today::open_threads::OpenThreadItem {
        id: n.to_string(),
        org: "personal".into(),
        source_kind: "todo".into(),
        source_id: n.to_string(),
        source_ref: format!("journal:{n}"),
        title: format!("Item {n} {}", "x".repeat(200)),
        due_at: (n == 0).then(|| "2026-12-15".into()),
        project_id: project.map(str::to_owned),
        routine_id: None,
    };
    let mut items = vec![item(0, Some("mine")), item(1, None), item(2, Some("other"))];
    let mine = open_items(&items, Some("mine"));
    assert!(mine.contains("due 2026-12-15, journal:0") && mine.contains("journal:1"));
    assert!(!mine.contains("journal:2"));
    assert!(open_items(&items, None).contains("journal:2"));
    items.extend((3..30).map(|n| item(n, None)));
    let many = open_items(&items, None);
    assert!(many.contains("20 more"));
    assert!(many.chars().count() < 1300);
    assert_eq!(open_items(&[], None), "");
}

#[test]
fn a_task_handed_off_by_a_bot_starts_isolated_and_other_conversations_do_not() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let script = r#"IFS= read -r start
printf '%s' "$start" > "$OUT/start"
printf '%s\n' '{"type":"message","id":"a","text":"ok"}' '{"type":"done","status":"completed"}'
"#;
    let agent = agent("allow");
    let started = || -> Value {
        run(
            fake(out.path(), script),
            &request(&fixture, &agent, RunnerId::Claude),
            |_, _| {},
        )
        .unwrap();
        serde_json::from_str(&fs::read_to_string(out.path().join("start")).unwrap()).unwrap()
    };
    let plain = started();
    assert_eq!(plain["botTask"], false);
    assert_eq!(plain["strictMcp"], false);
    let db = database(fixture.profile.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('bot','bot','Planner','personal');
        INSERT INTO threads(id,space_id,title) VALUES('bot-chat','bot','Chat');",
    )
    .unwrap();
    db.execute(
        "INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt,state) VALUES('task-1','bot-chat',?,'Fix it','ready')",
        [&fixture.thread],
    )
    .unwrap();
    let task = started();
    assert_eq!(task["botTask"], true);
    assert_eq!(task["strictMcp"], true);
    assert_eq!(task["context"], plain["context"]);
    assert_eq!(task["actions"], plain["actions"]);
}

#[test]
fn a_run_wide_allow_is_offered_only_for_groupable_cards_and_reaches_the_runner() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
printf '%s\n' '{"type":"approval","id":"22222222-2222-4222-8222-222222222222","kind":"permission","title":"Bash","presentation":{"title":"Run","reason":"Ask","targets":[],"blocks":[],"expanded":false,"runGrant":"Read commands"}}'
IFS= read -r answer
printf '%s' "$answer" > "$OUT/answer"
printf '%s\n' '{"type":"resolved","id":"22222222-2222-4222-8222-222222222222"}' '{"type":"message","id":"a","text":"Done"}' '{"type":"done","status":"completed"}'
"#,
    );
    let root = fixture.profile.path().to_path_buf();
    let thread = fixture.thread.clone();
    let answering = std::thread::spawn(move || {
        let mut db = database(&root).unwrap();
        let card = &pending_card(&db, &thread);
        assert_eq!(card["choices"], json!(["approve", "approve_run", "deny"]));
        model::mutate(
            &mut db,
            serde_json::from_value(json!({"kind":"answerDecision","thread":thread,"id":card["id"],"answer":"approve_run"}))
                .unwrap(),
        )
        .unwrap()
    });
    let agent = agent("ask");
    run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    assert_eq!(answering.join().unwrap()["state"], "answered");
    let answer: Value =
        serde_json::from_str(&fs::read_to_string(out.path().join("answer")).unwrap()).unwrap();
    assert_eq!(answer["allow"], true);
    assert_eq!(answer["scope"], "run");
}

#[test]
fn an_approval_raised_during_the_run_is_answered_from_the_conversation() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
printf '%s\n' '{"type":"approval","id":"11111111-1111-4111-8111-111111111111","kind":"permission","title":"Bash","details":"rm -rf build","operation":"delete"}'
IFS= read -r answer
printf '%s' "$answer" > "$OUT/answer"
printf '%s\n' '{"type":"resolved","id":"11111111-1111-4111-8111-111111111111"}' '{"type":"message","id":"a","text":"Removed"}' '{"type":"done","status":"completed"}'
"#,
    );
    let root = fixture.profile.path().to_path_buf();
    let thread = fixture.thread.clone();
    let answering = std::thread::spawn(move || {
        let mut db = database(&root).unwrap();
        let card = &pending_card(&db, &thread);
        assert_eq!(card["kind"], "approval");
        assert_eq!(card["prompt"], "Bash\nrm -rf build");
        assert_eq!(card["choices"], json!(["approve", "deny"]));
        assert_eq!(card["options"]["operation"], "delete");
        model::mutate(
            &mut db,
            serde_json::from_value(
                json!({"kind":"answerDecision","thread":thread,"id":card["id"],"answer":"approve"}),
            )
            .unwrap(),
        )
        .unwrap()
    });
    let agent = agent("ask");
    let finished = run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    assert_eq!(answering.join().unwrap()["state"], "answered");
    assert_eq!(finished.reply, "Removed");
    let answer: Value =
        serde_json::from_str(&fs::read_to_string(out.path().join("answer")).unwrap()).unwrap();
    assert_eq!(answer["type"], "answer");
    assert_eq!(answer["allow"], true);
    let db = database(fixture.profile.path()).unwrap();
    let left: i64 = db
        .query_row(
            "SELECT count(*) FROM thread_decisions WHERE state='pending'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(left, 0);
    let options: String = db
        .query_row(
            "SELECT options FROM thread_decisions WHERE id='11111111-1111-4111-8111-111111111111'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(options, r#"{"operation":"delete"}"#);
    let queued: i64 = db
        .query_row("SELECT count(*) FROM followups", [], |r| r.get(0))
        .unwrap();
    assert_eq!(queued, 0);
}

#[test]
fn a_question_card_returns_the_chosen_answer_and_unanswered_cards_expire_with_the_run() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
printf '%s\n' '{"type":"approval","id":"22222222-2222-4222-8222-222222222222","kind":"question","title":"x","questions":[{"question":"Which branch?","options":[{"label":"main"},{"label":"dev"}]}]}'
IFS= read -r answer
printf '%s' "$answer" > "$OUT/answer"
printf '%s\n' '{"type":"approval","id":"33333333-3333-4333-8333-333333333333","kind":"permission","title":"Bash","details":"ls"}'
printf '%s\n' '{"type":"done","status":"failed","error":"The runner stopped early."}'
"#,
    );
    let root = fixture.profile.path().to_path_buf();
    let thread = fixture.thread.clone();
    let answering = std::thread::spawn(move || {
        let mut db = database(&root).unwrap();
        let card = &pending_card(&db, &thread);
        assert_eq!(card["prompt"], "Which branch?");
        assert_eq!(card["choices"], json!(["main", "dev"]));
        let reply = |db: &mut Connection, text: &str| {
            model::mutate(
                db,
                serde_json::from_value(
                    json!({"kind":"answerDecision","thread":thread,"id":card["id"],"answer":text}),
                )
                .unwrap(),
            )
        };
        assert!(reply(&mut db, "other").is_err());
        reply(&mut db, "dev").unwrap();
    });
    let agent = agent("risky");
    let error = run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {})
        .err()
        .unwrap();
    answering.join().unwrap();
    assert_eq!(error, "The runner stopped early.");
    let answer: Value =
        serde_json::from_str(&fs::read_to_string(out.path().join("answer")).unwrap()).unwrap();
    assert_eq!(answer["answers"]["Which branch?"], "dev");
    let db = database(fixture.profile.path()).unwrap();
    let states: Vec<String> = db
        .prepare("SELECT state FROM thread_decisions ORDER BY rowid")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(states, ["answered", "denied"]);
    assert!(model::mutate(
        &mut database(fixture.profile.path()).unwrap(),
        serde_json::from_value(json!({"kind":"answerDecision","thread":fixture.thread,"id":"33333333-3333-4333-8333-333333333333","answer":"approve"}))
            .unwrap(),
    )
    .is_err());
}

#[test]
fn expired_live_decision_is_cleared_from_pending_when_answered_after_run_ends() {
    let fixture = fixture();
    let mut db = database(fixture.profile.path()).unwrap();
    let id = "44444444-4444-4444-8444-444444444444";
    db.execute(
        "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?,?,?,?,'approval','Run build\ncargo build','[\"approve\",\"deny\"]','{\"operation\":\"create\"}')",
        rusqlite::params![id, fixture.thread, format!("live:{id}"), id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO live_decisions(decision_id,questions) VALUES(?,'[]')",
        [id],
    )
    .unwrap();
    let err = model::mutate(
        &mut db,
        serde_json::from_value(
            json!({"kind":"answerDecision","thread":fixture.thread,"id":id,"answer":"approve"}),
        )
        .unwrap(),
    )
    .unwrap_err();
    assert!(err.contains("expired"), "{err}");
    let pending = model::query(
        &db,
        serde_json::from_value(json!({"kind":"pendingDecisions","thread":fixture.thread})).unwrap(),
    )
    .unwrap();
    assert_eq!(pending, json!([]));
    let row: (String, String) = db
        .query_row(
            "SELECT state,answer FROM thread_decisions WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(row, ("denied".into(), "expired".into()));
    let live_count: i64 = db
        .query_row(
            "SELECT count(*) FROM live_decisions WHERE decision_id=?",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(live_count, 0);
}

#[test]
fn multi_question_card_exposes_per_question_options_and_returns_each_answer() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
printf '%s\n' '{"type":"approval","id":"55555555-5555-4555-8555-555555555555","kind":"question","title":"x","questions":[{"question":"Target env?","options":[{"label":"staging","description":"Pre-prod"},{"label":"prod"}]},{"question":"Run migrations?","options":[{"label":"yes"},{"label":"no"}]}]}'
IFS= read -r answer
printf '%s' "$answer" > "$OUT/answer"
printf '%s\n' '{"type":"resolved","id":"55555555-5555-4555-8555-555555555555"}' '{"type":"message","id":"a","text":"Deployed"}' '{"type":"done","status":"completed"}'
"#,
    );
    let root = fixture.profile.path().to_path_buf();
    let thread = fixture.thread.clone();
    let answering = std::thread::spawn(move || {
        let mut db = database(&root).unwrap();
        let card = &pending_card(&db, &thread);
        let questions = card["questions"].as_array().unwrap();
        assert_eq!(questions.len(), 2);
        assert_eq!(questions[0]["question"], "Target env?");
        assert_eq!(questions[0]["options"][0]["label"], "staging");
        assert_eq!(questions[0]["options"][0]["description"], "Pre-prod");
        assert_eq!(questions[1]["question"], "Run migrations?");
        assert_eq!(questions[1]["options"][0]["label"], "yes");
        assert_eq!(questions[1]["options"][1]["label"], "no");
        let answer = json!({"Target env?": "staging", "Run migrations?": "yes"}).to_string();
        model::mutate(
            &mut db,
            serde_json::from_value(
                json!({"kind":"answerDecision","thread":thread,"id":card["id"],"answer":answer}),
            )
            .unwrap(),
        )
        .unwrap()
    });
    let agent = agent("risky");
    let finished = run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    assert_eq!(answering.join().unwrap()["state"], "answered");
    assert_eq!(finished.reply, "Deployed");
    let answer: Value =
        serde_json::from_str(&fs::read_to_string(out.path().join("answer")).unwrap()).unwrap();
    assert_eq!(answer["answers"]["Target env?"], "staging");
    assert_eq!(answer["answers"]["Run migrations?"], "yes");
}

#[test]
fn usage_limit_and_missing_results_are_reported_as_failures() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let agent = agent("risky");
    let limited = run(
        fake(
            out.path(),
            r#"IFS= read -r start
printf '%s\n' '{"type":"done","status":"failed","error":"limit","code":"usage_limit"}'
"#,
        ),
        &request(&fixture, &agent, RunnerId::Claude),
        |_, _| {},
    );
    assert_eq!(limited.err().unwrap(), crate::workspace::USAGE_LIMIT);
    let silent = run(
        fake(out.path(), "IFS= read -r start\nexit 0\n"),
        &request(&fixture, &agent, RunnerId::Claude),
        |_, _| {},
    );
    assert_eq!(
        silent.err().unwrap(),
        crate::jobs::interruption::reason(crate::language::Language::English)
    );
    assert_eq!(
        crate::workspace::cancel::take_end(),
        Some(crate::workspace::cancel::RunEnd::Interrupted)
    );
}
#[test]
fn a_tool_result_that_opens_a_panel_is_recorded_for_the_screen() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
printf '%s\n' '{"type":"app_tool","id":"call-1","action":"open_panel","args":{"panel":"vault-add"}}'
IFS= read -r opened
printf '%s\n' '{"type":"app_tool","id":"call-2","action":"sessions","args":{}}'
IFS= read -r listed
printf '%s\n' '{"type":"done","status":"completed"}'
"#,
    );
    let agent = agent("allow");
    run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    let db = database(fixture.profile.path()).unwrap();
    let details: Vec<String> = db
        .prepare("SELECT detail FROM run_activities WHERE thread_id=? ORDER BY id")
        .unwrap()
        .query_map([&fixture.thread], |r| r.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(details.len(), 1, "{details:?}");
    let event: Value = serde_json::from_str(&details[0]).unwrap();
    assert_eq!(event["event"], "t2e-tool");
    assert_eq!(event["action"], "open_panel");
    assert!(event["id"].as_str().unwrap().ends_with("call-1"));
    assert_eq!(
        event["result"],
        json!({"panel":"vault-add","targetOrg":"personal","ui":null})
    );
}
#[test]
fn a_tool_call_from_the_agent_is_answered_within_the_run() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
printf '%s' "$start" > "$OUT/start"
printf '%s\n' '{"type":"app_tool","id":"call-1","action":"sessions","args":{}}'
IFS= read -r listed
printf '%s' "$listed" > "$OUT/listed"
printf '%s\n' '{"type":"app_tool","id":"call-2","action":"playwright_browser","args":{"action":"open"}}'
IFS= read -r refused
printf '%s' "$refused" > "$OUT/refused"
printf '%s\n' '{"type":"message","id":"a","text":"Done"}'
printf '%s\n' '{"type":"done","status":"completed"}'
"#,
    );
    let agent = agent("allow");
    run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    let read = |name: &str| -> Value {
        serde_json::from_str(&fs::read_to_string(out.path().join(name)).unwrap()).unwrap()
    };
    assert_eq!(read("start")["appTools"], true);
    let offered: Vec<String> = serde_json::from_value(read("start")["actions"].clone()).unwrap();
    for action in [
        "memory_save",
        "sessions",
        "help",
        "wait",
        "task_result",
        "ui_catalog",
    ] {
        assert!(offered.iter().any(|a| a == action), "{action}");
    }
    assert!(!offered.iter().any(|a| a == "playwright_browser"));
    assert_eq!(read("start")["context"], "Follow the workspace rules.");
    let listed = read("listed");
    assert_eq!(listed["type"], "tool_result");
    assert_eq!(listed["id"], "call-1");
    assert_eq!(listed["result"]["sessions"][0]["id"], json!(fixture.thread));
    let refused = read("refused");
    assert_eq!(refused["id"], "call-2");
    assert!(refused["error"].as_str().unwrap().contains("sessions"));
    assert!(refused.get("result").is_none());
}
#[test]
fn tool_activity_reported_during_a_run_is_kept_for_the_conversation() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
printf '%s\n' '{"type":"activity","text":"Read","detail":"src/main.rs"}'
printf '%s\n' '{"type":"activity","text":"Bash","detail":"cargo test"}'
printf '%s\n' '{"type":"message","id":"a","text":"Done"}'
printf '%s\n' '{"type":"done","status":"completed"}'
"#,
    );
    let agent = agent("allow");
    run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    let db = database(fixture.profile.path()).unwrap();
    let seen = model::query(
        &db,
        serde_json::from_value(json!({"kind":"activities","id":fixture.thread})).unwrap(),
    )
    .unwrap();
    assert_eq!(seen[0]["text"], "Read");
    assert_eq!(seen[0]["detail"], "src/main.rs");
    assert_eq!(seen[0]["request"], "request-1");
    assert_eq!(seen[1]["text"], "Bash");
    assert!(seen[1]["at"].is_i64());
    assert_eq!(seen.as_array().unwrap().len(), 2);
}
#[test]
fn text_written_before_a_failure_stays_in_the_conversation() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
printf '%s\n' '{"type":"message","id":"a","text":"Half of the analysis"}'
printf '%s\n' '{"type":"done","status":"failed","error":"The runner crashed"}'
"#,
    );
    let agent = agent("allow");
    let failed = run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {});
    assert_eq!(failed.err().unwrap(), "The runner crashed");
    let db = database(fixture.profile.path()).unwrap();
    let kept: String = db
        .query_row(
            "SELECT body FROM messages WHERE thread_id=? AND role='assistant'",
            [&fixture.thread],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(kept, "Half of the analysis");
}
#[test]
fn a_long_korean_reply_is_not_a_failure() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let long = "가".repeat(60_000);
    let cmd = fake(
        out.path(),
        &format!(
            r#"IFS= read -r start
printf '%s\n' '{{"type":"message","id":"a","text":"{long}"}}'
printf '%s\n' '{{"type":"message","id":"b","text":"{long}"}}'
printf '%s\n' '{{"type":"done","status":"completed"}}'
"#
        ),
    );
    let agent = agent("allow");
    let finished = run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    assert_eq!(finished.reply.chars().count(), 120_002);
    let capped = "나".repeat(120_000);
    let out = tempdir().unwrap();
    let cmd = fake(
        out.path(),
        &format!(
            r#"IFS= read -r start
printf '%s\n' '{{"type":"message","id":"a","text":"{capped}"}}'
printf '%s\n' '{{"type":"done","status":"completed"}}'
"#
        ),
    );
    let finished = run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    assert_eq!(finished.reply.chars().count(), 100_000);
}
#[test]
fn a_compaction_clears_the_meter_and_makes_the_next_turn_resend_memory() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let db = database(fixture.profile.path()).unwrap();
    db.execute(
        "INSERT INTO thread_context_sections(thread_id,runner,section,digest) VALUES(?,'claude','bot_soul','old')",
        [&fixture.thread],
    )
    .unwrap();
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
printf '%s\n' '{"type":"usage","data":{"context":{"usedTokens":150000,"windowTokens":200000}}}'
printf '%s\n' '{"type":"compaction","data":{}}'
printf '%s\n' '{"type":"done","status":"completed"}'
"#,
    );
    let agent = agent("allow");
    let finished = run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    assert_eq!(finished.meter.used, None);
    let kept: i64 = db
        .query_row(
            "SELECT count(*) FROM thread_context_sections WHERE thread_id=?",
            [&fixture.thread],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(kept, 0);
}

fn queued(fixture: &Fixture, text: &str) -> i64 {
    let db = database(fixture.profile.path()).unwrap();
    model::followups::add(&db, &fixture.thread, text, fixture.options.clone()).unwrap()["id"]
        .as_i64()
        .unwrap()
}
fn state(fixture: &Fixture, id: i64) -> Option<(String, String)> {
    database(fixture.profile.path())
        .unwrap()
        .query_row("SELECT state,error FROM followups WHERE id=?", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()
        .unwrap()
}

#[test]
fn send_first_reaches_the_running_agent_and_waits_for_its_receipt() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let first = queued(&fixture, "Also update the changelog");
    let second = queued(&fixture, "Then rerun the checks");
    let db = database(fixture.profile.path()).unwrap();
    assert!(!steer(fixture.profile.path(), &db, &fixture.thread, first).unwrap());
    assert_eq!(state(&fixture, first).unwrap().0, "ready");
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
IFS= read -r one
printf '%s' "$one" > "$OUT/steer"
IFS= read -r seen_in_flight < "$OUT/gate"
id=$(printf '%s' "$one" | sed 's/.*"id":"\([^"]*\)".*/\1/')
printf '{"type":"steer_ack","id":"%s","status":"received"}\n' "$id"
IFS= read -r two
id=$(printf '%s' "$two" | sed 's/.*"id":"\([^"]*\)".*/\1/')
printf '{"type":"steer_ack","id":"%s","status":"defer"}\n' "$id"
printf '%s\n' '{"type":"message","id":"a","text":"Updated"}' '{"type":"done","status":"completed"}'
"#,
    );
    let root = fixture.profile.path().to_path_buf();
    let thread = fixture.thread.clone();
    let gate = out.path().join("gate");
    assert!(Command::new("/usr/bin/mkfifo")
        .arg(&gate)
        .status()
        .unwrap()
        .success());
    let steering = std::thread::spawn(move || {
        let mut db = database(&root).unwrap();
        crate::test_support::until_true("the running agent to become reachable", || {
            steer(&root, &db, &thread, first).unwrap()
        });
        let during = db
            .query_row("SELECT state FROM followups WHERE id=?", [first], |r| {
                r.get::<_, String>(0)
            })
            .unwrap();
        let blocked = !steer(&root, &db, &thread, second).unwrap()
            && model::followups::claim(&mut db, &thread).unwrap().is_none();
        fs::OpenOptions::new()
            .write(true)
            .open(&gate)
            .unwrap()
            .write_all(b"seen\n")
            .unwrap();
        crate::test_support::until_true("the second message to be sent", || {
            steer(&root, &db, &thread, second).unwrap()
        });
        (during, blocked)
    });
    let agent = agent("ask");
    let finished = run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    assert_eq!(finished.reply, "Updated");
    assert_eq!(steering.join().unwrap(), ("sending".into(), true));
    let packet: Value =
        serde_json::from_str(&fs::read_to_string(out.path().join("steer")).unwrap()).unwrap();
    assert_eq!(packet["type"], "steer");
    assert_eq!(packet["prompt"], "Also update the changelog");
    assert_eq!(packet["attachments"], json!([]));
    assert!(packet["id"].as_str().unwrap().starts_with("remote-"));
    assert_eq!(state(&fixture, first), None);
    assert_eq!(state(&fixture, second).unwrap().0, "ready");
    let said: String = db
        .query_row(
            "SELECT body FROM messages WHERE thread_id=? AND role='user' ORDER BY id DESC LIMIT 1",
            [&fixture.thread],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(said, "Also update the changelog");
}

#[test]
fn a_send_first_message_without_a_receipt_is_marked_uncertain_in_the_display_language_when_the_run_ends(
) {
    unconfirmed_when_the_run_ends("ko", "실행기의 수신 확인을 받지 못했어요.");
    unconfirmed_when_the_run_ends("en", "The runner didn't confirm it received the message.");
}

fn unconfirmed_when_the_run_ends(language: &str, expected: &str) {
    let fixture = fixture();
    crate::profile::ProfileRoot(fixture.profile.path().to_path_buf())
        .write("onboarding", &json!({ "language": language }))
        .unwrap();
    let out = tempdir().unwrap();
    let item = queued(&fixture, "Stop after the build");
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
IFS= read -r one
printf '%s\n' '{"type":"done","status":"completed"}'
"#,
    );
    let root = fixture.profile.path().to_path_buf();
    let thread = fixture.thread.clone();
    let steering = std::thread::spawn(move || {
        let db = database(&root).unwrap();
        crate::test_support::until_true("the running agent to become reachable", || {
            steer(&root, &db, &thread, item).unwrap()
        });
    });
    let agent = agent("ask");
    run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    steering.join().unwrap();
    assert_eq!(
        state(&fixture, item),
        Some(("failed".into(), expected.into()))
    );
}

#[test]
fn a_sent_first_message_keeps_the_screen_request_and_its_attachments() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let mut db = database(fixture.profile.path()).unwrap();
    db.execute(
        "INSERT INTO thread_run_settings(thread_id,request,settings) VALUES(?,'earlier','{\"runner\":\"claude\",\"model\":\"\",\"effort\":null}')",
        [&fixture.thread],
    )
    .unwrap();
    let stored = crate::storage::media::store(
        &mut db,
        &fixture.thread,
        "notes.txt",
        std::io::Cursor::new(b"alpha".to_vec()),
    )
    .unwrap();
    db.execute(
        "INSERT INTO media_drafts(thread_id,digest,name) VALUES(?,?,'notes.txt')",
        params![fixture.thread, stored.digest],
    )
    .unwrap();
    let submitted = "5c2e8a1f-7b3d-4e6a-9f10-2b3c4d5e6f70";
    let item = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"queueSubmission","thread":fixture.thread,"request":submitted,"text":"Use these notes","first":true,"attachments":[{"digest":stored.digest,"name":"notes.txt"}]})).unwrap(),
    )
    .unwrap()["id"]
        .as_i64()
        .unwrap();
    assert_eq!(
        model::followups::list(&db, &fixture.thread).unwrap()[0]["request"],
        submitted
    );
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
IFS= read -r one
id=$(printf '%s' "$one" | sed 's/.*"id":"\([^"]*\)".*/\1/')
printf '{"type":"steer_ack","id":"%s","status":"received"}\n' "$id"
printf '%s\n' '{"type":"message","id":"a","text":"Read"}' '{"type":"done","status":"completed"}'
"#,
    );
    let root = fixture.profile.path().to_path_buf();
    let thread = fixture.thread.clone();
    let steering = std::thread::spawn(move || {
        let db = database(&root).unwrap();
        crate::test_support::until_true("the running agent to become reachable", || {
            steer(&root, &db, &thread, item).unwrap()
        });
    });
    let agent = agent("ask");
    run(cmd, &request(&fixture, &agent, RunnerId::Claude), |_, _| {}).unwrap();
    steering.join().unwrap();
    assert_eq!(state(&fixture, item), None);
    let messages = model::query(
        &db,
        serde_json::from_value(json!({"kind":"messages","id":fixture.thread})).unwrap(),
    )
    .unwrap();
    let sent = messages
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["role"] == "user")
        .unwrap();
    assert_eq!(sent["text"], "Use these notes");
    assert_eq!(sent["request"], submitted);
    assert_eq!(
        sent["attachments"],
        json!([{"id":stored.digest,"name":"notes.txt","mime":"application/octet-stream","size":5}])
    );
    let drafts: i64 = db
        .query_row(
            "SELECT count(*) FROM media_drafts WHERE thread_id=?",
            [&fixture.thread],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(drafts, 0);
}

#[test]
fn slow_app_tool_does_not_block_concurrent_events_or_stop_signal() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let cmd = fake(
        out.path(),
        r#"IFS= read -r start
printf '%s\n' '{"type":"app_tool","id":"slow-1","action":"sessions","args":{}}'
printf '%s\n' '{"type":"message","id":"m1","text":"Still responsive"}'
while IFS= read -r line; do
  case "$line" in
    *'"type":"stop"'*)
      printf '%s\n' "$line" > "$OUT/stopped"
      printf '%s\n' '{"type":"done","status":"stopped"}'
      exit 0
      ;;
  esac
done
"#,
    );
    let _run =
        crate::workspace::cancel::Run::begin(&fixture.thread, crate::language::Language::English)
            .unwrap();
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let release_rx = Arc::new(Mutex::new(release_rx));
    let emitted = Arc::new(Mutex::new(Vec::<String>::new()));
    let emitted_watch = Arc::clone(&emitted);
    let thread_id = fixture.thread.clone();
    let stopper = std::thread::spawn(move || {
        crate::test_support::until("the slow tool to start", || started_rx.try_recv().ok());
        crate::test_support::until_true("a message while the tool is blocked", || {
            emitted_watch
                .lock()
                .unwrap()
                .iter()
                .any(|t| t == "Still responsive")
        });
        crate::workspace::cancel::stop_work(thread_id).unwrap();
    });

    let agent = agent("risky");
    let emitted_cb = Arc::clone(&emitted);
    let tool_returned = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let tool_returned_cb = Arc::clone(&tool_returned);
    let outcome = run_with_tool(
        cmd,
        &request(&fixture, &agent, RunnerId::Claude),
        move |_, text| {
            emitted_cb.lock().unwrap().push(text.to_owned());
        },
        Arc::new(move |_, _, _| {
            let _ = started_tx.send(());
            let _ = release_rx
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(120));
            tool_returned_cb.store(true, std::sync::atomic::Ordering::SeqCst);
            json!({"ok": true})
        }),
    );
    let stopped_while_the_tool_was_still_blocked =
        !tool_returned.load(std::sync::atomic::Ordering::SeqCst);
    let _ = release_tx.send(());
    stopper.join().unwrap();
    assert_eq!(outcome.err().as_deref(), Some("The user stopped the task."));
    assert_eq!(
        crate::workspace::cancel::take_end(),
        Some(crate::workspace::cancel::RunEnd::Stopped)
    );
    assert!(stopped_while_the_tool_was_still_blocked);
    assert!(fs::read_to_string(out.path().join("stopped"))
        .unwrap()
        .contains("stop"));
    assert!(emitted
        .lock()
        .unwrap()
        .iter()
        .any(|t| t == "Still responsive"));
}

#[test]
fn start_message_names_the_runner_and_carries_every_runner_path() {
    let fixture = fixture();
    let agent = agent("allow");
    for id in RunnerId::ALL {
        let start = start(&request(&fixture, &agent, id), None, None, false);
        assert_eq!(start["provider"], id.name());
        let keys: Vec<&String> = start
            .as_object()
            .unwrap()
            .keys()
            .filter(|key| key.ends_with("Path"))
            .collect();
        assert_eq!(keys, ["agyPath", "claudePath", "codexPath"]);
        for key in ["claudePath", "codexPath", "agyPath"] {
            assert!(start[key].is_null());
        }
        assert!(start["runnerProfileId"]
            .as_str()
            .is_some_and(|s| !s.is_empty()));
        assert!(start["runnerProfileDir"]
            .as_str()
            .is_some_and(|s| !s.is_empty()));
        assert!(start["runnerProfileDirs"][id.name()].is_string());
    }
}

#[test]
fn manual_profile_switch_on_same_runner_drops_remote_resume_so_history_transfers() {
    let fixture = fixture();
    let db = super::super::database(fixture.profile.path()).unwrap();
    let first =
        crate::onboarding::profiles::active_profile(fixture.profile.path(), RunnerId::Claude)
            .unwrap();
    let second = crate::onboarding::profiles::create_profile(
        fixture.profile.path(),
        RunnerId::Claude,
        "회사",
        None,
        false,
    )
    .unwrap();
    db.execute(
        "INSERT INTO thread_sessions(thread_id,runner,remote,profile_id) VALUES(?,'claude','remote-p1',?)",
        rusqlite::params![fixture.thread, first.id],
    )
    .unwrap();
    assert_eq!(
        resume(&db, &fixture.thread, RunnerId::Claude, &first.id).unwrap(),
        Some("remote-p1".into())
    );
    assert_eq!(
        resume(&db, &fixture.thread, RunnerId::Claude, &second.id).unwrap(),
        None
    );
}

#[test]
fn performance_contract_six_thousand_memories_are_scoped_pinned_and_sent_as_deltas() {
    use crate::workspace::model::performance_tests::{indexed, record_reads};
    use crate::workspace::tools;
    let mut f = fixture();
    f.options.custom_provider_id = Some("synthetic".into());
    let mut db = database(f.profile.path()).unwrap();
    let project: String = db
        .query_row(
            "SELECT space_id AS space FROM threads WHERE id=?",
            [&f.thread],
            |r| r.get(0),
        )
        .unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES
      ('ops','project','Ops','acme-ops'),('beta','project','Beta','beta'),('gamma','project','Gamma','gamma'),('masked','bot','Hidden','personal');
      INSERT INTO threads(id,space_id,title) VALUES ('masked','masked','Hidden');
      INSERT INTO messages(id,thread_id,role,body) VALUES(17,'masked','user','hidden source');").unwrap();
    db.execute("WITH RECURSIVE seq(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM seq WHERE i<6000)
      INSERT INTO memories(space_id,org,category,namespace,archived,body)
      SELECT s.id,s.org,CASE i%3 WHEN 0 THEN 'decision' WHEN 1 THEN 'run' ELSE 'note' END,
      CASE i%5 WHEN 0 THEN 'do_not' WHEN 1 THEN 'preference' ELSE 'fact' END, i%7=0,
      s.org||' 자료 '||printf('%0250d',i) FROM seq JOIN spaces s ON s.id=CASE i%4 WHEN 0 THEN ?1 WHEN 1 THEN 'ops' WHEN 2 THEN 'beta' ELSE 'gamma' END",[&project]).unwrap();
    for (space, org, body, source, namespace, archived) in [
        (&*project, "personal", "검토-alpha:결과", "", "fact", 0),
        (
            &*project,
            "personal",
            "draft \"check\" / (ready)",
            "",
            "preference",
            0,
        ),
        (
            &*project,
            "personal",
            "검토-alpha:결과 masked",
            "msg:#17",
            "fact",
            0,
        ),
        (
            &*project,
            "personal",
            "검토-alpha:결과 archived",
            "",
            "fact",
            1,
        ),
        (
            &*project,
            "personal",
            "검토-alpha:결과 prohibited",
            "",
            "do_not",
            0,
        ),
        (
            &*project,
            "beta",
            "검토-alpha:결과 wrong-owner",
            "",
            "fact",
            0,
        ),
        ("ops", "acme-ops", "검토-alpha:결과 private", "", "fact", 0),
        ("gamma", "gamma", "검토-alpha:결과 foreign", "", "fact", 0),
    ] {
        db.execute("INSERT INTO memories(space_id,org,category,body,source_ref,namespace,archived) VALUES(?,?,'decision',?,?,?,?)",params![space,org,body,source,namespace,archived]).unwrap();
    }
    crate::profile::ProfileRoot(f.profile.path().into())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["acme-ops"],"bots":["masked"]}}),
        )
        .unwrap();
    record_reads(&db);
    let list = |args| {
        tools::call(
            &tools::Context {
                db: &db,
                root: f.profile.path(),
                thread: &f.thread,
                options: &f.options,
                notify: &|_| {},
                read_only: true,
            },
            "memory_list",
            &args,
        )
    };
    let found = list(json!({"queries":["검토-alpha:결과","draft \"check\" / (ready)","():-/\""]}));
    assert_eq!(found["total"], 2, "{found}");
    assert!(found.to_string().contains("ready") && found.to_string().contains("검토-alpha"));
    assert!(list(json!({"org":"gamma"}))["error"].is_string());
    indexed(&db, "JOIN memories_fts", "memories_fts VIRTUAL TABLE INDEX");
    record_reads(&db);
    let scoped = list(json!({"scopeKind":"project"}));
    assert!(scoped["total"].as_u64().unwrap() > 900);
    for result in [&found, &scoped] {
        for row in result["memories"].as_array().unwrap() {
            assert_eq!(row["archived"], false);
            assert_ne!(row["namespace"], "do_not");
            assert!(row.get("content").is_none());
        }
    }

    indexed(&db, "FROM memories m JOIN spaces", "memories_by_space");
    record_reads(&db);
    let all = list(json!({}));
    assert_eq!(all["total"], scoped["total"]);
    indexed(&db, "FROM memories m JOIN spaces", "memories_by_org_scope");
    record_reads(&db);
    let detail = list(json!({"id":found["memories"][0]["id"]}));
    assert!(detail["content"].is_string());
    indexed(
        &db,
        "FROM memories m JOIN spaces",
        "SEARCH m USING INTEGER PRIMARY KEY",
    );
    let mut prefix = None;
    for i in 0..3 {
        if i == 2 {
            db.execute("INSERT INTO memories(space_id,org,category,body) VALUES(?,'personal','decision','newly pinned')",[&project]).unwrap();
        }
        let mut captured = None;
        model::turn(
            &mut db,
            &model::Turn {
                id: f.thread.clone(),
                text: format!("Review {i}"),
                request: format!("req-{i}"),
            },
            |ctx| {
                captured = ctx.agent;
                Ok("ok".into())
            },
        )
        .unwrap();
        let agent = captured.unwrap();
        let notes = &agent
            .memory
            .iter()
            .find(|(name, _)| *name == "pinned_notes")
            .unwrap()
            .1;
        assert!((700..=1000).contains(&notes.chars().count()));
        assert!(notes.contains("검토-alpha") && notes.contains("ready"));
        for marker in [
            "masked",
            "archived",
            "prohibited",
            "wrong-owner",
            "private",
            "foreign",
            "| run]",
        ] {
            assert!(!notes.contains(marker), "leaked {marker}");
        }
        let req = request(&f, &agent, RunnerId::Claude);
        let update = context_update(&db, &req, i != 0).unwrap();
        let payload = start(&req, (i != 0).then_some("resume"), update.as_deref(), false);
        assert!(!payload["tools"].as_array().unwrap().is_empty());
        let bytes = serde_json::to_vec(&(&payload["context"], &payload["tools"])).unwrap();
        assert_eq!(prefix.get_or_insert_with(|| bytes.clone()), &bytes);
        let digest:String=db.query_row("SELECT digest FROM thread_context_sections WHERE thread_id=? AND section='pinned_notes'",[&f.thread],|r|r.get(0)).unwrap();
        use sha2::{Digest, Sha256};
        assert_eq!(digest, format!("{:x}", Sha256::digest(notes.as_bytes())));
        match i {
            0 => assert!(update.unwrap().contains("Pinned notes")),
            1 => assert!(update.is_none()),
            _ => {
                let delta = update.unwrap();
                assert!(delta.contains("newly pinned"));
                assert_eq!(delta.matches("## ").count(), 1);
            }
        }
    }
    indexed(&db, "SELECT m.id,m.category,m.body", "memories_by_space");
}

include!("context_tests.rs");

#[test]
fn two_requests_show_only_current_activities_pairing_by_command_identity() {
    for running in [model::COMMAND_START, model::LEGACY_COMMAND_START] {
        let f = fixture();
        let first = r#"{"type":"activity","text":"old","detail":"old output"}"#;
        let second = [
            json!({"type":"activity","text":"check","detail":running,"commandId":"a"}),
            json!({"type":"activity","text":"check","detail":running,"commandId":"b"}),
            json!({"type":"activity","text":"check","detail":"second","commandId":"b"}),
            json!({"type":"activity","text":"check","detail":"first","commandId":"a"}),
        ]
        .map(|event| event.to_string())
        .join("\n");
        for (key, events) in [("first", first.to_owned()), ("second", second)] {
            capture(
                &f,
                RunnerId::Codex,
                key,
                key,
                &format!("{events}\n{RECEIVED}"),
            );
        }
        let db = database(f.profile.path()).unwrap();
        let rows = model::query(
            &db,
            model::Query::Activities {
                id: f.thread.clone(),
            },
        )
        .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 2, "{running}: {rows}");
        assert_eq!(rows[0]["detail"], "first");
        assert_eq!(rows[1]["detail"], "second");
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM run_activities WHERE request='first'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }
}

#[test]
fn a_command_still_running_reads_as_the_running_code_even_when_an_earlier_version_stored_it() {
    for running in [model::COMMAND_START, model::LEGACY_COMMAND_START] {
        let f = fixture();
        let events = json!({"type":"activity","text":"pnpm test","detail":running,"commandId":"a"});
        capture(
            &f,
            RunnerId::Codex,
            "run",
            "run",
            &format!("{events}\n{RECEIVED}"),
        );
        let db = database(f.profile.path()).unwrap();
        let rows = model::query(
            &db,
            model::Query::Activities {
                id: f.thread.clone(),
            },
        )
        .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1, "{running}: {rows}");
        assert_eq!(rows[0]["text"], "pnpm test");
        assert_eq!(rows[0]["detail"], model::COMMAND_START);
    }
}

#[test]
fn an_image_the_runner_made_opens_from_the_reply_after_the_profile_is_gone() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let root = fixture.profile.path();
    let profile = crate::onboarding::profiles::active_profile(root, RunnerId::Gemini).unwrap();
    let made = profile
        .dir
        .join(".gemini/antigravity-cli/brain/talk/apple 1.png");
    fs::create_dir_all(made.parent().unwrap()).unwrap();
    fs::write(&made, "apple").unwrap();
    let link = tauri::Url::from_file_path(&made).unwrap();
    let events = [
        json!({"type":"session","id":"talk"}),
        json!({"type":"message","id":"a","text":format!("Made [apple]({link})")}),
        json!({"type":"done","status":"completed"}),
    ];
    let lines: String = events.iter().map(|event| format!("{event}\n")).collect();
    fs::write(out.path().join("events"), lines).unwrap();
    let cmd = fake(out.path(), "IFS= read -r start\ncat \"$OUT/events\"\n");
    let agent = agent("ask");
    let reply = run(cmd, &request(&fixture, &agent, RunnerId::Gemini), |_, _| {})
        .unwrap()
        .reply;
    fs::remove_dir_all(&profile.dir).unwrap();
    let shown = reply
        .strip_prefix("Made [apple](")
        .unwrap()
        .strip_suffix(')')
        .unwrap();
    let path = tauri::Url::parse(shown).unwrap().to_file_path().unwrap();
    let space: String = database(root)
        .unwrap()
        .query_row(
            "SELECT space_id AS space FROM threads WHERE id=?",
            [&fixture.thread],
            |r| r.get(0),
        )
        .unwrap();
    let opened = crate::storage::renderer_files::conversation_media(
        root,
        &space,
        Some(&fixture.thread),
        path.to_str().unwrap(),
    );
    assert_eq!(opened.unwrap(), (b"apple".to_vec(), "image/png"));
}

#[test]
fn interrupted_bridge_or_runner_preserves_partial_reply_and_closes_both_records() {
    let runner_exit = r#"sh -c 'exit 7' || printf '%s\n' '{"type":"done","status":"failed","code":"execution_interrupted"}'"#;
    let orphan_holding_the_output = r#"(i=0; while [ ! -e "$OUT/release" ] && [ $i -lt 1200 ]; do sleep 0.1; i=$((i+1)); done; touch "$OUT/orphan-ended") & exit 1"#;
    for script in [orphan_holding_the_output, runner_exit] {
        let f = fixture();
        let root = f.profile.path();
        crate::profile::ProfileRoot(root.to_path_buf())
            .write("onboarding", &json!({"language": "ko"}))
            .unwrap();
        let agent = agent("allow");
        let mut req = request(&f, &agent, RunnerId::Claude);
        req.request = "bridge-interrupted";
        let turn = model::Turn {
            id: f.thread.clone(),
            request: req.request.into(),
            text: "fixture".into(),
        };
        let cmd=fake(root,&format!("IFS= read -r start\nprintf '%s\\n' '{{\"type\":\"message\",\"text\":\"partial\"}}'\n{script}"));
        let mut db = database(root).unwrap();
        let partial_arrived = std::rc::Rc::new(std::cell::Cell::new(false));
        let over = partial_arrived.clone();
        LAST_EVENTS_ARE_OVER_IN_THIS_TEST.set(Some(Box::new(move || over.get())));
        let result = crate::jobs::with_options(root, &turn, &f.options, false, || {
            model::turn_with_options(&mut db, &turn, &f.options, |_| {
                model::followups::add(&database(root)?, &turn.id, "queued", f.options.clone())?;
                run(cmd, &req, |_, _| partial_arrived.set(true)).map(|v| v.reply)
            })
        });
        assert!(result.is_err());
        let state:(String,String,String)=db.query_row("SELECT d.state,j.state,json_extract(j.record,'$.result.reason') FROM deliveries d JOIN run_jobs j ON j.id=d.request WHERE j.id=?",[req.request],|r|Ok((r.get(0)?,r.get(1)?,r.get::<_,Option<String>>(2)?.unwrap_or_default()))).unwrap();
        assert_eq!(
            state,
            (
                "uncertain".into(),
                "uncertain".into(),
                "execution_interrupted".into()
            )
        );
        assert!(!root.join("orphan-ended").exists());
        fs::write(root.join("release"), "").unwrap();
        let text: String = db
            .query_row(
                "SELECT group_concat(body) FROM messages WHERE thread_id=?",
                [&f.thread],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(text.matches("partial").count(), 1);
        assert_eq!(text.matches("이어서 진행").count(), 1);
        let mut ran = vec![];
        model::followups::drain(
            &mut db,
            &turn.id,
            |db, next, options| {
                model::turn_with_options(db, next, &options, |_| {
                    ran.push(next.text.clone());
                    Ok("follow-up".into())
                })
            },
            || {},
        )
        .unwrap();
        assert_eq!(ran, ["queued"]);
    }
}

#[test]
fn a_result_that_arrives_just_after_the_bridge_exits_is_kept() {
    let f = fixture();
    let agent = agent("allow");
    let cmd = fake(
        f.profile.path(),
        "IFS= read -r start\n(while [ ! -e \"$OUT/exited\" ]; do sleep 0.05; done; printf '%s\\n' '{\"type\":\"message\",\"id\":\"a\",\"text\":\"ready\"}' '{\"type\":\"done\",\"status\":\"completed\"}') &\nexit 0",
    );
    let exited = f.profile.path().join("exited");
    LAST_EVENTS_ARE_OVER_IN_THIS_TEST.set(Some(Box::new(move || {
        fs::write(&exited, "").unwrap();
        false
    })));
    let finished = run(cmd, &request(&f, &agent, RunnerId::Claude), |_, _| {});
    assert!(f.profile.path().join("exited").exists());
    assert_eq!(finished.map(|done| done.reply).as_deref(), Ok("ready"));
    assert_eq!(LAST_EVENTS, Duration::from_secs(5));
}

#[test]
fn login_code_fake_runner_receives_only_status_and_no_record_contains_the_value() {
    use crate::renderer::terminals::Terminals;
    use crate::workspace::tools::login_code_tests::no_secret;
    let f = fixture();
    let out = tempdir().unwrap();
    let db = database(f.profile.path()).unwrap();
    let project: String = db
        .query_row(
            "SELECT space_id AS space FROM threads WHERE id=?",
            [&f.thread],
            |r| r.get(0),
        )
        .unwrap();
    let terminals = Terminals::shared();
    let id = terminals
        .start_program(Path::new("/bin/sh"), &project)
        .unwrap();
    terminals.bind_thread(&id, &f.thread).unwrap();
    terminals
        .write(
            &id,
            "stty -echo; printf 'Login code: '; read -r reply; exit\n",
        )
        .unwrap();
    crate::test_support::until_true("the terminal to ask for the code", || {
        terminals.code_target(&id, &project, &f.thread).is_ok()
    });
    let tool = json!({"type":"app_tool","id":"challenge","action":"ask_secret","args":{"service":"Example","kind":"code","name":"문자","length":6,"ttlSeconds":60,"target":{"kind":"terminal","id":id}}});
    let cmd = fake(
        out.path(),
        &format!(
            r#"IFS= read -r start
printf '%s' "$start" > "$OUT/start"
printf '%s\n' '{tool}'
IFS= read -r result
printf '%s' "$result" > "$OUT/result"
printf '%s\n' '{{"type":"message","id":"a","text":"Finished"}}' '{{"type":"done","status":"completed"}}'
"#
        ),
    );
    let root = f.profile.path().to_path_buf();
    let thread = f.thread.clone();
    let answering = std::thread::spawn(move || {
        let mut db = database(&root).unwrap();
        let card = crate::test_support::until("a login card", || {
            let cards = model::decisions::pending(&db, None, Some(&thread)).unwrap();
            cards.as_array().unwrap().first().cloned()
        });
        assert_eq!(card["kind"], "loginCode");
        model::mutate(
            &mut db,
            model::Mutation::AnswerDecision {
                thread,
                id: card["id"].as_str().unwrap().into(),
                answer: "7Q4X19".into(),
            },
        )
        .unwrap()
    });
    let agent = agent("ask");
    let finished = run(cmd, &request(&f, &agent, RunnerId::Claude), |_, _| {});
    terminals.close(&id).unwrap();
    assert_eq!(answering.join().unwrap()["state"], "received");
    assert_eq!(finished.unwrap().reply, "Finished");
    assert!(f.profile.path().join("workspace.sqlite3").is_file());
    assert!(out.path().join("start").is_file());
    no_secret(f.profile.path(), "7Q4X19");
    no_secret(out.path(), "7Q4X19");
    let result: Value =
        serde_json::from_slice(&fs::read(out.path().join("result")).unwrap()).unwrap();
    assert_eq!(result["result"], json!({"status":"filled"}));
}

#[test]
fn approval_presentation_survives_the_short_prompt_limit() {
    let f = fixture();
    let db = database(f.profile.path()).unwrap();
    let presentation = json!({"title":"Change file","reason":"Review","targets":[],"expanded":true,"blocks":[{"kind":"code","label":"input","body":"x".repeat(4096)}]});
    ask(&db, &request(&f,&agent("ask"),RunnerId::Codex),&json!({"id":"preview","kind":"permission","title":"Tool","presentation":presentation,"operation":"update"})).unwrap();
    let pending = model::query(
        &db,
        serde_json::from_value(json!({"kind":"pendingDecisions","thread":f.thread})).unwrap(),
    )
    .unwrap();
    assert_eq!(pending[0]["options"]["operation"], "update");
    assert_eq!(
        pending[0]["options"]["presentation"]["blocks"][0]["body"]
            .as_str()
            .map(str::len),
        Some(4096)
    );
    assert_eq!(pending[0]["prompt"], "Change file\nReview");
}

fn delegated(fixture: &Fixture) -> Connection {
    let db = database(fixture.profile.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('bot','bot','Inbox','personal');
        INSERT INTO threads(id,space_id,title) VALUES('bot-chat','bot','Chat');",
    )
    .unwrap();
    db.execute(
        "INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt,state) VALUES('task-1','bot-chat',?,'Find who made the branch','ready')",
        [&fixture.thread],
    )
    .unwrap();
    db
}

fn parent_lines(db: &Connection) -> Vec<(String, String)> {
    let mut rows = db
        .prepare("SELECT role,body FROM messages WHERE thread_id='bot-chat' ORDER BY id")
        .unwrap();
    rows.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap()
}

#[test]
fn an_answer_reported_first_reaches_the_parent_chat_once_while_the_task_keeps_running() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let db = delegated(&fixture);
    let answer = r#"{"type":"task_answer","outcome":{"status":"partial","lead":"The branch was made by account-b.","items":[{"label":"Creator","detail":"first commit after base branch is account-b"}],"plan":"Check linked pull requests next.","evidence":["creation record"],"evidenceKind":"inferred","basis":"author of the first commit after the base branch","remaining":["linked pull requests"],"source":"agent_report"}}"#;
    let script = format!(
        r#"IFS= read -r start
printf '%s\n' '{answer}' '{answer}'
printf '%s\n' '{{"type":"message","id":"a","text":"Still checking pull requests"}}'
printf '%s\n' '{{"type":"done","status":"completed"}}'
"#
    );
    let agent = agent("allow");
    let seen = std::sync::Mutex::new(None);
    run(
        fake(out.path(), &script),
        &request(&fixture, &agent, RunnerId::Claude),
        |_, _| {
            let mut first = seen.lock().unwrap();
            if first.is_none() {
                *first = Some(parent_lines(&db));
            }
        },
    )
    .unwrap();
    let before_reply = seen.lock().unwrap().clone().unwrap();
    assert_eq!(before_reply.len(), 1, "{before_reply:?}");
    assert_eq!(before_reply[0].0, "assistant");
    let body = &before_reply[0].1;
    assert!(
        body.starts_with("Early answer · Bridge\n```t2e-early-answer\n"),
        "{body}"
    );
    let json_text = body
        .split("```t2e-early-answer\n")
        .nth(1)
        .and_then(|rest| rest.split("\n```").next())
        .expect("early answer json block");
    let payload: Value = serde_json::from_str(json_text).unwrap();
    assert_eq!(payload["task"], "Bridge");
    assert_eq!(payload["lead"], "The branch was made by account-b.");
    assert_eq!(payload["items"][0]["label"], "Creator");
    assert_eq!(payload["plan"], "Check linked pull requests next.");
    assert_eq!(payload["confidence"], "inferred");
    assert_eq!(
        payload["basis"],
        "author of the first commit after the base branch"
    );
    assert_eq!(parent_lines(&db).len(), 1);
    let state: String = db
        .query_row("SELECT state FROM tasks WHERE request='task-1'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(state, "ready");
}

#[test]
fn an_early_answer_heads_with_the_display_language_and_carries_the_evidence_code() {
    let fixture = fixture();
    let db = delegated(&fixture);
    let outcome = json!({"status":"partial","lead":"Lead.","items":[{"label":"Creator","detail":"account-b"}],"evidence":["record"],"evidenceKind":"direct","basis":"log","remaining":[],"source":"agent_report"});
    model::delegation::answer(&db, &fixture.thread, &outcome).unwrap();
    crate::profile::ProfileRoot(fixture.profile.path().to_owned())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let korean = json!({"status":"partial","lead":"Lead two.","items":[{"label":"Creator","detail":"account-b"}],"evidence":["record"],"evidenceKind":"inferred","basis":"log","remaining":[],"source":"agent_report"});
    model::delegation::answer(&db, &fixture.thread, &korean).unwrap();
    let lines = parent_lines(&db);
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert!(lines[0]
        .1
        .starts_with("Early answer · Bridge\n```t2e-early-answer\n"));
    assert!(
        lines[0].1.contains(r#""confidence":"direct""#),
        "{}",
        lines[0].1
    );
    assert!(lines[1]
        .1
        .starts_with("먼저 답 · Bridge\n```t2e-early-answer\n"));
    assert!(
        lines[1].1.contains(r#""confidence":"inferred""#),
        "{}",
        lines[1].1
    );
}

#[test]
fn an_answer_from_a_conversation_that_is_not_a_task_is_kept_to_itself() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let script = r#"IFS= read -r start
printf '%s\n' '{"type":"task_answer","outcome":{"status":"partial","lead":"Done.","items":[{"label":"Result","detail":"seen"}],"evidence":["seen"],"evidenceKind":"direct","basis":"log","remaining":[],"source":"agent_report"}}' '{"type":"done","status":"completed"}'
"#;
    let agent = agent("allow");
    run(
        fake(out.path(), script),
        &request(&fixture, &agent, RunnerId::Claude),
        |_, _| {},
    )
    .unwrap();
    let db = database(fixture.profile.path()).unwrap();
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM messages WHERE body LIKE '%```t2e-early-answer%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn early_answer_normalizes_double_and_em_dashes_to_single_hyphen_and_rejects_prose_only() {
    let fixture = fixture();
    let out = tempdir().unwrap();
    let db = delegated(&fixture);
    let script = r#"IFS= read -r start
printf '%s\n' '{"type":"task_answer","outcome":{"status":"partial","answer":"prose only","evidence":["checked"],"evidenceKind":"direct","basis":"log","remaining":[],"source":"agent_report"}}' '{"type":"task_answer","outcome":{"status":"partial","lead":"원인 — 요약 -- 세부","items":[{"label":"항목 -- 1","detail":"설명 — 세부"}],"plan":"계획 -- 실행","evidence":["checked"],"evidenceKind":"direct","basis":"log -- trace","remaining":[],"source":"agent_report"}}' '{"type":"done","status":"completed"}'
"#;
    let agent = agent("allow");
    run(
        fake(out.path(), script),
        &request(&fixture, &agent, RunnerId::Claude),
        |_, _| {},
    )
    .unwrap();
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM messages WHERE body LIKE '%```t2e-early-answer%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
    let body: String = db
        .query_row(
            "SELECT body FROM messages WHERE body LIKE '%```t2e-early-answer%' ORDER BY rowid DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(body.contains("원인 - 요약 - 세부"), "{body}");
    assert!(body.contains("항목 - 1"), "{body}");
    assert!(body.contains("설명 - 세부"), "{body}");
    assert!(body.contains("계획 - 실행"), "{body}");
    assert!(body.contains("log - trace"), "{body}");
    assert!(!body.contains("—"), "{body}");
    assert!(!body.contains("--"), "{body}");
}

#[test]
fn an_approval_keeps_a_known_purpose_code_for_the_screen() {
    let f = fixture();
    let db = database(f.profile.path()).unwrap();
    let runner = agent("ask");
    let run = request(&f, &runner, RunnerId::Codex);
    ask(&db,&run,&json!({"id":"project","kind":"permission","title":"Create work project · Film","details":"Path: /a","operation":"create","purpose":"createProject"})).unwrap();
    ask(
        &db,
        &run,
        &json!({"id":"other","kind":"permission","title":"Tool","purpose":"somethingElse"}),
    )
    .unwrap();
    ask(&db,&run,&json!({"id":"asked","kind":"question","title":"Tool","purpose":"createProject","questions":[{"question":"Which?"}]})).unwrap();
    let pending = model::query(
        &db,
        serde_json::from_value(json!({"kind":"pendingDecisions","thread":f.thread})).unwrap(),
    )
    .unwrap();
    let options = |id: &str| {
        pending
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == id)
            .unwrap()["options"]
            .clone()
    };
    assert_eq!(
        options("project"),
        json!({"operation":"create","purpose":"createProject"})
    );
    assert_eq!(options("other"), json!({}));
    assert_eq!(options("asked"), json!({}));
}

#[test]
fn busy_store_skips_activity_and_records_the_next_event() {
    let f = fixture();
    let db = database(f.profile.path()).unwrap();
    let writer = database(f.profile.path()).unwrap();
    db.busy_timeout(Duration::ZERO).unwrap();
    let agent = agent("allow");
    let req = request(&f, &agent, RunnerId::Claude);
    let mut commands = Default::default();
    let lock =
        rusqlite::Transaction::new_unchecked(&writer, rusqlite::TransactionBehavior::Immediate)
            .unwrap();
    note(
        &db,
        &req,
        &json!({"type":"activity","text":"Read"}),
        &mut commands,
    )
    .unwrap();
    lock.rollback().unwrap();
    note(
        &db,
        &req,
        &json!({"type":"activity","text":"Bash"}),
        &mut commands,
    )
    .unwrap();
    let saved: String = db
        .query_row(
            "SELECT group_concat(text) FROM run_activities WHERE thread_id=?",
            [&f.thread],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(saved, "Bash");
}

#[test]
fn busy_store_retries_configuration_after_the_writer_releases() {
    thread_local! {
        static WRITER: std::cell::RefCell<Option<Connection>> = const { std::cell::RefCell::new(None) };
    }
    let f = fixture();
    let db = database(f.profile.path()).unwrap();
    let writer = database(f.profile.path()).unwrap();
    writer.execute_batch("BEGIN IMMEDIATE").unwrap();
    db.busy_timeout(Duration::ZERO).unwrap();
    let agent = agent("allow");
    let req = request(&f, &agent, RunnerId::Claude);
    let event = json!({"type":"configuration","model":"sample"});
    let reason = ran_with(&db, &req, &event).unwrap_err();
    assert_eq!(reason, crate::language::Language::for_database(&db).text(
        "Another task was saving and run progress couldn't be saved, so check the chat and task history before trying again.",
        "다른 작업이 저장 중이라 실행 상태를 저장하지 못했으니 대화와 작업 내역을 확인한 뒤 다시 시도해 주세요.",
    ));
    WRITER.set(Some(writer));
    db.busy_handler(Some(|_| {
        WRITER.take();
        false
    }))
    .unwrap();
    ran_with(&db, &req, &event).unwrap();
    assert!(WRITER.take().is_none());
    let model: String = db
        .query_row(
            "SELECT model FROM run_models WHERE run=?",
            [req.request],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(model, "sample");
}
