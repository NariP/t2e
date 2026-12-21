use super::*;
use crate::workspace;
use serde_json::json;

#[test]
fn command_bar_permits_exactly_its_ten_commands_on_the_shell_origin() {
    let local = url::Url::parse("tauri://localhost/index.html?bar=1").unwrap();
    let remote = url::Url::parse("https://example.test/index.html?bar=1").unwrap();
    let commands = [
        "command_bar_state",
        "command_bar_submit",
        "command_bar_decide",
        "command_bar_stop",
        "command_bar_dismiss",
        "command_bar_open_main",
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
fn private_mode_keeps_today_approval_available_but_blocks_hidden_targets() {
    use crate::workspace::model::decisions::{self, Opening};

    let (dir, mut db) = crate::test_support::profile_database();
    let root = ProfileRoot(dir.path().to_path_buf());
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES
            ('hidden-project','project','Hidden project','hidden-org'),
            ('hidden-bot','bot','Hidden bot','visible-org');",
    )
    .unwrap();
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"organizations":["hidden-org"],"bots":["hidden-bot"]}}),
    )
    .unwrap();

    let options = workspace::Options::builtin(crate::onboarding::RunnerId::Claude);
    let options = serde_json::to_string(&options).unwrap();
    let fixture = |db: &mut rusqlite::Connection, space: &str| {
        let session_id = crate::test_support::conversation(db, space, space);
        let id = format!("approval-{space}");
        let request = format!("run-{space}");
        workspace::transitions::immediate(db, |tx| {
            decisions::open(
                tx,
                Opening::Card,
                rusqlite::params![
                    id,
                    session_id,
                    request,
                    request,
                    "approval",
                    "Run the operation?",
                    r#"["approve","deny"]"#,
                    options,
                ],
            )
        })
        .unwrap();
        (
            Work {
                session_id,
                request,
            },
            id,
        )
    };
    let (work, id) = fixture(&mut db, "today");
    for space in ["hidden-project", "hidden-bot"] {
        let (hidden, hidden_id) = fixture(&mut db, space);
        assert!(conversation::visible(&root, &db, &hidden).is_err());
        assert!(conversation::decide(&root, &hidden, &hidden_id, "approve".into()).is_err());
        assert!(conversation::decide(&root, &work, &hidden_id, "approve".into()).is_err());
        assert_eq!(
            conversation::pending(&db, &hidden).unwrap().unwrap().id,
            hidden_id
        );
    }

    conversation::visible(&root, &db, &work).unwrap();
    assert_eq!(conversation::pending(&db, &work).unwrap().unwrap().id, id);
    conversation::decide(&root, &work, &id, "approve".into()).unwrap();
    assert!(conversation::pending(&db, &work).unwrap().is_none());
}
