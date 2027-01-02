use super::{reason, sweep};
use crate::workspace::model::{database, delegation, mutate};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use tempfile::{tempdir, TempDir};

const START: i64 = 1_800_000_000;
const HOUR: i64 = 3600;

fn action(db: &mut Connection, data: Value) -> Value {
    mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

struct Fixture {
    db: Connection,
    project: String,
    _dirs: (TempDir, TempDir),
}

fn fixture() -> Fixture {
    let root = tempdir().unwrap();
    let folder = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let project = action(
        &mut db,
        json!({"kind":"connectProject","path":folder.path(),"org":"one"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('bot','bot','Planner','one');
        INSERT INTO threads(id,space_id,title) VALUES('parent','bot','Plan');",
    )
    .unwrap();
    let definition =
        json!({"name":"Planner","duty":"Plan","skills":[],"projects":[project],"runner":null});
    db.execute(
        "INSERT INTO bot_config(bot_id,definition,revision) VALUES('bot',?,1)",
        [definition.to_string()],
    )
    .unwrap();
    Fixture {
        db,
        project,
        _dirs: (root, folder),
    }
}

fn assign(f: &Fixture, key: &str, at: i64) -> String {
    let child = delegation::create(&f.db, "parent", &f.project, "Check the logs", key).unwrap()
        ["id"]
        .as_str()
        .unwrap()
        .to_owned();
    f.db.execute(
        "UPDATE thread_activity SET updated_at=? WHERE thread_id=?",
        params![at, child],
    )
    .unwrap();
    child
}

fn job(f: &Fixture, id: &str, child: &str, state: &str, started: i64, delivery: &str) {
    f.db.execute(
        "INSERT INTO run_jobs(id,thread_id,record,started) VALUES(?1,?2,json_object('state',?3,'nextAt',?4,'result',json_object('reason','execution_interrupted')),?4)",
        params![id, child, state, started],
    )
    .unwrap();
    f.db.execute(
        "INSERT INTO deliveries(request,thread_id,text,state) VALUES(?,?,'x',?)",
        params![id, child, delivery],
    )
    .unwrap();
}

fn state(f: &Fixture, key: &str) -> String {
    f.db.query_row("SELECT state FROM tasks WHERE request=?", [key], |r| {
        r.get(0)
    })
    .unwrap()
}

fn parent_errors(f: &Fixture) -> Vec<String> {
    let mut q =
        f.db.prepare(
            "SELECT body FROM messages WHERE thread_id='parent' AND role='error'
             UNION ALL SELECT body FROM bot_receipts WHERE parent_thread_id='parent' AND state='failed'",
        )
        .unwrap();
    q.query_map([], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

#[test]
fn a_task_without_a_live_run_fails_after_the_set_hours_and_tells_the_bot() {
    let mut f = fixture();
    assign(&f, "quiet", START);
    assert_eq!(
        sweep(&mut f.db, START + HOUR, 6).unwrap(),
        Some(START + 6 * HOUR)
    );
    assert_eq!(state(&f, "quiet"), "ready");
    assert!(parent_errors(&f).is_empty());
    assert_eq!(sweep(&mut f.db, START + 6 * HOUR + 1, 6).unwrap(), None);
    assert_eq!(state(&f, "quiet"), "failed");
    let errors = parent_errors(&f);
    assert_eq!(errors.len(), 1);
    assert!(errors[0].contains(&reason(6, crate::language::Language::English)));
    assert!(errors[0].contains(
        "Closed as a stopped task after no progress for more than 6 hours. Hand it over again if needed."
    ));
    assert_eq!(
        reason(6, crate::language::Language::Korean),
        "6시간 넘게 진행이 없어 멈춘 작업으로 정리했어요. 필요하면 다시 맡겨 주세요."
    );
    assert_eq!(sweep(&mut f.db, START + 9 * HOUR, 6).unwrap(), None);
    assert_eq!(parent_errors(&f).len(), 1);
}

#[test]
fn the_hours_setting_and_the_latest_movement_decide_when_a_task_is_stale() {
    let mut f = fixture();
    let child = assign(&f, "moved", START);
    f.db.execute(
        "INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES(?,'moved','Read','',?)",
        params![child, START + 2 * HOUR],
    )
    .unwrap();
    sweep(&mut f.db, START + 3 * HOUR, 2).unwrap();
    assert_eq!(state(&f, "moved"), "ready");
    sweep(&mut f.db, START + 4 * HOUR + 1, 2).unwrap();
    assert_eq!(state(&f, "moved"), "failed");
}

#[test]
fn running_waiting_queued_or_asking_tasks_are_left_alone() {
    let mut f = fixture();
    let running = assign(&f, "running", START);
    job(&f, "running-job", &running, "running", START, "submitted");
    let waiting = assign(&f, "waiting", START);
    job(&f, "waiting-job", &waiting, "waiting", START, "done");
    let queued = assign(&f, "queued", START);
    job(&f, "queued-job", &queued, "queued", START, "done");
    sweep(&mut f.db, START + 48 * HOUR, 6).unwrap();
    for key in ["running", "waiting", "queued"] {
        assert_eq!(state(&f, key), "ready", "{key}");
    }
}

#[test]
fn a_task_asking_the_user_is_left_alone() {
    let mut f = fixture();
    let asking = assign(&f, "asking", START);
    f.db.execute(
        "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('d',?,'s','asking','question','Which?','[]','{}')",
        [&asking],
    )
    .unwrap();
    sweep(&mut f.db, START + 48 * HOUR, 6).unwrap();
    assert_eq!(state(&f, "asking"), "ready");
}

#[test]
fn an_interrupted_task_whose_later_turns_finished_without_a_report_is_closed() {
    let mut f = fixture();
    let child = assign(&f, "interrupted", START);
    job(&f, "interrupted", &child, "uncertain", START, "uncertain");
    job(&f, "later-turn", &child, "succeeded", START + HOUR, "done");
    sweep(&mut f.db, START + 6 * HOUR, 6).unwrap();
    assert_eq!(state(&f, "interrupted"), "ready");
    sweep(&mut f.db, START + 7 * HOUR + 1, 6).unwrap();
    assert_eq!(state(&f, "interrupted"), "failed");
    assert_eq!(parent_errors(&f).len(), 1);
}

fn ask(f: &Fixture, id: &str, child: &str, root: &str, kind: &str) {
    use crate::workspace::{
        model::decisions::{self, Opening},
        transitions::immediate,
    };
    immediate(&f.db, |tx| {
        decisions::open(
            tx,
            Opening::Card,
            params![
                id,
                child,
                id,
                root,
                kind,
                "Send it?",
                r#"["approve","deny"]"#,
                r#"{"runner":"codex","model":"","effort":null}"#
            ],
        )
    })
    .unwrap();
}

fn decision(f: &Fixture, id: &str) -> String {
    f.db.query_row("SELECT state FROM thread_decisions WHERE id=?", [id], |r| {
        r.get(0)
    })
    .unwrap()
}

fn waiting_receipts(f: &Fixture, child: &str) -> i64 {
    f.db.query_row(
        "SELECT count(*) FROM bot_receipts WHERE child_thread_id=? AND state='waiting'",
        [child],
        |r| r.get(0),
    )
    .unwrap()
}

fn shown(f: &Fixture, child: &str) -> (Value, Value) {
    let rows: Vec<String> =
        f.db.prepare(crate::workspace::model::RENDERER_SESSIONS)
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
    let row = rows
        .iter()
        .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
        .find(|row| row["id"] == child)
        .unwrap();
    (row["status"].clone(), row["interrupted"].clone())
}

#[test]
fn stopping_a_task_closes_its_open_approval_and_waiting_receipt() {
    let f = fixture();
    let child = assign(&f, "stopped", START);
    ask(&f, "open", &child, "stopped", "approval");
    f.db.execute(
        "UPDATE bot_receipts SET due=NULL WHERE child_thread_id=?",
        [&child],
    )
    .unwrap();
    assert_eq!(waiting_receipts(&f, &child), 1);
    assert_eq!(shown(&f, &child), (json!("waiting"), json!(false)));
    delegation::stop(&f.db, "parent", &child).unwrap();
    assert_eq!(decision(&f, "open"), "cancelled");
    assert_eq!(waiting_receipts(&f, &child), 0);
    assert_eq!(shown(&f, &child), (json!("cancelled"), json!(false)));
    ask(&f, "later", &child, "direct-chat", "approval");
    assert_eq!(shown(&f, &child).0, "waiting");
}

#[test]
fn denying_an_approval_stays_denied_when_it_also_cancels_the_task() {
    let f = fixture();
    let child = assign(&f, "denied", START);
    ask(&f, "no", &child, "denied", "approval");
    ask(&f, "other", &child, "denied", "question");
    crate::workspace::model::decisions::answer(&f.db, &child, "no", "deny").unwrap();
    assert_eq!(state(&f, "denied"), "cancelled");
    assert_eq!(decision(&f, "no"), "denied");
    assert_eq!(decision(&f, "other"), "cancelled");
}

#[test]
fn a_finished_task_keeps_its_question_until_it_is_put_away() {
    let f = fixture();
    let child = assign(&f, "finished", START);
    ask(&f, "merge", &child, "finished", "question");
    delegation::report(&f.db, &child, "finished", "Done", "done").unwrap();
    f.db.execute("UPDATE tasks SET finished=?", [START])
        .unwrap();
    assert_eq!(delegation::archive_due(&f.db, START + 1799).unwrap(), 0);
    assert_eq!(decision(&f, "merge"), "pending");
    assert_eq!(delegation::archive_due(&f.db, START + 1800).unwrap(), 1);
    assert_eq!(decision(&f, "merge"), "cancelled");
}

#[test]
fn a_task_with_a_queued_revision_stays_open_with_its_approval() {
    let f = fixture();
    let child = assign(&f, "revised", START);
    let revision = delegation::resume(
        &f.db,
        "bot",
        &f.project,
        &child,
        "Change the title",
        "revision",
    )
    .unwrap();
    assert_eq!(revision["started"], true);
    f.db.execute("UPDATE followups SET state='ready'", [])
        .unwrap();
    ask(&f, "open", &child, "revised", "approval");
    delegation::report(&f.db, &child, "revised", "Broken", "failed").unwrap();
    assert_eq!(state(&f, "revised"), "ready");
    assert_eq!(decision(&f, "open"), "pending");
}

#[test]
fn a_broken_off_task_closes_once_nothing_is_left_to_continue_it() {
    let mut f = fixture();
    let child = assign(&f, "broken", START);
    job(&f, "broken", &child, "uncertain", START, "uncertain");
    ask(&f, "open", &child, "broken", "approval");
    delegation::close_broken(&mut f.db).unwrap();
    assert_eq!(state(&f, "broken"), "ready");
    f.db.execute("UPDATE thread_decisions SET state='denied'", [])
        .unwrap();
    f.db.execute(
        "INSERT INTO run_jobs(id,thread_id,record,started) VALUES('seat',?,json_object('state','queued','nextAt',0),0)",
        [&child],
    )
    .unwrap();
    delegation::close_broken(&mut f.db).unwrap();
    assert_eq!(state(&f, "broken"), "ready");
    f.db.execute("DELETE FROM run_jobs WHERE id='seat'", [])
        .unwrap();
    delegation::close_broken(&mut f.db).unwrap();
    assert_eq!(state(&f, "broken"), "failed");
    assert_eq!(shown(&f, &child), (json!("failed"), json!(true)));
    assert_eq!(parent_errors(&f).len(), 1);
    assert!(parent_errors(&f)[0].contains(
        "The run broke off, so the task stopped. Check what finished, then hand it over again if needed."
    ));
    delegation::close_broken(&mut f.db).unwrap();
    assert_eq!(parent_errors(&f).len(), 1);
}

#[test]
fn handing_a_broken_off_task_back_clears_the_mark_and_a_plain_failure_has_none() {
    let mut f = fixture();
    let quiet = assign(&f, "quiet", START);
    sweep(&mut f.db, START + 7 * HOUR, 6).unwrap();
    assert_eq!(shown(&f, &quiet), (json!("failed"), json!(true)));
    delegation::resume(
        &f.db,
        "bot",
        &f.project,
        &quiet,
        "Finish what is left",
        "again",
    )
    .unwrap();
    assert_eq!(shown(&f, &quiet), (json!("ready"), json!(false)));
    delegation::report(&f.db, &quiet, "quiet", "Tests failed", "failed").unwrap();
    f.db.execute("DELETE FROM followups", []).unwrap();
    let plain = assign(&f, "plain", START);
    delegation::report(&f.db, &plain, "plain", "Tests failed", "failed").unwrap();
    assert_eq!(shown(&f, &plain), (json!("failed"), json!(false)));
}

#[test]
fn reopening_the_app_closes_a_task_whose_dead_run_was_asking_for_approval() {
    let f = fixture();
    let child = assign(&f, "asking", START);
    job(&f, "asking", &child, "uncertain", START, "uncertain");
    ask(&f, "live", &child, "asking", "approval");
    f.db.execute(
        "INSERT INTO live_decisions(decision_id,questions) VALUES('live','[]')",
        [],
    )
    .unwrap();
    ask(&f, "chat", "parent", "chat-run", "approval");
    f.db.execute(
        "INSERT INTO live_decisions(decision_id,questions) VALUES('chat','[]')",
        [],
    )
    .unwrap();
    let parked = assign(&f, "parked", START);
    ask(&f, "parked", &parked, "parked", "approval");
    crate::workspace::model::recover_after_restart(f._dirs.0.path()).unwrap();
    assert_eq!(decision(&f, "live"), "denied");
    assert_eq!(state(&f, "asking"), "failed");
    assert_eq!(shown(&f, &child), (json!("failed"), json!(true)));
    assert_eq!(decision(&f, "parked"), "pending");
    assert_eq!(decision(&f, "chat"), "pending");
    assert_eq!(state(&f, "parked"), "ready");
}

#[test]
fn reopening_the_app_clears_approvals_left_by_tasks_that_already_ended() {
    let f = fixture();
    let put_away = assign(&f, "put-away", START);
    let stopped = assign(&f, "stopped", START);
    f.db.execute_batch(
        "UPDATE tasks SET state='archived',finished=1 WHERE request='put-away';
        UPDATE threads SET archived=1 WHERE id=(SELECT child_thread_id AS child FROM tasks WHERE request='put-away');
        UPDATE tasks SET state='cancelled',finished=1 WHERE request='stopped';",
    )
    .unwrap();
    ask(&f, "archived", &put_away, "put-away", "gitConnection");
    ask(&f, "stale", &stopped, "stopped", "approval");
    ask(&f, "direct", &stopped, "direct-chat", "approval");
    crate::workspace::model::recover_after_restart(f._dirs.0.path()).unwrap();
    assert_eq!(decision(&f, "archived"), "cancelled");
    assert_eq!(decision(&f, "stale"), "cancelled");
    assert_eq!(decision(&f, "direct"), "pending");
}

#[test]
fn an_older_profile_gains_the_interrupted_mark_without_losing_tasks() {
    let f = fixture();
    let child = assign(&f, "old", START);
    let root = tempfile::tempdir().unwrap();
    let old = crate::test_support::legacy_copy(root.path(), &f.db, &["spaces", "threads", "tasks"]);
    old.execute_batch("DROP TRIGGER task_restarted; ALTER TABLE tasks DROP COLUMN interrupted;")
        .unwrap();
    drop(old);
    let db = crate::workspace::model::database(root.path()).unwrap();
    let kept: (String, bool) = db
        .query_row(
            "SELECT state,interrupted FROM tasks WHERE child_thread_id=?",
            [&child],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(kept, ("ready".into(), false));
}

#[test]
fn a_task_cut_off_by_quitting_or_while_waiting_closes_in_the_display_language() {
    for (language, quit, waited) in [
        (
            "en",
            "The app closed, so the task stopped. Check what finished, then hand it over again if needed.",
            "The task stopped while waiting. Check what finished, then hand it over again if needed.",
        ),
        (
            "ko",
            "앱이 꺼져 작업이 중단됐어요. 끝난 부분을 확인한 뒤 필요하면 다시 맡겨 주세요.",
            "기다리던 중에 작업이 멈췄어요. 끝난 부분을 확인한 뒤 필요하면 다시 맡겨 주세요.",
        ),
    ] {
        let mut f = fixture();
        let root = f._dirs.0.path().to_owned();
        crate::profile::ProfileRoot(root.clone())
            .write("onboarding", &json!({ "language": language }))
            .unwrap();
        let child = assign(&f, "quit", START);
        job(&f, "quit", &child, "uncertain", START, "uncertain");
        crate::workspace::model::recover_after_restart(&root).unwrap();
        assert_eq!(state(&f, "quit"), "failed");
        assert!(
            parent_errors(&f).iter().any(|error| error.contains(quit)),
            "{:?}",
            parent_errors(&f)
        );
        let parked = assign(&f, "parked", START);
        let tx = f
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        crate::workspace::model::close_parked(&tx, &parked, "parked").unwrap();
        tx.commit().unwrap();
        assert_eq!(state(&f, "parked"), "failed");
        assert!(
            parent_errors(&f).iter().any(|error| error.contains(waited)),
            "{:?}",
            parent_errors(&f)
        );
    }
}
