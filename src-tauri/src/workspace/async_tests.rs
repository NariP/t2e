use super::*;
use std::sync::{mpsc, Mutex};
use tauri::{
    test::{mock_builder, mock_context, noop_assets, MockRuntime},
    Manager,
};

struct Runner {
    entered: mpsc::Sender<String>,
    resume: Mutex<mpsc::Receiver<()>>,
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
            .map_err(|e| e.to_string())?;
        Ok(format!("Handled {}", turn.text))
    }
    fn wake(_: &tauri::AppHandle<Self>, _: &Path) {}
}
#[tokio::test]
async fn p71_commands_acknowledge_start_then_drain_in_order_without_overlapping() {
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
            },
        )
        .unwrap();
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
    release.send(()).unwrap();
    assert_eq!(events.recv_timeout(limit).unwrap(), "second");
    queue(&mut db, "third");
    for _ in 0..2 {
        tokio::time::timeout(limit, drain()).await.unwrap().unwrap();
    }
    assert!(events.try_recv().is_err());
    release.send(()).unwrap();
    assert_eq!(events.recv_timeout(limit).unwrap(), "third");
    release.send(()).unwrap();
    let until = Instant::now() + limit;
    while !model::followups::list(&db, &thread)
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty()
    {
        assert!(Instant::now() < until);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    queue(&mut db, "fourth");
    tokio::time::timeout(limit, drain())
        .await
        .expect("standalone drain must acknowledge before the model returns")
        .unwrap();
    assert_eq!(events.recv_timeout(limit).unwrap(), "fourth");
    release.send(()).unwrap();
    let until = Instant::now() + limit;
    while !model::followups::list(&db, &thread)
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty()
    {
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
        4
    );
    assert!(events.try_recv().is_err());
}
