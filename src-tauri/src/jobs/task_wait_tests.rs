use super::{core, WaitFor};
use crate::workspace::{
    model::{self, delegation, followups, turn_with_options, Turn},
    Options,
};
use rusqlite::{params, Connection};
use serde_json::json;
use std::path::Path;
use tempfile::{tempdir, TempDir};

struct Desk {
    root: TempDir,
    _folder: TempDir,
    db: Connection,
}
fn options() -> Options {
    serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap()
}
fn desk() -> Desk {
    let root = tempdir().unwrap();
    let folder = tempdir().unwrap();
    let db = model::database(root.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Project','one',?)",
        [folder.path().to_str().unwrap()],
    )
    .unwrap();
    let definition =
        json!({"name":"Planner","duty":"Plan","skills":[],"projects":["p"],"runner":null});
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('bot','bot','Planner','one');
        INSERT INTO threads(id,space_id,title) VALUES('parent','bot','Plan');",
    )
    .unwrap();
    db.execute(
        "INSERT INTO bot_config(bot_id,definition,revision) VALUES('bot',?,1)",
        [definition.to_string()],
    )
    .unwrap();
    Desk {
        root,
        _folder: folder,
        db,
    }
}
impl Desk {
    fn task(&self, key: &str) -> String {
        delegation::create(&self.db, "parent", "p", "Build the page", key).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    }
    fn state(&self, key: &str) -> String {
        self.db
            .query_row("SELECT state FROM tasks WHERE request=?", [key], |r| {
                r.get(0)
            })
            .unwrap()
    }
    fn pending_reports(&self) -> i64 {
        self.db
            .query_row(
                "SELECT count(*) FROM bot_receipts WHERE parent_thread_id='parent'",
                [],
                |r| r.get(0),
            )
            .unwrap()
    }
    fn reports(&self) -> i64 {
        self.db
            .query_row(
                "SELECT count(*) FROM messages WHERE thread_id='parent'",
                [],
                |r| r.get(0),
            )
            .unwrap()
    }
    fn park(&mut self, child: &str, key: &str, at: i64) {
        let turn = Turn {
            id: child.into(),
            request: key.into(),
            text: "Build the page".into(),
        };
        let root = self.root.path().to_owned();
        turn_with_options(&mut self.db, &turn, &options(), |_| {
            wait(&root, child, at);
            Ok("The build is running".into())
        })
        .unwrap();
    }
    fn reopen(&mut self) -> Vec<String> {
        model::recover_after_restart(self.root.path()).unwrap()
    }
}
fn wait(root: &Path, child: &str, at: i64) {
    let mut db = model::database(root).unwrap();
    core::park(
        &mut db,
        child,
        &WaitFor::Timer { at },
        Some(60),
        &options(),
        at - 100,
    )
    .unwrap();
}

#[test]
fn a_task_that_waits_reports_only_its_final_result() {
    let mut desk = desk();
    let child = desk.task("job");
    desk.park(&child, "job", 1000);
    assert_eq!(desk.state("job"), "ready");
    assert_eq!(desk.reports(), 0);
    assert_eq!(delegation::archive_due(&desk.db, i64::MAX / 2).unwrap(), 0);
    core::wake(&mut desk.db, 1001).unwrap();
    let root = desk.root.path().to_owned();
    followups::drain(
        &mut desk.db,
        &child,
        |db, turn, opts| {
            turn_with_options(db, turn, &opts, |_| {
                wait(&root, &child, 2000);
                Ok("Still building".into())
            })
        },
        || {},
    )
    .unwrap();
    assert_eq!(desk.state("job"), "ready");
    core::wake(&mut desk.db, 2001).unwrap();
    followups::drain(
        &mut desk.db,
        &child,
        |db, turn, opts| turn_with_options(db, turn, &opts, |_| Ok("Build passed".into())),
        || {},
    )
    .unwrap();
    assert_eq!(desk.state("job"), "done");
    let body: String = desk
        .db
        .query_row(
            "SELECT body FROM bot_receipts WHERE parent_thread_id='parent'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(body.contains("Build passed"), "{body}");
}

#[test]
fn ending_a_wait_early_closes_the_task_and_tells_the_bot() {
    for archive in [false, true] {
        let mut desk = desk();
        let child = desk.task("job");
        desk.park(&child, "job", 1000);
        if archive {
            desk.db
                .execute("UPDATE threads SET archived=1 WHERE id=?", [&child])
                .unwrap();
            core::wake(&mut desk.db, 1001).unwrap();
        } else {
            assert!(
                crate::workspace::transitions::immediate(&desk.db, |tx| core::cancel_waits(
                    tx, &child
                ))
                .unwrap()
            );
        }
        assert_eq!(desk.state("job"), "failed", "archive {archive}");
        assert_eq!(desk.pending_reports(), 1);
    }
}

#[test]
fn an_old_finished_task_is_not_archived_while_its_conversation_waits() {
    let mut desk = desk();
    let child = desk.task("job");
    desk.db
        .execute("UPDATE tasks SET state='done',finished=1", [])
        .unwrap();
    desk.park(&child, "later", 1000);
    assert_eq!(delegation::next_archive_at(&desk.db).unwrap(), None);
    assert_eq!(delegation::archive_due(&desk.db, 900_000).unwrap(), 0);
    crate::workspace::transitions::immediate(&desk.db, |tx| core::cancel_waits(tx, &child))
        .unwrap();
    assert_eq!(delegation::archive_due(&desk.db, 900_000).unwrap(), 1);
}

#[test]
fn a_task_still_waiting_for_a_seat_starts_after_the_app_reopens() {
    let mut desk = desk();
    let (fresh, old) = (desk.task("fresh"), desk.task("old"));
    let at = core::now();
    for (child, key, queued) in [(&fresh, "fresh", at - 60), (&old, "old", at - 7200)] {
        let turn = Turn {
            id: child.clone(),
            request: key.into(),
            text: "Build the page\n\nUse the worktree".into(),
        };
        core::enroll(
            &mut desk.db,
            &turn,
            crate::onboarding::RunnerId::Codex,
            true,
            queued,
        )
        .unwrap();
        core::keep_request(&desk.db, &turn, &options()).unwrap();
    }
    assert_eq!(desk.reopen(), vec![fresh.clone()]);
    let next = followups::claim(&mut desk.db, &fresh).unwrap().unwrap();
    assert_eq!(
        (next.request.as_str(), next.text.as_str()),
        ("fresh", "Build the page\n\nUse the worktree")
    );
    assert_eq!(desk.state("fresh"), "ready");
    assert_eq!(desk.state("old"), "failed");
    assert_eq!(desk.pending_reports(), 1);
    let queued: i64 = desk
        .db
        .query_row(
            "SELECT count(*) FROM run_jobs WHERE state='queued'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(queued, 0);
}

#[test]
fn a_queued_message_returns_to_the_queue_when_the_app_closed_before_it_started() {
    let mut desk = desk();
    let child = desk.task("job");
    desk.db
        .execute("UPDATE tasks SET state='done',finished=1", [])
        .unwrap();
    followups::add(&desk.db, &child, "One more thing", options()).unwrap();
    let claim = followups::claim(&mut desk.db, &child).unwrap().unwrap();
    let turn = Turn {
        id: child.clone(),
        request: claim.request.clone(),
        text: claim.text,
    };
    core::enroll(
        &mut desk.db,
        &turn,
        crate::onboarding::RunnerId::Codex,
        false,
        core::now(),
    )
    .unwrap();
    assert_eq!(desk.reopen(), vec![child.clone()]);
    let again = followups::claim(&mut desk.db, &child).unwrap().unwrap();
    assert_eq!(again.request, claim.request);
}

#[test]
fn a_task_interrupted_long_ago_frees_its_bot_and_reports_once() {
    let mut desk = desk();
    let child = desk.task("job");
    desk.db
        .execute(
            "INSERT INTO deliveries(request,thread_id,text,state) VALUES('job',?,'Build','submitted')",
            params![child],
        )
        .unwrap();
    assert!(desk.reopen().is_empty());
    assert_eq!(desk.state("job"), "failed");
    assert_eq!(desk.pending_reports(), 1);
    assert!(desk.reopen().is_empty());
    assert_eq!(desk.pending_reports(), 1);
}

#[test]
fn abandoned_tasks_report_once_and_wake_the_waiting_bot() {
    let mut desk = desk();
    let child = desk.task("interrupted-child");
    let turn = Turn {
        id: child.clone(),
        request: "interrupted-child".into(),
        text: "task".into(),
    };
    let at = core::now();
    core::enroll(&mut desk.db, &turn, options().runner, true, at).unwrap();
    core::admit(&mut desk.db, &turn.request, at)
        .unwrap()
        .unwrap();
    desk.db
        .execute(
            "INSERT INTO deliveries VALUES(?,?,'task','submitted')",
            params![turn.request, child],
        )
        .unwrap();
    core::register_watch(
        &mut desk.db,
        "parent".into(),
        &WaitFor::Conversation { id: child.clone() },
        None,
        at,
    )
    .unwrap();
    desk.db.execute("UPDATE run_jobs SET record=json_set(record,'$.state','uncertain','$.result',json_object('reason','execution_interrupted')) WHERE id=?",[&turn.request]).unwrap();
    assert!(core::next_due(desk.root.path())
        .unwrap()
        .is_some_and(|time| time <= at + 30));
    model::recover_interrupted(&mut desk.db, &child).unwrap();
    model::recover_interrupted(&mut desk.db, &child).unwrap();
    assert_eq!(desk.state(&turn.request), "failed");
    assert_eq!(desk.pending_reports(), 0);
    assert_eq!(desk.reports(), 0);
    let result: String = desk
        .db
        .query_row(
            "SELECT result FROM run_jobs WHERE thread_id='parent'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let reason = super::interruption::reason(crate::language::Language::for_database(&desk.db));
    assert!(result.contains(reason), "{result}");
    assert_eq!(core::wake(&mut desk.db, core::now()).unwrap(), 1);
    assert_eq!(desk.reports(), 1);
    assert_eq!(core::wake(&mut desk.db, core::now()).unwrap(), 0);
}

#[test]
fn interrupted_conversations_are_recovered_independently_of_silent_live_work() {
    let mut desk = desk();
    crate::profile::ProfileRoot(desk.root.path().to_owned())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let mut turns = Vec::new();
    let at = core::now();
    for key in [
        "quiet-live",
        "gone-one",
        "gone-two",
        "gone-three",
        "still-locked",
    ] {
        let turn = Turn {
            id: model::new_thread(&desk.db, "p", key).unwrap(),
            request: key.into(),
            text: "input".into(),
        };
        core::enroll(&mut desk.db, &turn, options().runner, false, at).unwrap();
        core::admit(&mut desk.db, key, at).unwrap().unwrap();
        desk.db
            .execute(
                "INSERT INTO deliveries VALUES(?,?,'task','submitted')",
                params![key, turn.id],
            )
            .unwrap();
        turns.push(turn);
    }
    let _guard = core::Running::hold(&turns[0].request);
    let lock = crate::workspace::thread_lock(desk.root.path(), &turns[4].id).unwrap();
    lock.lock().unwrap();
    desk.db.execute("UPDATE run_jobs SET started=0,record=json_set(record,'$.leaseUntil',0) WHERE id='quiet-live'",[]).unwrap();
    let sweep = || super::interruption::sweep(desk.root.path(), &desk.db).unwrap();
    let closed = sweep();
    assert_eq!(closed.len(), 3);
    for turn in &turns[1..4] {
        assert!(closed.contains(&turn.id));
    }
    assert!(sweep().is_empty());
    lock.unlock().unwrap();
    assert_eq!(sweep(), [turns[4].id.clone()]);
    let state: String = desk
        .db
        .query_row(
            "SELECT state FROM deliveries WHERE request='quiet-live'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(state, "submitted");
    let notices: i64 = desk
        .db
        .query_row(
            "SELECT count(*) FROM messages WHERE body LIKE '%이어서 진행%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(notices, 4);
}

#[test]
fn an_unconfirmed_review_does_not_resume_a_waiting_bot_as_a_success() {
    let mut desk = desk();
    let design = desk.task("plan");
    let at = core::now();
    core::park(
        &mut desk.db,
        "parent",
        &WaitFor::Conversation { id: design.clone() },
        Some(60),
        &options(),
        at,
    )
    .unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"fixture","tier":"design"}))
        .unwrap();
    let turn = Turn {
        id: design.clone(),
        request: "plan".into(),
        text: "Plan".into(),
    };
    turn_with_options(&mut desk.db, &turn, &opts, |_| Ok("Finished design".into())).unwrap();
    assert_eq!(core::wake(&mut desk.db, at + 1).unwrap(), 0);
    let options =
        serde_json::from_value(json!({"runner":"codex","model":"fixture","tier":"review"}))
            .unwrap();
    for _ in 0..2 {
        let check=desk.db.query_row("SELECT review_thread_id AS review,active,text FROM bot_design_reviews JOIN bot_auto ON active=id WHERE design_thread_id=?",[&design],|r|Ok(Turn{id:r.get(0)?,request:r.get(1)?,text:r.get(2)?})).unwrap();
        turn_with_options(&mut desk.db, &check, &options, |_| Ok("No verdict".into())).unwrap();
        assert_eq!(core::wake(&mut desk.db, core::now()).unwrap(), 0);
    }
    assert_eq!(desk.reports(), 1);
    assert_eq!(
        desk.db
            .query_row(
                "SELECT count(*) FROM followups WHERE thread_id='parent'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
}

#[test]
fn a_run_parked_on_a_question_after_a_runner_switch_closes_with_its_continuation() {
    let desk = desk();
    let turn = |request: &str| Turn {
        id: "parent".into(),
        request: request.into(),
        text: "fixture".into(),
    };
    let state = |request: &str| {
        desk.db
            .query_row(
                "SELECT json_extract(record,'$.state') FROM run_jobs WHERE id=?",
                [request],
                |row| row.get::<_, String>(0),
            )
            .unwrap()
    };
    let ask = |source: &str, root: &str| {
        let source = source.to_owned();
        let root = root.to_owned();
        let path = desk.root.path().to_owned();
        move || {
            model::database(&path)
                .unwrap()
                .execute(
                    "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options)
                     VALUES(?1,'parent',?2,?3,'question','Which one?','[]','{}')",
                    params![format!("decision-{source}"), source, root],
                )
                .map_err(|e| e.to_string())?;
            Ok(())
        }
    };
    let answer = |source: &str, resume: &str| {
        desk.db
            .execute(
                "UPDATE thread_decisions SET state='answered',answer='this',resume=?2 WHERE source=?1",
                params![source, resume],
            )
            .unwrap();
    };

    core::with_options(desk.root.path(), &turn("first"), &options(), false, || {
        Err(crate::workspace::USAGE_LIMIT.into())
    })
    .unwrap_err();
    desk.db
        .execute(
            "INSERT INTO runner_switches(source,target,thread_id,root) VALUES('first','taken-over','parent','first')",
            [],
        )
        .unwrap();
    core::with_options(
        desk.root.path(),
        &turn("taken-over"),
        &options(),
        false,
        ask("taken-over", "first"),
    )
    .unwrap();
    assert_eq!(state("taken-over"), "waiting");

    answer("taken-over", "continued");
    core::with_options(
        desk.root.path(),
        &turn("continued"),
        &options(),
        false,
        || Ok(()),
    )
    .unwrap();
    assert_eq!(state("continued"), "succeeded");
    assert_eq!(
        state("taken-over"),
        "succeeded",
        "the parked run is not left waiting once its answer has been carried out"
    );

    core::with_options(
        desk.root.path(),
        &turn("asks"),
        &options(),
        false,
        ask("asks", "asks"),
    )
    .unwrap();
    core::with_options(
        desk.root.path(),
        &turn("unrelated"),
        &options(),
        false,
        || Ok(()),
    )
    .unwrap();
    assert_eq!(
        state("asks"),
        "waiting",
        "an open question keeps its run parked"
    );

    answer("asks", "orphan");
    super::interruption::sweep(desk.root.path(), &desk.db).unwrap();
    assert_eq!(
        state("asks"),
        "succeeded",
        "a start-up sweep closes one left behind earlier"
    );

    core::with_options(
        desk.root.path(),
        &turn("left"),
        &options(),
        false,
        ask("left", "left"),
    )
    .unwrap();
    model::recover_after_restart(desk.root.path()).unwrap();
    assert_eq!(
        state("left"),
        "waiting",
        "an open question survives a restart"
    );
    answer("left", "gone");
    model::recover_after_restart(desk.root.path()).unwrap();
    assert_eq!(state("left"), "succeeded", "starting the app closes it");
}
