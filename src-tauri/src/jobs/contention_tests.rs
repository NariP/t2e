use super::*;
use crate::workspace::model::{self, Mutation, Query};
use rusqlite::{Connection, TransactionBehavior};
use std::{
    cell::{Cell, RefCell},
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
};
use tempfile::tempdir;

fn conversation(db: &mut Connection) -> Turn {
    let thread = model::mutate(
        db,
        Mutation::NewThread {
            space: "today".into(),
            title: "Fixture".into(),
        },
    )
    .unwrap();
    Turn {
        id: thread["id"].as_str().unwrap().into(),
        request: "busy-request".into(),
        text: "input".into(),
    }
}

#[test]
fn peer_writer() {
    let Some(hold) = std::env::var_os("T2E_TEST_PEER_WRITER") else {
        return;
    };
    let path = std::env::current_dir().unwrap();
    assert!(path.starts_with(std::env::temp_dir().canonicalize().unwrap()));
    let mut db = Connection::open_with_flags(
        path.join("workspace.sqlite3"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
    )
    .unwrap();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    tx.execute(
        "UPDATE threads SET title='changed' WHERE title='Fixture'",
        [],
    )
    .unwrap();
    println!("writer acquired");
    std::io::stdout().flush().unwrap();
    if hold == "hold" {
        let mut until_the_test_lets_go = String::new();
        std::io::stdin()
            .read_line(&mut until_the_test_lets_go)
            .unwrap();
    }
    tx.commit().unwrap();
}

thread_local! {
    static HELD_WRITER: RefCell<Option<Writer>> = const { RefCell::new(None) };
    static WAITS_THE_WRITER_OUTLASTS: Cell<usize> = const { Cell::new(0) };
}
const ONE_WAIT: usize = 1;
const BOTH_WAITS_OF_AN_ORDINARY_SAVE: usize = 2;

fn a_wait_runs_out_until_the_writer_leaves(_: i32) -> bool {
    let outlasted = WAITS_THE_WRITER_OUTLASTS.get();
    if outlasted > 0 {
        WAITS_THE_WRITER_OUTLASTS.set(outlasted - 1);
        return false;
    }
    match HELD_WRITER.take() {
        Some(writer) => {
            writer.finish();
            true
        }
        None => false,
    }
}

fn profile_whose_saves_meet_a_held_writer(root: &Path) -> Connection {
    model::BUSY_WAIT_IN_THIS_TEST.set(Some(a_wait_runs_out_until_the_writer_leaves));
    database(root).unwrap()
}

fn the_writer_left() -> bool {
    HELD_WRITER.with_borrow(Option::is_none)
}

struct Writer(Child);
impl Writer {
    fn start(root: &Path, hold: bool) -> Self {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args([
            "--exact",
            "jobs::contention_tests::peer_writer",
            "--nocapture",
        ])
        .current_dir(root)
        .env("T2E_TEST_PEER_WRITER", if hold { "hold" } else { "commit" })
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
        let mut writer = Self(cmd.spawn().unwrap());
        assert!(BufReader::new(writer.0.stdout.as_mut().unwrap())
            .lines()
            .any(|line| line.unwrap().contains("writer acquired")));
        writer
    }
    fn hold_through(root: &Path, waits: usize) {
        assert!(the_writer_left(), "one held writer at a time");
        WAITS_THE_WRITER_OUTLASTS.set(waits);
        HELD_WRITER.set(Some(Self::start(root, true)));
    }
    fn finish(mut self) {
        drop(self.0.stdin.take());
        assert!(self.0.wait().unwrap().success());
    }
}
impl Drop for Writer {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn completed_once(lock_answer: bool) {
    let root = tempdir().unwrap();
    let mut db = profile_whose_saves_meet_a_held_writer(root.path());
    let turn = conversation(&mut db);
    let options = serde_json::from_value(
        json!({"runner":crate::onboarding::RunnerId::Codex,"model":"fixture","effort":"low"}),
    )
    .unwrap();
    let mut calls = 0;
    let result = with_options(root.path(), &turn, &options, false, || {
        model::turn_with_options(&mut db, &turn, &options, |_| {
            calls += 1;
            if lock_answer {
                Writer::hold_through(root.path(), ONE_WAIT);
            }
            Ok("answer".into())
        })?;
        if !lock_answer {
            Writer::hold_through(root.path(), ONE_WAIT);
        }
        Ok(())
    });
    assert!(the_writer_left(), "a save met the writer");
    result.unwrap();
    with_options(root.path(), &turn, &options, false, || panic!("replayed")).unwrap();
    assert_eq!(calls, 1);
    assert_eq!(list(&db).unwrap()["jobs"][0]["state"], "succeeded");
    let status: String = db
        .query_row(
            "SELECT state FROM deliveries WHERE request=?",
            [&turn.request],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(status, "done");
    let messages: Vec<(String, String)> = db
        .prepare("SELECT role,body FROM messages WHERE thread_id=? ORDER BY id")
        .unwrap()
        .query_map([&turn.id], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(
        messages,
        [
            ("user".into(), "input".into()),
            ("assistant".into(), "answer".into())
        ]
    );
}

#[test]
fn answer_survives_a_writer_that_outlasts_one_wait() {
    completed_once(true)
}
#[test]
fn job_state_survives_a_writer_that_outlasts_one_wait() {
    completed_once(false)
}

#[test]
fn stale_read_cannot_be_upgraded_after_peer_commit() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let turn = conversation(&mut db);
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Deferred)
        .unwrap();
    assert_eq!(
        tx.query_row("SELECT title FROM threads WHERE id=?", [&turn.id], |r| {
            r.get::<_, String>(0)
        })
        .unwrap(),
        "Fixture"
    );
    Writer::start(root.path(), false).finish();
    let e = tx
        .execute("UPDATE threads SET title='stale' WHERE id=?", [&turn.id])
        .unwrap_err();
    assert_eq!(
        e.sqlite_error().unwrap().extended_code,
        rusqlite::ffi::SQLITE_BUSY_SNAPSHOT
    );
}

#[test]
fn readers_do_not_need_the_writer_even_before_first_observation() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let turn = conversation(&mut db);
    db.busy_timeout(Duration::ZERO).unwrap();
    let mut peer = database(root.path()).unwrap();
    let _lock = peer
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    model::query(&db, Query::RendererIndex).unwrap();
    model::feed::page(&db, &turn.id, None, None, None).unwrap();
    for action in ["proposals", "rank"] {
        let data = crate::skill_improvement::handle(
            &db,
            "org",
            "today",
            &turn.id,
            &json!({"action":action}),
        )
        .unwrap();
        assert_eq!(data, json!({"proposals":[]}));
    }
}

#[test]
fn exhausted_answer_lock_reports_what_to_check_without_replay() {
    let reason = exhausted_answer_lock("ko");
    assert!(
        reason.contains("답") && reason.contains("저장") && reason.contains("확인"),
        "{reason}"
    );
    assert!(!reason.contains("database is locked"));
    assert_eq!(
        exhausted_answer_lock("en"),
        "Another task was saving, so the chat reply and its result couldn't be saved. Check the chat and task history in a moment. Don't send work that already ran again."
    );
}

fn exhausted_answer_lock(language: &str) -> String {
    let root = tempdir().unwrap();
    crate::profile::ProfileRoot(root.path().to_owned())
        .write("onboarding", &json!({ "language": language }))
        .unwrap();
    let mut db = database(root.path()).unwrap();
    let turn = conversation(&mut db);
    db.busy_timeout(Duration::ZERO).unwrap();
    model::INTERRUPTED_SAVE_WAIT_IN_THIS_TEST.set(Duration::ZERO);
    let mut peer = database(root.path()).unwrap();
    let mut lock = None;
    let reason = model::turn(&mut db, &turn, |_| {
        lock = Some(
            peer.transaction_with_behavior(TransactionBehavior::Immediate)
                .unwrap(),
        );
        Ok("answer".into())
    })
    .unwrap_err();
    drop(lock);
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM messages WHERE role='assistant'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    reason
}

#[test]
fn bridge_completion_survives_writer_after_last_chunk() {
    use crate::workspace::bridge;
    let root = tempdir().unwrap();
    let mut db = profile_whose_saves_meet_a_held_writer(root.path());
    let turn = conversation(&mut db);
    let options = serde_json::from_value(
        json!({"runner":crate::onboarding::RunnerId::Codex,"model":"fixture","effort":"low"}),
    )
    .unwrap();
    let mut held = false;
    let result = model::turn_with_options(&mut db, &turn, &options, |ctx| {
        let mut cmd = Command::new("/bin/sh");
        cmd.env_clear().args([
            "-c",
            r#"read -r start
printf '%s\n' '{"type":"result","text":"complete"}' '{"type":"done","status":"completed"}'"#,
        ]);
        let req = bridge::Request {
            root: root.path(),
            thread: &turn.id,
            request: &turn.request,
            runner: options.runner,
            model: "fixture",
            effort: None,
            cwd: root.path(),
            agent: ctx.agent.as_ref().unwrap(),
            attachments: vec![],
            options: &options,
            notify: &|_| {},
        };
        let finished = bridge::run(cmd, &req, |_, text| {
            assert_eq!(text, "complete");
            assert!(!held);
            held = true;
            Writer::hold_through(root.path(), ONE_WAIT);
        })?;
        Ok(finished.reply)
    });
    assert!(held && the_writer_left(), "a save met the writer");
    result.unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM run_outcomes WHERE request=?",
            [&turn.request],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM messages WHERE role='assistant' AND body='complete'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
}

#[test]
fn worktree_check_does_not_wait_for_workspace_writer() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let turn = conversation(&mut db);
    crate::organizations::project_git::worktree_state(&db, &turn.id, "active").unwrap();
    db.busy_timeout(Duration::ZERO).unwrap();
    let mut peer = database(root.path()).unwrap();
    let _lock = peer
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let reason = model::turn(&mut db, &turn, |_| panic!("invalid worktree")).unwrap_err();
    assert_eq!(reason, "Project unavailable.");
}

#[test]
fn bot_inspection_does_not_contend_with_a_writer() {
    use crate::today::bots::{self, Action};
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org) VALUES('b','bot','Fixture','org')",
        [],
    )
    .unwrap();
    db.busy_timeout(Duration::ZERO).unwrap();
    let mut peer = database(root.path()).unwrap();
    let _lock = peer
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    for action in [
        Action::Details { bot: "b".into() },
        Action::RendererSettings {
            bot: "b".into(),
            op: "get".into(),
            revision: None,
            patch: None,
        },
        Action::Proposals { dismissed: false },
        Action::DismissedCreations,
    ] {
        bots::control(&mut db, "org", action, &[]).unwrap();
    }
}

#[test]
fn briefing_survives_another_process_saving() {
    use crate::today::dialogue;
    let root = tempdir().unwrap();
    let mut db = profile_whose_saves_meet_a_held_writer(root.path());
    let thread = model::new_thread(&db, "today", "Fixture").unwrap();
    let req = dialogue::Request {
        thread,
        request: "brief".into(),
        text: "/briefing".into(),
        organization: "org".into(),
        language: "ko".into(),
        kind: dialogue::Kind::Briefing,
    };
    let mut held = false;
    let result = dialogue::respond(&mut db, &req, &[], |_| {
        assert!(!held);
        held = true;
        Writer::hold_through(root.path(), ONE_WAIT);
        Ok("summary".into())
    });
    assert!(held && the_writer_left(), "a save met the writer");
    result.unwrap();
    dialogue::respond(&mut db, &req, &[], |_| panic!("duplicate briefing")).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM messages WHERE role='assistant' AND body LIKE '%summary%'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
}

#[test]
fn interrupted_saves_do_not_block_the_next_message_or_replay_the_first() {
    let root = tempdir().unwrap();
    let mut db = profile_whose_saves_meet_a_held_writer(root.path());
    let mut turn = conversation(&mut db);
    turn.request = "interrupted-save".into();
    let opts: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"codex","model":"fixture"})).unwrap();
    let result = with_options(root.path(), &turn, &opts, false, || {
        model::turn_with_options(&mut db, &turn, &opts, |_| {
            model::followups::add(&database(root.path())?, &turn.id, "queued", opts.clone())?;
            Writer::hold_through(root.path(), BOTH_WAITS_OF_AN_ORDINARY_SAVE);
            Ok("already executed".into())
        })
    });
    assert!(result.is_err());
    assert!(the_writer_left(), "the interrupted save met the writer");
    let (job,state):(String,String)=db.query_row("SELECT j.state,d.state FROM run_jobs j JOIN deliveries d ON j.id=d.request WHERE j.id=?",[&turn.request],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(
        (job, state),
        ("uncertain".to_owned(), "uncertain".to_owned())
    );
    let answers:i64=db.query_row("SELECT count(*) FROM messages WHERE thread_id=? AND role='assistant' AND body='already executed'",[&turn.id],|r|r.get(0)).unwrap();
    assert_eq!(answers, 1);
    let mut ran = vec![];
    model::followups::drain(
        &mut db,
        &turn.id,
        |db, next, options| {
            model::turn_with_options(db, next, &options, |_| {
                ran.push(next.text.clone());
                Ok("next answer".into())
            })
        },
        || {},
    )
    .unwrap();
    assert_eq!(ran, ["queued"]);
    assert!(with_options(root.path(), &turn, &opts, false, || panic!("replayed")).is_err());
}

#[test]
fn feature_writers_wait_across_runners_and_readers_do_not() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let owner = conversation(&mut db).id;
    let next = conversation(&mut db).id;
    let reader = conversation(&mut db).id;
    crate::organizations::project_git::worktree_state(&db, &owner, "active").unwrap();
    for (thread, key, runner, writes) in [
        (&owner, "writer-one", crate::onboarding::RunnerId::Claude, 1),
        (&next, "writer-two", crate::onboarding::RunnerId::Codex, 1),
        (&reader, "observer", crate::onboarding::RunnerId::Codex, 0),
    ] {
        db.execute(
            "UPDATE threads SET feature_id=?1,writes_feature=?2 WHERE id=?3",
            rusqlite::params![owner, writes, thread],
        )
        .unwrap();
        super::core::enroll(
            &mut db,
            &Turn {
                id: thread.clone(),
                request: key.into(),
                text: "Task".into(),
            },
            runner,
            true,
            100,
        )
        .unwrap();
    }
    assert!(super::core::admit(&mut db, "writer-one", 100)
        .unwrap()
        .is_some());
    super::core::awaiting_user("writer-one", true);
    let blocked = super::core::admit(&mut db, "writer-two", 101).unwrap();
    assert_eq!(
        super::core::waiting_for_feature(&db, &next)
            .unwrap()
            .unwrap()["awaitingApproval"],
        true
    );
    super::core::awaiting_user("writer-one", false);
    assert!(blocked.is_none(), "an approval still holds the feature");
    assert!(super::core::admit(&mut db, "observer", 101)
        .unwrap()
        .is_some());
    db.execute("DELETE FROM run_jobs WHERE id='writer-one'", [])
        .unwrap();
    assert!(super::core::admit(&mut db, "writer-two", 102)
        .unwrap()
        .is_some());
}

#[test]
fn only_a_queued_writer_is_reported_as_waiting_and_an_approval_wait_refreshes_the_summary() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let owner = conversation(&mut db).id;
    let next = conversation(&mut db).id;
    let finished = conversation(&mut db).id;
    crate::organizations::project_git::worktree_state(&db, &owner, "active").unwrap();
    for thread in [&owner, &next, &finished] {
        db.execute(
            "UPDATE threads SET feature_id=?1,writes_feature=1 WHERE id=?2",
            rusqlite::params![owner, thread],
        )
        .unwrap();
    }
    for (thread, key, runner) in [
        (&owner, "solo-writer", crate::onboarding::RunnerId::Claude),
        (&next, "solo-next", crate::onboarding::RunnerId::Codex),
    ] {
        super::core::enroll(
            &mut db,
            &Turn {
                id: thread.clone(),
                request: key.into(),
                text: "Task".into(),
            },
            runner,
            true,
            100,
        )
        .unwrap();
    }
    assert!(super::core::admit(&mut db, "solo-writer", 100)
        .unwrap()
        .is_some());
    assert!(super::core::admit(&mut db, "solo-next", 101)
        .unwrap()
        .is_none());
    let waits = super::core::feature_waits(&db).unwrap();
    assert_eq!(waits.keys().collect::<Vec<_>>(), [&next]);
    assert_eq!(waits[&next]["awaitingApproval"], false);
    let first = crate::workspace::renderer_summary(root.path(), None).unwrap();
    let revision = first["revision"].as_str().unwrap().to_owned();
    let unchanged = crate::workspace::renderer_summary(root.path(), Some(&revision)).unwrap();
    assert_eq!(unchanged, serde_json::json!({"revision":revision}));
    let before = super::core::waiting_generation();
    super::core::awaiting_user("solo-writer", true);
    assert!(super::core::waiting_generation() > before);
    assert_eq!(
        super::core::feature_waits(&db).unwrap()[&next]["awaitingApproval"],
        true
    );
    let changed = crate::workspace::renderer_summary(root.path(), Some(&revision)).unwrap();
    assert_ne!(changed["revision"], revision);
    super::core::awaiting_user("solo-writer", false);
    db.execute(
        "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('d1',?1,'s','solo-writer','approval','Run?','[]','{}')",
        [&owner],
    )
    .unwrap();
    assert_eq!(
        super::core::feature_waits(&db).unwrap()[&next]["awaitingApproval"],
        true
    );
    assert_eq!(
        super::core::waiting_for_feature(&db, &next)
            .unwrap()
            .unwrap()["awaitingApproval"],
        true
    );
}
