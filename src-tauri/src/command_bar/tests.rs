use super::task::Task;
use super::*;
use crate::language::Language;
use crate::workspace;
use crate::workspace::model::{self, Turn};
use serde_json::json;

pub(super) type Profile = (tempfile::TempDir, ProfileRoot, rusqlite::Connection, String);

pub(super) fn profile() -> Profile {
    let (temp, mut db) = crate::test_support::profile_database();
    let root = ProfileRoot(temp.path().to_path_buf());
    let id = crate::test_support::conversation(&mut db, model::OVERLAY_SPACE, "Overlay fixture");
    (temp, root, db, id)
}

struct Runs {
    profile: Profile,
    options: workspace::Options,
}

impl Runs {
    fn new() -> Self {
        Self {
            profile: profile(),
            options: workspace::Options::builtin(crate::onboarding::RunnerId::Claude),
        }
    }

    fn end(&self, request: &str, outcome: Result<(), &str>) {
        let turn = Turn {
            id: self.profile.3.clone(),
            request: request.into(),
            text: "fixture".into(),
        };
        let ended =
            crate::jobs::with_options(&self.profile.1 .0, &turn, &self.options, false, || {
                outcome.map_err(str::to_owned)
            });
        assert_eq!(ended.is_ok(), outcome.is_ok());
    }

    fn shown(&self, session: &str, request: &str) -> (String, Option<String>) {
        let work = Work {
            session_id: session.into(),
            request: request.into(),
        };
        conversation::run_state(&self.profile.2, &work).unwrap()
    }
}

#[test]
fn command_bar_permits_only_its_commands_on_the_shell_origin() {
    let local = url::Url::parse("tauri://localhost/index.html?bar=1").unwrap();
    let remote = url::Url::parse("https://example.test/index.html?bar=1").unwrap();
    let commands = [
        "command_bar_state",
        "read_language_pack",
        "command_bar_submit",
        "command_bar_decide",
        "command_bar_stop",
        "command_bar_offer",
        "command_bar_dismiss",
        "command_bar_clear",
        "command_bar_pick",
        "command_bar_prefetch",
        "command_bar_fit",
        "command_bar_drag",
        "command_bar_input",
        "command_bar_draft",
        "command_bar_reset",
        "command_bar_set",
        "change_events_active",
        "speech_input_start",
        "speech_input_stop",
        "open_accessibility_settings",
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
    bar.answer(true);
    assert!(bar.is_answering());
    bar.mode = Mode::Hidden;
    assert!(!bar.can_decide("second", now + COOLDOWN * 3));
    bar.observe_decision(None, now);
    assert!(!bar.is_answering());
}

fn capture() -> FrontWindow {
    FrontWindow {
        pid: 7,
        app_name: "Fixture".into(),
        bundle_id: "example.fixture".into(),
        window_title: "한".repeat(161),
        window_id: Some("w-999".into()),
        windows: Vec::new(),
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
        app_name: "티투이".into(),
        ..capture()
    }
    .sanitized()
    .is_none());
    assert!(
        FrontWindow {
            app_name: "System Settings".into(),
            ..capture()
        }
        .sanitized()
        .is_some(),
        "settings the user asks to change are not closed to the overlay"
    );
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
fn prefetched_matches_serve_only_the_text_they_were_found_for() {
    let mut found = prefetch::Prefetch::new();
    let slow = found.begin();
    let fresh = found.begin();
    found.finish(slow, "old".into(), vec![json!({"name":"old"})]);
    assert_eq!(found.take("old"), None, "a superseded lookup is dropped");
    let fresh_again = found.begin();
    assert_ne!(fresh, fresh_again);
    found.finish(
        fresh_again,
        "open notes".into(),
        vec![json!({"name":"notes"})],
    );
    assert_eq!(found.take("other text"), None);
    found.finish(
        fresh_again,
        "open notes".into(),
        vec![json!({"name":"notes"})],
    );
    assert_eq!(
        found.take(" open notes "),
        None,
        "sending ends the lookup it raced"
    );
    let last = found.begin();
    found.finish(last, "open notes".into(), vec![json!({"name":"notes"})]);
    assert_eq!(
        found.take(" open notes "),
        Some(vec![json!({"name":"notes"})])
    );
    assert_eq!(found.take("open notes"), None, "matches are used once");
    let mut options = workspace::Options::builtin(crate::onboarding::RunnerId::Claude);
    options.found_files = vec![json!({"name":"notes"})];
    assert!(serde_json::to_value(options)
        .unwrap()
        .get("foundFiles")
        .is_none());
}

#[test]
fn a_queued_request_gets_its_window_and_matches_back_when_it_starts() {
    let window = capture().sanitized();
    hold(
        "session",
        "next request",
        window.clone(),
        vec![json!({"name":"notes"})],
    );
    assert!(release("session", "another request").is_none());
    assert!(release("other", "next request").is_none());
    let (held, files) = release("session", "next request").unwrap();
    assert_eq!(json!(held), json!(window));
    assert_eq!(files, vec![json!({"name":"notes"})]);
    assert!(release("session", "next request").is_none(), "used once");
}

#[test]
fn a_remembered_request_opens_at_once_and_stays_in_the_conversation() {
    use model::Query;
    use shortcuts::Opened;
    let (_temp, root, db, id) = profile();
    root.write("onboarding", &json!({"language":"ko"})).unwrap();
    let turn = |request: &str, text: &str| Turn {
        id: id.clone(),
        request: request.into(),
        text: text.into(),
    };
    let options = workspace::Options::builtin(crate::onboarding::RunnerId::Claude);
    let calls = std::cell::RefCell::new(Vec::new());
    let opens = |args: &serde_json::Value| {
        calls.borrow_mut().push(args.clone());
        Ok(json!({"ok":true,"opened":args["path"]}))
    };
    let fails = |_: &serde_json::Value| Err("gone".to_owned());

    let unknown = turn("r0", "open notes");
    assert!(!conversation::replay(&root, &unknown, &options, 10, &opens).unwrap());
    assert!(
        calls.borrow().is_empty(),
        "nothing is opened for a request never seen"
    );

    let notes = Opened::Path("/home/fixture/notes.txt".into());
    shortcuts::remember(&db, "open notes", &notes, 10).unwrap();
    let again = turn("r1", " Open  NOTES ");
    assert!(conversation::replay(&root, &again, &options, 20, &opens).unwrap());
    assert_eq!(
        *calls.borrow(),
        [json!({"action":"open","path":"/home/fixture/notes.txt"})]
    );
    let work = Work {
        session_id: id.clone(),
        request: "r1".into(),
    };
    assert_eq!(
        conversation::run_state(&db, &work).unwrap(),
        ("done".into(), Some("바로 열었어요: notes.txt".into()))
    );
    let messages = model::query(
        &db,
        Query::Messages {
            id: id.clone(),
            before: None,
        },
    )
    .unwrap();
    let said: Vec<_> = messages
        .as_array()
        .unwrap()
        .iter()
        .map(|row| (row["role"].as_str().unwrap(), row["text"].as_str().unwrap()))
        .collect();
    assert_eq!(
        said,
        [
            ("user", "Open  NOTES"),
            ("assistant", "바로 열었어요: notes.txt")
        ]
    );
    let listed = shortcuts::list(&db).unwrap();
    assert_eq!(json!(listed)[0]["uses"], 1);
    assert_eq!(json!(listed)[0]["usedAt"], 20);

    let lost = turn("r2", "open notes");
    assert!(!conversation::replay(&root, &lost, &options, 30, &fails).unwrap());
    assert!(
        shortcuts::list(&db).unwrap().is_empty(),
        "a target that no longer opens is forgotten"
    );
}

#[test]
fn a_light_run_hands_the_job_to_the_conversation_model_once() {
    use model::Query;
    let temp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(temp.path().to_path_buf()).unwrap();
    root.write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    root.write(
        "preferences",
        &json!({
            "models":{"claude":"opus"},
            "efforts":{"claude":"high"},
            "tierRunners":{"light":"claude"},
            "tiers":{"light":{"claude":{"model":"haiku","effort":"low"}}},
        }),
    )
    .unwrap();
    let (first, light) = conversation::prepare(&root, None, "설정 바꿔 줘").unwrap();
    assert_eq!(json!(light)["model"], "haiku");
    let mut db = model::database(&root.0).unwrap();
    let signal = "```t2e-escalate\n{\"reason\":\"여러 창을 오가야 해요\"}\n```";

    let handed = model::turn_with_options(&mut db, &first, &light, |_| Ok(signal.into()));
    assert_eq!(handed.unwrap_err(), workspace::USAGE_LIMIT);
    let (next_request, next): (String, String) = db
        .query_row(
            "SELECT f.request,f.options FROM runner_switches s JOIN followups f ON f.request=s.target WHERE s.source=?",
            [&first.request],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    let next: workspace::Options = serde_json::from_str(&next).unwrap();
    let shown = json!(next);
    assert_eq!(
        (
            &shown["runner"],
            &shown["model"],
            &shown["effort"],
            shown.get("tier")
        ),
        (&json!("claude"), &json!("opus"), &json!("high"), None),
        "the same runner continues on the model saved for conversations"
    );
    let said = |db: &rusqlite::Connection| {
        model::query(
            db,
            Query::Messages {
                id: first.id.clone(),
                before: None,
            },
        )
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            format!(
                "{}: {}",
                row["role"].as_str().unwrap(),
                row["text"].as_str().unwrap()
            )
        })
        .collect::<Vec<_>>()
    };
    let after = said(&db);
    assert!(
        after.last().unwrap().starts_with(
            "system: 더 큰 모델(Claude opus)로 넘겨 이어서 해요: 여러 창을 오가야 해요"
        ),
        "{after:?}"
    );
    assert!(
        !after.iter().any(|line| line.contains("t2e-escalate")),
        "the signal is not shown as an answer"
    );

    let continued = Turn {
        id: first.id.clone(),
        request: next_request,
        text: workspace::model::fallback::hand_up_prompt(crate::language::Language::Korean).into(),
    };
    model::turn_with_options(&mut db, &continued, &next, |_| Ok(signal.into())).unwrap();
    let switches: i64 = db
        .query_row(
            "SELECT count(*) FROM runner_switches WHERE thread_id=?",
            [&first.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        switches, 1,
        "the stronger model cannot hand the job on again"
    );

    let (plain, light) = conversation::prepare(&root, None, "그냥 답해 줘").unwrap();
    model::turn_with_options(&mut db, &plain, &light, |_| Ok("열었어요.".into())).unwrap();
    let malformed = [
        "```t2e-escalate\n{}\n```",
        "```t2e-escalate\n{\"reason\":\"x\",\"model\":\"big\"}\n```",
        "먼저 말하고 ```t2e-escalate\n{\"reason\":\"x\"}\n```",
    ];
    for reply in malformed {
        let (turn, light) = conversation::prepare(&root, None, "다시").unwrap();
        model::turn_with_options(&mut db, &turn, &light, |_| Ok(reply.into())).unwrap();
    }
}

#[test]
fn hud_explains_an_interrupted_run_in_the_display_language() {
    for (language, said) in [
        (
            "en",
            "The run was interrupted. Check what was already done.",
        ),
        (
            "ko",
            "실행이 중단됐어요. 이미 처리된 작업이 있는지 확인해 주세요.",
        ),
    ] {
        let runs = Runs::new();
        let (_, root, db, session) = &runs.profile;
        root.write("onboarding", &json!({ "language": language }))
            .unwrap();
        db.execute(
            "INSERT INTO deliveries(request,thread_id,text,state) VALUES('cut-short',?,'fixture','submitted')",
            [session],
        )
        .unwrap();
        runs.end("cut-short", Err("runner went away"));
        assert_eq!(
            runs.shown(session, "cut-short"),
            ("error".into(), Some(said.into()))
        );
    }
}

#[test]
fn hud_explains_an_unfinished_run() {
    let runs = Runs::new();
    runs.end("cut-short", Err("runner went away"));
    let (status, detail) = runs.shown(&runs.profile.3, "cut-short");
    assert_eq!(status, "error");
    assert!(
        detail.is_some_and(|text| !text.is_empty()),
        "an error always says why"
    );
    assert_eq!(
        conversation::unfinished(Language::English),
        "The request did not finish. Send it again."
    );
    assert_eq!(
        conversation::unfinished(Language::Korean),
        "요청을 끝내지 못했어요. 다시 보내 주세요."
    );
}

#[test]
fn a_failed_request_shows_its_own_reason() {
    let runs = Runs::new();
    let (_, root, _, id) = &runs.profile;
    let long = "an explanation that needs several lines ".repeat(12);
    for (request, reason) in [("first", "offline: no connection"), ("second", &long)] {
        let turn = Turn {
            id: id.clone(),
            request: request.into(),
            text: "fixture".into(),
        };
        crate::jobs::with_options(&root.0, &turn, &runs.options, false, || {
            let mut db = model::database(&root.0)?;
            model::turn_with_options(&mut db, &turn, &runs.options, |_| Err(reason.into()))
        })
        .unwrap_err();
        assert_eq!(
            runs.shown(id, request),
            ("error".into(), Some(reason.into()))
        );
    }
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
    let runs = Runs::new();
    runs.end("hud-run", Ok(()));
    assert_eq!(runs.shown(&runs.profile.3, "hud-run").0, "done");
    assert_eq!(runs.shown("other-thread", "hud-run").0, "running");
}

#[test]
fn hud_follows_a_runner_switch_to_the_continued_job() {
    let runs = Runs::new();
    let (_, _, db, id) = &runs.profile;
    runs.end("limited", Err("limit"));
    db.execute(
        "INSERT INTO runner_switches(source,target,thread_id,root) VALUES('limited','continued',?1,'limited')",
        [id],
    )
    .unwrap();
    assert_eq!(runs.shown(id, "limited").0, "running");
    runs.end("continued", Ok(()));
    assert_eq!(runs.shown(id, "limited").0, "done");
}

fn answered_card() -> Card {
    Card {
        id: "card".into(),
        since: Instant::now(),
        is_answering: true,
    }
}

#[test]
fn a_follow_up_can_be_sent_after_the_panel_lost_focus() {
    use super::commands::can_submit;
    for mode in [Mode::Input, Mode::Hud, Mode::Done, Mode::Error] {
        let bar = Current {
            mode,
            ..Default::default()
        };
        assert!(can_submit(&bar), "{mode:?}");
    }
    for mode in [Mode::Hidden, Mode::Approval] {
        let bar = Current {
            mode,
            ..Default::default()
        };
        assert!(!can_submit(&bar), "{mode:?}");
    }
    let busy = Current {
        mode: Mode::Hud,
        task: Task::Sending { shown: None },
        ..Default::default()
    };
    assert!(!can_submit(&busy));
    let answering = Current {
        mode: Mode::Input,
        card: Some(answered_card()),
        ..Default::default()
    };
    assert!(!can_submit(&answering));
}

#[test]
fn the_panel_stays_until_it_is_closed() {
    let mut idle = Current {
        mode: Mode::Input,
        ..Default::default()
    };
    idle.rest();
    assert_eq!(idle.mode, Mode::Hud);
    let mut answering = Current {
        mode: Mode::Input,
        card: Some(answered_card()),
        ..Default::default()
    };
    answering.rest();
    assert_eq!(answering.mode, Mode::Hud);
    assert!(!answering.is_answering());
    let mut hidden = Current::default();
    hidden.rest();
    assert_eq!(hidden.mode, Mode::Hidden);
    for mode in [Mode::Hud, Mode::Done] {
        assert_eq!(mode.after(Some("done"), false, false), Mode::Done);
    }
    assert_eq!(Mode::Input.after(Some("done"), false, false), Mode::Input);
    assert_eq!(Mode::Hud.after(None, false, false), Mode::Hud);
    assert_eq!(Mode::Hud.after(Some("error"), false, false), Mode::Error);
    assert_eq!(
        Mode::Hud.after(Some("running"), true, false),
        Mode::Approval
    );
}

#[test]
fn finishing_or_asking_never_takes_the_field_away_from_typing() {
    for (status, deciding, failed) in [
        (Some("done"), false, false),
        (Some("error"), false, false),
        (Some("waiting"), true, false),
        (None, false, true),
    ] {
        assert_eq!(Mode::Input.after(status, deciding, failed), Mode::Input);
    }
    assert_eq!(Mode::Input.or_rest(Mode::Done), Mode::Input);
    assert_eq!(Mode::Hud.or_rest(Mode::Done), Mode::Done);
    assert_eq!(Mode::Hidden.or_rest(Mode::Done), Mode::Hidden);

    let now = Instant::now();
    let mut typing = Current {
        mode: Mode::Input,
        ..Default::default()
    };
    typing.card = Some(Card {
        since: now,
        ..answered_card()
    });
    assert!(typing.can_decide("card", now + COOLDOWN));
}

#[test]
fn keys_come_back_only_when_an_app_action_took_them_from_a_draft() {
    let bar = |mode, drafting| Current {
        mode,
        drafting,
        ..Default::default()
    };
    assert!(bar(Mode::Input, true).keeps_keys(false, true));
    assert!(!bar(Mode::Input, true).keeps_keys(true, true));
    assert!(!bar(Mode::Input, true).keeps_keys(false, false));
    assert!(!bar(Mode::Input, false).keeps_keys(false, true));
    assert!(!bar(Mode::Hud, true).keeps_keys(false, true));
}

fn shown(id: i64, app: &str, bundle: &str, title: &str) -> windows::Visible {
    windows::Visible {
        id,
        pid: 1,
        app_name: app.into(),
        bundle_id: bundle.into(),
        window_title: title.into(),
        x: 0.0,
        y: 0.0,
        width: 400.0,
        height: 300.0,
    }
}

fn picked(app: &str, bundle: &str, title: &str) -> WindowRef {
    WindowRef {
        app_name: app.into(),
        bundle_id: bundle.into(),
        window_title: title.into(),
    }
}

#[test]
fn attached_windows_follow_the_remembered_choice() {
    let visible = windows::allowed(vec![
        shown(1, "Files", "example.files", "Downloads"),
        shown(2, "Files", "example.files", "Documents"),
        shown(3, "Notes", "example.notes", "Groceries\u{7}"),
        shown(4, "Passwords", "com.apple.Passwords", "Vault"),
        shown(5, "Browser", "example.browser", "A new tab title"),
    ]);
    assert_eq!(
        visible.iter().map(|w| w.id).collect::<Vec<_>>(),
        [1, 2, 3, 5]
    );
    assert_eq!(visible[2].window_title, "Groceries");
    let titles = |picked: &[WindowRef]| -> Vec<String> {
        windows::attached(&visible, picked)
            .into_iter()
            .map(|w| w.window_title)
            .collect()
    };
    assert_eq!(titles(&[]).len(), 4);
    let choice = [
        picked("Files", "example.files", "Documents"),
        picked("Browser", "example.browser", "An older tab title"),
    ];
    assert_eq!(titles(&choice), ["Documents", "A new tab title"]);
    let closed = [picked("Files", "example.files", "Trash")];
    assert_eq!(windows::chosen(&visible, &closed), Vec::<i64>::new());
    assert_eq!(titles(&closed).len(), 4);
    let stale: Settings = serde_json::from_value(json!({"enabled": true})).unwrap();
    assert!(stale.windows.is_empty());
}

#[test]
fn clearing_a_record_keeps_the_panel_and_the_session() {
    let work = Work {
        session_id: "session".into(),
        request: "run".into(),
    };
    let mut bar = Current {
        mode: Mode::Done,
        task: Task::Failed {
            work: Some(work),
            reason: "실패".into(),
        },
        session_id: Some("session".into()),
        last_reply: Some("열었어요".into()),
        ..Default::default()
    };
    bar.clear();
    assert_eq!(bar.mode, Mode::Hud);
    assert!(bar.task == Task::Idle && bar.last_reply.is_none());
    assert_eq!(bar.session_id.as_deref(), Some("session"));
    let mut typing = Current {
        mode: Mode::Input,
        last_reply: Some("열었어요".into()),
        ..Default::default()
    };
    typing.clear();
    assert_eq!(typing.mode, Mode::Input);
    assert!(typing.last_reply.is_none());
}

#[test]
fn a_session_runs_on_the_light_row_and_keeps_the_runner_that_took_over() {
    use crate::onboarding::RunnerId::{Claude, Codex};
    let temp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(temp.path().to_path_buf()).unwrap();
    root.write("onboarding", &json!({"runner": "gemini"}))
        .unwrap();
    root.write(
        "preferences",
        &json!({
            "models":{"claude":"big"},
            "tierRunners":{"light":"claude","lead":"gemini"},
            "tiers":{"light":{"claude":{"model":"haiku","effort":"low"},"codex":{"model":"gpt-6-luna","effort":"low"}}},
        }),
    )
    .unwrap();
    let (first, options) = conversation::prepare(&root, None, "열어 줘").unwrap();
    let chosen = json!(options);
    assert_eq!(
        (
            &chosen["runner"],
            &chosen["tier"],
            &chosen["model"],
            &chosen["effort"]
        ),
        (
            &json!("claude"),
            &json!("light"),
            &json!("haiku"),
            &json!("low")
        ),
        "neither the first-setup AI nor the big default model decides the overlay"
    );
    let db = workspace::model::database(&root.0).unwrap();
    db.execute(
        "INSERT INTO runner_returns(thread_id,origin,profile,settings,target,reset,since)
         SELECT ?1,'limited',id,?2,'codex',NULL,unixepoch() FROM runner_profiles WHERE runner='claude' AND is_active=1",
        rusqlite::params![first.id, serde_json::to_string(&options).unwrap()],
    )
    .unwrap();
    let next = |session: Option<&str>| conversation::prepare(&root, session, "이어서").unwrap().1;
    let continued = next(Some(&first.id));
    assert_eq!(continued.runner, Codex);
    assert_eq!(
        json!(continued)["model"],
        "gpt-6-luna",
        "the runner that took over stays on the light row"
    );
    assert_eq!(next(None).runner, Claude);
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
    use model::{decisions, Query};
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
        assert!(agent.preface.contains("THE REQUEST IS THE APPROVAL"));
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
    assert!(crate::desktop_pet::target(&root, &first.id).is_err());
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

#[test]
fn settings_changed_at_the_same_time_all_stay() {
    let temp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(temp.path().to_path_buf()).unwrap();
    std::thread::scope(|scope| {
        for number in 0..8 {
            let root = &root;
            scope.spawn(move || {
                manage::update(root, |settings| {
                    settings
                        .windows
                        .push(picked("Files", "example.files", &number.to_string()));
                })
                .unwrap();
            });
        }
    });
    assert_eq!(settings(&root).unwrap().windows.len(), 8);
}

#[test]
fn overlay_request_errors_follow_the_display_language() {
    let (_temp, root, db, id) = profile();
    let work = Work {
        session_id: id.clone(),
        request: "none".into(),
    };
    let errors = |root: &ProfileRoot| {
        [
            conversation::prepare(root, None, "   ")
                .map(|_| ())
                .unwrap_err(),
            conversation::visible(&db, "missing").unwrap_err(),
            conversation::decide(root, &work, "missing", "approve".into()).unwrap_err(),
        ]
    };
    assert_eq!(
        errors(&root),
        [
            "Check the request you want to send.",
            "Couldn't find the Tii Overlay session.",
            "This isn't the decision being shown now.",
        ]
    );
    root.write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    assert_eq!(
        errors(&root),
        [
            "보낼 요청을 확인해 주세요.",
            "티이 오버레이 세션을 찾지 못했어요.",
            "현재 표시 중인 결정이 아니에요.",
        ]
    );
}
