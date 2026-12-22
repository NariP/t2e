use super::*;
use crate::workspace;
use serde_json::json;

#[test]
fn command_bar_permits_only_its_commands_on_the_shell_origin() {
    let local = url::Url::parse("tauri://localhost/index.html?bar=1").unwrap();
    let remote = url::Url::parse("https://example.test/index.html?bar=1").unwrap();
    let commands = [
        "command_bar_state",
        "command_bar_submit",
        "command_bar_decide",
        "command_bar_stop",
        "command_bar_dismiss",
        "command_bar_fit",
        "command_bar_drag",
        "command_bar_input",
        "command_bar_reset",
        "command_bar_set",
        "change_events_active",
        "speech_input_start",
        "speech_input_stop",
    ];
    for command in commands {
        assert!(window_permits(LABEL, command, &local, false));
        assert!(!window_permits(LABEL, command, &remote, false));
    }
    for command in [
        "workspace_mutate",
        "workspace_run",
        "read_profile_section",
        "pet_open",
        "command_bar_open_main",
    ] {
        assert!(!window_permits(LABEL, command, &local, false));
        assert!(window_permits("main", command, &local, false));
    }
    assert!(window_permits("desktop-pet", "pet_open", &local, false));
    assert!(!window_permits(
        "desktop-pet",
        "command_bar_decide",
        &local,
        false
    ));
}

#[test]
fn approval_cooldown_is_bound_to_the_visible_decision() {
    let mut bar = Current {
        mode: Mode::Approval,
        ..Default::default()
    };
    let now = Instant::now();
    let mut row = Decision {
        id: "first".into(),
        kind: "approval".into(),
        prompt: "fixture".into(),
        choices: vec![],
        questions: vec![],
    };
    bar.observe_decision(Some(&row), now);
    assert!(!bar.can_decide("first", now + Duration::from_millis(499)));
    assert!(bar.can_decide("first", now + COOLDOWN));
    row.id = "second".into();
    bar.observe_decision(Some(&row), now + COOLDOWN);
    assert!(!bar.can_decide("first", now + COOLDOWN * 2));
    assert!(!bar.can_decide("second", now + COOLDOWN));
    assert!(bar.can_decide("second", now + COOLDOWN * 2));
    bar.mode = Mode::Hidden;
    assert!(!bar.can_decide("second", now + COOLDOWN * 3));
}

fn capture() -> FrontWindow {
    FrontWindow {
        pid: 7,
        app_name: "Fixture".into(),
        bundle_id: "example.fixture".into(),
        window_title: "한".repeat(161),
        window_id: Some("w-999".into()),
    }
}

#[test]
fn capture_rejects_blocked_apps_and_window_matching_requires_a_unique_pid_and_title() {
    assert!(FrontWindow {
        bundle_id: "com.apple.Passwords".into(),
        ..capture()
    }
    .sanitized()
    .is_none());
    assert!(FrontWindow {
        app_name: "System Settings".into(),
        ..capture()
    }
    .sanitized()
    .is_none());
    let source = capture().sanitized().unwrap();
    assert_eq!(source.window_title.chars().count(), 160);
    assert_eq!(source.window_id, None);
    let match_row = json!({"pid":7,"title":capture().window_title,"id":"w-81"});
    assert_eq!(
        crate::agent_desktop::match_front_window(
            &json!([
                {"pid":8,"title":capture().window_title,"id":"w-1"},
                match_row
            ]),
            &source
        )
        .as_deref(),
        Some("w-81")
    );
    assert_eq!(
        crate::agent_desktop::match_front_window(
            &json!([
                match_row, {"pid":7,"title":source.window_title,"id":"w-82"}
            ]),
            &source
        ),
        None
    );
    assert_eq!(
        crate::agent_desktop::match_front_window(
            &json!([
                {"pid":7,"title":source.window_title,"id":"invalid"}
            ]),
            &source
        ),
        None
    );
}

#[test]
fn captured_context_is_not_persisted_in_runner_options() {
    let mut options = workspace::Options::builtin(crate::onboarding::RunnerId::Claude);
    options.untrusted_context = capture().sanitized();
    let saved = serde_json::to_value(options).unwrap();
    assert!(saved.get("untrustedContext").is_none());
}

#[test]
fn approval_card_preserves_structured_questions() {
    let questions =
        json!([{"question":"실행할까요?","options":[{"label":"예"},{"label":"아니요"}]}]);
    let card = conversation::decision_from(&json!({
        "id": "question",
        "kind": "question",
        "prompt": "선택",
        "state": "pending",
        "choices": [],
        "questions": questions,
    }))
    .unwrap();
    assert_eq!(json!(card.questions), questions);
}

#[test]
fn hud_reads_completion_from_the_owned_job() {
    use crate::workspace::model::{self, Mutation, Turn};
    let temp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(temp.path().to_path_buf()).unwrap();
    let mut db = model::database(&root.0).unwrap();
    let thread = model::mutate(
        &mut db,
        Mutation::NewThread {
            space: "today".into(),
            title: "HUD fixture".into(),
        },
    )
    .unwrap();
    let id = thread["id"].as_str().unwrap().to_owned();
    let turn = Turn {
        id: id.clone(),
        request: "hud-run".into(),
        text: "fixture".into(),
    };
    let options = workspace::Options::builtin(crate::onboarding::RunnerId::Claude);
    crate::jobs::with_options(&root.0, &turn, &options, false, || Ok(())).unwrap();
    let work = Work {
        session_id: id,
        request: turn.request,
    };
    assert_eq!(conversation::run_state(&db, &work).unwrap().0, "done");
    let unrelated = Work {
        session_id: "other-thread".into(),
        ..work
    };
    assert_eq!(
        conversation::run_state(&db, &unrelated).unwrap().0,
        "running"
    );
}

#[test]
fn hud_follows_a_runner_switch_to_the_continued_job() {
    use crate::workspace::model::{self, Mutation, Turn};
    let temp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(temp.path().to_path_buf()).unwrap();
    let mut db = model::database(&root.0).unwrap();
    let id = model::mutate(
        &mut db,
        Mutation::NewThread {
            space: "today".into(),
            title: "Switch fixture".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let turn = |request: &str| Turn {
        id: id.clone(),
        request: request.into(),
        text: "fixture".into(),
    };
    let options = workspace::Options::builtin(crate::onboarding::RunnerId::Gemini);
    crate::jobs::with_options(&root.0, &turn("limited"), &options, false, || {
        Err("limit".into())
    })
    .unwrap_err();
    db.execute(
        "INSERT INTO runner_switches(source,target,thread_id,root) VALUES('limited','continued',?1,'limited')",
        [&id],
    )
    .unwrap();
    let work = Work {
        session_id: id.clone(),
        request: "limited".into(),
    };
    assert_eq!(conversation::run_state(&db, &work).unwrap().0, "running");
    let next = workspace::Options::builtin(crate::onboarding::RunnerId::Claude);
    crate::jobs::with_options(&root.0, &turn("continued"), &next, false, || Ok(())).unwrap();
    assert_eq!(conversation::run_state(&db, &work).unwrap().0, "done");
}

#[test]
fn approval_card_includes_action_targets_and_details() {
    let card = conversation::decision_from(&json!({
        "id": "permission",
        "kind": "approval",
        "prompt": "Send message",
        "state": "pending",
        "choices": ["approve", "deny"],
        "options": { "presentation": {
            "targets": [{"label":"Channel","value":"fixture"}],
            "blocks": [{"label":"Message","body":"full message"}],
            "steps": [{"summary":"Deliver","target":"test","caution":"External"}]
        }}
    }))
    .unwrap();
    assert_eq!(
        card.prompt,
        "Send message\nChannel: fixture\nMessage: full message\nDeliver: test\nExternal"
    );
}

#[test]
fn overlay_turns_share_one_private_thread_until_reset() {
    use crate::workspace::model::{self, decisions, Query};
    let (dir, mut db) = crate::test_support::profile_database();
    let root = ProfileRoot(dir.path().to_path_buf());
    root.write("onboarding", &json!({"runner":"claude"}))
        .unwrap();
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"organizations":["work"],"bots":["bot"]}}),
    )
    .unwrap();
    let today = crate::test_support::conversation(&mut db, "today", "Today");
    assert!(conversation::visible(&db, &today).is_err());
    let (first, options) = conversation::prepare(&root, None, "Open my app").unwrap();
    let (next, _) = conversation::prepare(&root, Some(&first.id), "Continue").unwrap();
    assert_eq!(first.id, next.id);
    assert_ne!(first.request, next.request);
    let space: (String, String) = db
        .query_row(
            "SELECT kind,name FROM spaces WHERE id='overlay'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(space, ("overlay".into(), "Tii Overlay".into()));
    model::turn_with_options(&mut db, &first, &options, |ctx| {
        let agent = ctx.agent.unwrap();
        assert!(agent.overlay && agent.memory.is_empty());
        assert_eq!(agent.task, "Tii Overlay");
        assert!(agent.preface.starts_with("You are Tii Overlay,"));
        assert!(agent.preface.contains("SAFETY PAUSE"));
        assert_eq!(agent.permission, "allow");
        assert_eq!(ctx.prompt, first.text);
        Ok("```t2e-decision\n{\"kind\":\"approval\",\"prompt\":\"Send the message?\"}\n```".into())
    })
    .unwrap();
    let work = Work {
        session_id: first.id.clone(),
        request: first.request,
    };
    let card = conversation::pending(&db, &work).unwrap().unwrap();
    let queued = conversation::queue(&root, next, options.clone()).unwrap();
    assert!(workspace::model::followups::claim(&mut db, &first.id)
        .unwrap()
        .is_none());
    assert_ne!(queued.request, work.request);

    assert!(decisions::pending(&db, None, None)
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());
    let denied = workspace::tools::call(
        &workspace::tools::Context {
            db: &db,
            root: &root.0,
            thread: &first.id,
            options: &options,
            notify: &|_| {},
            read_only: false,
        },
        "sessions",
        &json!({}),
    );
    assert!(denied["error"].is_string());
    let index = model::query(&db, Query::RendererIndex).unwrap();
    assert!(!index.to_string().contains(&first.id));
    assert!(
        crate::desktop_pet::target(&root, &crate::desktop_pet::Pet::default(), &first.id).is_err()
    );
    assert!(conversation::decide(&root, &work, "another-card", "approve".into()).is_err());
    conversation::decide(&root, &work, &card.id, "deny".into()).unwrap();
    let claimed = workspace::model::followups::claim(&mut db, &first.id)
        .unwrap()
        .unwrap();
    assert_eq!(claimed.request, queued.request);

    conversation::archive(&root, &first.id).unwrap();
    assert!(conversation::prepare(&root, Some(&first.id), "Old thread").is_err());
    assert_ne!(
        conversation::prepare(&root, None, "New session")
            .unwrap()
            .0
            .id,
        first.id
    );
}
