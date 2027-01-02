use super::*;

#[test]
fn queued_commands_wait_while_an_update_holds_new_starts() {
    let root = tempfile::tempdir().unwrap();
    let db = open(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO threads(id,space_id,title) VALUES('t','today','T');
         INSERT INTO background_commands(id,thread_id,recipe,script,cwd,state) VALUES('job','t','build','build','.','queued');",
    )
    .unwrap();
    let state = || -> String {
        db.query_row("SELECT state FROM background_commands", [], |r| r.get(0))
            .unwrap()
    };
    let program = Path::new("/usr/bin/true");
    let held = hold_starts(root.path()).unwrap();
    dispatch(root.path(), program, None).unwrap();
    assert_eq!(state(), "queued");
    drop(held);
    let other_process = crate::file_lock::FileLock::exclusive(
        fs::File::create(root.path().join("background-starts.lock")).unwrap(),
    )
    .unwrap();
    dispatch(root.path(), program, None).unwrap();
    assert_eq!(state(), "queued", "the hold reaches worker processes");
    drop(other_process);
    dispatch(root.path(), program, None).unwrap();
    assert_eq!(state(), "starting");
}

#[test]
fn an_update_is_refused_while_a_worker_lives_and_starts_resume_after_it() {
    let root = tempfile::tempdir().unwrap();
    let db = open(root.path()).unwrap();
    let mut worker = Command::new("/bin/sh")
        .args(["-c", "read wait", "--t2e-project-job", "/profile", "job"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES('t','today','T')")
        .unwrap();
    db.execute("INSERT INTO background_commands(id,thread_id,recipe,script,cwd,state,pid,started) VALUES('job','t','build','build','.','running',?,unixepoch())", [worker.id()])
        .unwrap();
    let refusal = || {
        crate::storage::hold_background_work(root.path())
            .err()
            .unwrap()
    };
    assert_eq!(
        refusal(),
        "Update after the background work in progress finishes."
    );
    crate::profile::ProfileRoot(root.path().into())
        .write("onboarding", &serde_json::json!({"language": "ko"}))
        .unwrap();
    assert_eq!(
        refusal(),
        "진행 중인 백그라운드 작업이 끝난 뒤 업데이트해 주세요."
    );
    worker.kill().unwrap();
    worker.wait().unwrap();
    drop(crate::storage::hold_background_work(root.path()).unwrap());
    db.execute_batch("UPDATE background_commands SET state='queued',pid=NULL")
        .unwrap();
    dispatch(root.path(), Path::new("/usr/bin/true"), None).unwrap();
    let left: i64 = db
        .query_row(
            "SELECT count(*) FROM background_commands WHERE state='queued'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(left, 0);
}

#[test]
fn queued_commands_start_as_soon_as_an_update_lets_go_even_while_a_child_still_has_its_handle() {
    let root = tempfile::tempdir().unwrap();
    let db = open(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO threads(id,space_id,title) VALUES('t','today','T');
         INSERT INTO background_commands(id,thread_id,recipe,script,cwd,state) VALUES('job','t','build','build','.','queued');",
    )
    .unwrap();
    let held = hold_starts(root.path()).unwrap();
    let inherited_by_a_starting_child = held._gate.try_clone().unwrap();
    drop(held);
    dispatch(root.path(), Path::new("/usr/bin/true"), None).unwrap();
    let state: String = db
        .query_row("SELECT state FROM background_commands", [], |r| r.get(0))
        .unwrap();
    assert_eq!(state, "starting");
    drop(inherited_by_a_starting_child);
}
