use super::*;
use std::sync::{mpsc, Mutex};
use tauri::{
    test::{mock_builder, mock_context, noop_assets, MockRuntime},
    Manager,
};

struct Runner {
    entered: mpsc::Sender<String>,
    resume: Mutex<mpsc::Receiver<Result<(), String>>>,
}
impl TurnRuntime for MockRuntime {
    fn enabled() -> bool {
        true
    }
    fn execute_turn(
        app: &tauri::AppHandle<Self>,
        _: &Path,
        _: RunContext,
        _: Options,
        turn: &Turn,
    ) -> Result<String, String> {
        let runner = app.state::<Runner>();
        runner.entered.send(turn.text.clone()).unwrap();
        runner
            .resume
            .lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(8))
            .map_err(|e| e.to_string())??;
        Ok(format!("Handled {}", turn.text))
    }
    fn wake(_: &tauri::AppHandle<Self>, _: &Path) {}
}
#[tokio::test]
async fn p71_commands_acknowledge_start_then_drain_in_order_without_overlapping() {
    verify_command_queue(false).await;
}

#[tokio::test]
async fn an_interrupted_run_drains_waiting_messages_without_reopening_or_replay() {
    verify_command_queue(true).await;
}

async fn verify_command_queue(interrupted: bool) {
    let home = tempfile::tempdir().unwrap();
    let mut db = database(home.path()).unwrap();
    let thread = model::new_thread(&db, "today", "Today").unwrap();
    let (entered, events) = mpsc::channel();
    let (release, resume) = mpsc::channel();
    let app = mock_builder()
        .manage(ProfileRoot(home.path().into()))
        .manage(Runner {
            entered,
            resume: Mutex::new(resume),
        })
        .build(mock_context(noop_assets()))
        .unwrap();
    let start = |text: &str| {
        let options =
            serde_json::from_value(serde_json::json!({"runner":"codex","model":"fake"})).unwrap();
        model::fallback::workspace_run(
            app.handle().clone(),
            app.state(),
            Turn {
                id: thread.clone(),
                request: uuid::Uuid::new_v4().to_string(),
                text: text.into(),
            },
            options,
            None,
        )
    };
    let drain = || workspace_drain(app.handle().clone(), app.state(), thread.clone());
    let queue = |db: &mut rusqlite::Connection, text: &str| {
        model::mutate(
            db,
            Mutation::QueueSubmission {
                thread: thread.clone(),
                text: text.into(),
                request: uuid::Uuid::new_v4().to_string(),
                first: false,
                provider: None,
                manual_runner: false,
                attachments: vec![],
                skills: vec![],
            },
        )
        .unwrap();
    };
    let unfinished = |db: &rusqlite::Connection| {
        db.query_row("SELECT count(*) FROM followups", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let limit = Duration::from_secs(3);
    assert!(start(" ").await.is_err());
    let bad =
        serde_json::from_value(serde_json::json!({"runner":"codex","model":"bad model"})).unwrap();
    assert!(workspace_run(
        app.handle().clone(),
        app.state(),
        Turn {
            id: thread.clone(),
            request: "invalid".into(),
            text: "bad input".into()
        },
        bad
    )
    .await
    .is_err());
    assert!(workspace_drain(
        app.handle().clone(),
        app.state(),
        uuid::Uuid::new_v4().simple().to_string()
    )
    .await
    .is_err());
    tokio::time::timeout(limit, start("first"))
        .await
        .expect("start must not await completion")
        .unwrap();
    assert_eq!(events.recv_timeout(limit).unwrap(), "first");
    assert!(start("collision").await.is_err());
    queue(&mut db, "second");
    let first = if interrupted {
        Err(crate::jobs::interruption::REASON.into())
    } else {
        Ok(())
    };
    release.send(first).unwrap();
    assert_eq!(events.recv_timeout(limit).unwrap(), "second");
    queue(&mut db, "third");
    for _ in 0..2 {
        tokio::time::timeout(limit, drain()).await.unwrap().unwrap();
    }
    assert!(events.try_recv().is_err());
    release.send(Ok(())).unwrap();
    assert_eq!(events.recv_timeout(limit).unwrap(), "third");
    release.send(Ok(())).unwrap();
    let until = Instant::now() + limit;
    while unfinished(&db) > 0 {
        assert!(Instant::now() < until);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    queue(&mut db, "fourth");
    tokio::time::timeout(limit, drain())
        .await
        .expect("standalone drain must acknowledge before the model returns")
        .unwrap();
    assert_eq!(events.recv_timeout(limit).unwrap(), "fourth");
    release.send(Ok(())).unwrap();
    let until = Instant::now() + limit;
    while unfinished(&db) > 0 {
        assert!(Instant::now() < until);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM deliveries WHERE state='done'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        if interrupted { 3 } else { 4 }
    );
    if interrupted {
        let count: i64 = db.query_row(
            "SELECT count(*) FROM deliveries d JOIN run_jobs j ON d.request=j.id WHERE d.text='first' AND d.state='uncertain' AND j.state='uncertain'",
            [],
            |r| r.get(0),
        ).unwrap();
        assert_eq!(count, 1);
    }
    assert!(events.try_recv().is_err());
}

#[test]
fn s6_sending_one_message_keeps_the_connection_open_budget() {
    let home = tempfile::tempdir().unwrap();
    let db = database(home.path()).unwrap();
    let thread = model::new_thread(&db, "today", "Synthetic").unwrap();
    let (entered, events) = mpsc::channel();
    let (release, resume) = mpsc::channel();
    let app = mock_builder()
        .manage(ProfileRoot(home.path().into()))
        .manage(Runner {
            entered,
            resume: Mutex::new(resume),
        })
        .build(mock_context(noop_assets()))
        .unwrap();
    release.send(Ok(())).unwrap();
    let request = Turn {
        id: thread,
        request: "connection-contract".into(),
        text: "Synthetic message".into(),
    };
    let opens = crate::sqlite::count_opens(|| {
        run_locally(
            app.handle(),
            home.path(),
            &request,
            Options::builtin(crate::onboarding::RunnerId::Codex),
            false,
        )
        .unwrap()
    });
    assert_eq!(
        events.recv_timeout(Duration::from_secs(1)).unwrap(),
        request.text
    );
    println!("Opened {opens} SQLite connections while sending one message");
    assert!((1..=2).contains(&opens));
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM messages WHERE thread_id=?",
            [&request.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 2);
}

#[tokio::test]
async fn a_task_started_from_a_screen_runs_in_its_own_folder_unless_a_tier_was_chosen() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    crate::organizations::project_git::tests::repository(source.path());
    let db = database(home.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Project','one',?)",
        [source.path().to_str().unwrap()],
    )
    .unwrap();
    let parent = model::new_thread(&db, "today", "Today").unwrap();
    let (entered, events) = mpsc::channel();
    let (release, resume) = mpsc::channel();
    let app = mock_builder()
        .manage(ProfileRoot(home.path().into()))
        .manage(Runner {
            entered,
            resume: Mutex::new(resume),
        })
        .build(mock_context(noop_assets()))
        .unwrap();
    let limit = Duration::from_secs(5);
    let trees = home.path().join("worktrees");
    for (request, tier, isolated) in [("screen", None, true), ("tool", Some("review"), false)] {
        let task = model::delegation::create(&db, &parent, "p", "Change", request).unwrap();
        let child = task["id"].as_str().unwrap().to_owned();
        let mut options = serde_json::json!({"runner":"codex","model":"fake"});
        if let Some(tier) = tier {
            options["tier"] = serde_json::json!(tier);
        }
        release.send(Ok(())).unwrap();
        workspace_run(
            app.handle().clone(),
            app.state(),
            Turn {
                id: child.clone(),
                request: request.into(),
                text: "Change".into(),
            },
            serde_json::from_value(options).unwrap(),
        )
        .await
        .unwrap();
        let sent = events.recv_timeout(limit).unwrap();
        assert_eq!(
            sent.contains(&format!("bot/{}", &child[..8])),
            isolated,
            "{request}: {sent}"
        );
        assert_eq!(trees.join(&child).exists(), isolated, "{request}");
    }
}
