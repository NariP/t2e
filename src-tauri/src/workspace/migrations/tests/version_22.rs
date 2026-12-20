use super::*;

#[test]
fn s3c_jobs_preserve_waits_and_reject_unrecognized_states() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 21);
    db.execute_batch(
        "INSERT INTO background_commands(id,thread,recipe,script,cwd,state) VALUES('job','a','recipe','script','.','running');",
    ).unwrap();
    s3b_apply(&mut db, &root, 22);
    assert_s3c_strict(&db, "background_commands");
    assert_eq!(
        strings(&db, "SELECT id||':'||state FROM background_commands"),
        ["job:running"]
    );
    assert!(db
        .execute("UPDATE background_commands SET state='unknown'", [])
        .is_err());
}

#[test]
fn s3c_thread_deletion_keeps_routine_history_and_clears_live_job_artifacts() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 21);
    db.execute_batch(
        "INSERT INTO routines(id,org,definition,enabled) VALUES('routine','team','{}',1);
         INSERT INTO routine_runs(id,routine,cause,due,thread,status)
           VALUES('history','routine','clock:90',90,'a','succeeded');
         INSERT INTO tickets(ticket,thread,org,space,project,kind,payload,card,expires,created)
           VALUES('ticket','a','team','a',0,'example','{}','{}',99,90);
         INSERT INTO tool_approvals(token,thread,tool,call,expires)
           VALUES('approval','a','fixture','{}',99);
         INSERT INTO workflow_runs(id,artifact,org,thread,body,state)
           VALUES('run','workflow','team','a','{}','done');",
    )
    .unwrap();

    s3b_apply(&mut db, &root, 22);
    assert_eq!(
        strings(&db, "SELECT id FROM routine_runs WHERE thread='a'"),
        ["history"]
    );
    assert_eq!(strings(&db, "SELECT ticket FROM tickets"), ["ticket"]);
    assert_eq!(
        strings(&db, "SELECT token FROM tool_approvals"),
        ["approval"]
    );
    assert_eq!(strings(&db, "SELECT id FROM workflow_runs"), ["run"]);

    db.execute("DELETE FROM threads WHERE id='a'", []).unwrap();
    assert_eq!(
        strings(&db, "SELECT id FROM routine_runs WHERE thread IS NULL"),
        ["history"]
    );
    assert!(strings(&db, "SELECT ticket FROM tickets").is_empty());
    assert!(strings(&db, "SELECT token FROM tool_approvals").is_empty());
    assert!(strings(&db, "SELECT id FROM workflow_runs").is_empty());
}
