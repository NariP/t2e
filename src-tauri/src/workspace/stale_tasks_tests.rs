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
        INSERT INTO threads(id,space,title) VALUES('parent','bot','Plan');",
    )
    .unwrap();
    let definition =
        json!({"name":"Planner","duty":"Plan","skills":[],"projects":[project],"runner":null});
    db.execute(
        "INSERT INTO bot_config(bot,definition,revision) VALUES('bot',?,1)",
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
        "UPDATE thread_activity SET updated=strftime('%Y-%m-%dT%H:%M:%fZ',?,'unixepoch') WHERE thread=?",
        params![at, child],
    )
    .unwrap();
    child
}

fn job(f: &Fixture, id: &str, child: &str, state: &str, started: i64, delivery: &str) {
    f.db.execute(
        "INSERT INTO run_jobs(id,thread,record,started) VALUES(?1,?2,json_object('state',?3,'nextAt',?4,'result',json_object('reason','execution_interrupted')),?4)",
        params![id, child, state, started],
    )
    .unwrap();
    f.db.execute(
        "INSERT INTO deliveries(request,thread,text,state) VALUES(?,?,'x',?)",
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
            "SELECT body FROM messages WHERE thread='parent' AND role='error'
             UNION ALL SELECT body FROM bot_receipts WHERE parent='parent' AND status='failed'",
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
    assert!(errors[0].contains(&reason(6)));
    assert_eq!(sweep(&mut f.db, START + 9 * HOUR, 6).unwrap(), None);
    assert_eq!(parent_errors(&f).len(), 1);
}

#[test]
fn the_hours_setting_and_the_latest_movement_decide_when_a_task_is_stale() {
    let mut f = fixture();
    let child = assign(&f, "moved", START);
    f.db.execute(
        "INSERT INTO run_activities(thread,request,text,detail,at) VALUES(?,'moved','Read','',?)",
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
        "INSERT INTO thread_decisions(id,thread,source,root,kind,prompt,choices,options) VALUES('d',?,'s','asking','question','Which?','[]','{}')",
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
