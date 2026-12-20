use super::*;

const REMOVED: &[&str] = &[
    "background_receipt",
    "bot_report_fallback",
    "bot_resolved_receipt",
    "bot_waiting_receipt",
    "creative_receipt",
    "task_ended",
    "task_put_away",
    "task_restarted",
];

fn v3(root: &TempDir) -> Connection {
    let mut db = Connection::open(file(root)).unwrap();
    db.execute_batch(include_str!("../../../../tests/fixtures/schema-v1.sql"))
        .unwrap();
    db.execute_batch("PRAGMA user_version=1; PRAGMA foreign_keys=ON;")
        .unwrap();
    let steps = fixture_steps();
    let end = steps.partition_point(|migration| migration.version <= 3);
    apply_fixture(&mut db, root.path(), &steps[..end]).unwrap();
    assert_eq!(version(&db).unwrap(), 3);
    db
}

const TASK_FIXTURE: &str = "INSERT INTO spaces(id,kind,name,org) VALUES
    ('bot','bot','Bot','team'),('work','project','Project','team');
    INSERT INTO threads(id,space,title) VALUES
    ('parent','bot','Parent'),('child','work','Child'),('archive','work','Archive');
    INSERT INTO tasks(request,parent,child,prompt) VALUES
    ('task','parent','child','Work'),('put-away','parent','archive','Archive');";

const RECEIPT_FIXTURE: &str =
    "INSERT INTO creative_jobs(id,thread,org,state,input,due,created) VALUES
    ('creative','child','team','queued','{}',1,1);
    INSERT INTO background_commands(id,thread,recipe,script,cwd,state) VALUES
    ('background','child','build','build','.','running');
    INSERT INTO bot_auto(id,origin,bot,parent,project,kind,phase,text,recommendation,state)
    VALUES('report','origin','bot','parent','work','report','work','','','running');
    INSERT INTO bot_report_batches(request,items)
    VALUES('report','[{\"body\":\"One\"},{\"body\":\"Two\"}]');";

#[test]
fn v3_triggers_record_receipts_cancel_decisions_and_reset_interruption() {
    let root = tempdir().unwrap();
    let db = v3(&root);
    db.execute_batch(TASK_FIXTURE).unwrap();
    db.execute_batch(RECEIPT_FIXTURE).unwrap();
    let decision = |id: &str, thread: &str| {
        db.execute(
            "INSERT INTO thread_decisions(id,thread,source,root,kind,prompt,choices,options)
             VALUES(?1,?2,?1,?1,'approval','Allow?','[]','{}')",
            [id, thread],
        )
        .unwrap();
    };
    decision("accepted", "child");
    let receipts = "SELECT request FROM bot_receipts WHERE status='waiting' ORDER BY request";
    assert_eq!(strings(&db, receipts), ["accepted"]);
    db.execute_batch("UPDATE thread_decisions SET state='answered' WHERE id='accepted';")
        .unwrap();
    assert!(strings(&db, receipts).is_empty());

    decision("cancelled", "child");
    decision("archived", "archive");
    db.execute_batch(
        "UPDATE tasks SET state='failed',interrupted=1 WHERE request='task';
         UPDATE threads SET archived=1 WHERE id='archive';
         UPDATE tasks SET state='ready' WHERE request='task';",
    )
    .unwrap();
    assert!(strings(&db, receipts).is_empty());
    assert_eq!(
        strings(
            &db,
            "SELECT id FROM thread_decisions WHERE state='cancelled' ORDER BY id"
        ),
        ["archived", "cancelled"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT cast(interrupted AS text) FROM tasks WHERE request='task'"
        ),
        ["0"]
    );

    db.execute_batch(
        "UPDATE creative_jobs SET state='failed',error='Failure';
         UPDATE creative_jobs SET state='failed',error='Repeated';
         UPDATE background_commands SET state='complete',code=0,output='Built';
         UPDATE bot_auto SET state='stopped';
         UPDATE bot_auto SET state='stopped';",
    )
    .unwrap();
    assert_eq!(
        strings(&db, "SELECT summary FROM async_results ORDER BY kind"),
        [
            "build · complete, exit 0\nBuilt",
            "Generation failed: Failure"
        ]
    );
    assert_eq!(
        strings(&db, "SELECT body FROM messages ORDER BY id"),
        ["Generation failed: Failure", "One\n\nTwo"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT m.body FROM messages m JOIN bot_report_batches b ON b.message=m.id"
        ),
        ["One\n\nTwo"]
    );
}

#[test]
fn v4_removes_exactly_the_eight_logic_triggers_without_changing_rows() {
    let root = tempdir().unwrap();
    let mut db = v3(&root);
    db.execute_batch(TASK_FIXTURE).unwrap();
    db.execute_batch(RECEIPT_FIXTURE).unwrap();
    let triggers = "SELECT name FROM sqlite_schema WHERE type='trigger' ORDER BY name";
    let before = strings(&db, triggers);
    for name in REMOVED {
        assert!(before.iter().any(|trigger| trigger == name), "{name}");
    }
    let kept: Vec<_> = before
        .into_iter()
        .filter(|name| !REMOVED.contains(&name.as_str()))
        .collect();
    s3b_apply(&mut db, &root, 4);
    assert_eq!(version(&db).unwrap(), 4);
    assert_eq!(strings(&db, triggers), kept);
    assert_eq!(kept.len(), 30);
    assert_eq!(
        strings(&db, "SELECT request FROM tasks ORDER BY request"),
        ["put-away", "task"]
    );
    assert_eq!(strings(&db, "SELECT state FROM creative_jobs"), ["queued"]);
    assert_eq!(
        strings(&db, "SELECT state FROM background_commands"),
        ["running"]
    );
    assert_eq!(strings(&db, "SELECT state FROM bot_auto"), ["running"]);
}

#[test]
fn v4_task_and_decision_transitions_match_v3_and_roll_back_together() {
    use crate::workspace::{
        model::{decisions, delegation, Mutation},
        transitions::immediate,
    };
    let root = tempdir().unwrap();
    let mut db = v3(&root);
    db.execute_batch(TASK_FIXTURE).unwrap();
    s3b_apply(&mut db, &root, 28);
    for (id, child) in [("cancelled", "child"), ("archived", "archive")] {
        immediate(&db, |tx| {
            decisions::open(
                tx,
                decisions::Opening::Card,
                rusqlite::params![id, child, id, id, "approval", "Allow?", "[]", "{}"],
            )
        })
        .unwrap();
    }
    let waiters = "SELECT request FROM bot_receipts WHERE state='waiting' ORDER BY request";
    assert_eq!(strings(&db, waiters), ["archived", "cancelled"]);
    db.execute_batch(
        "CREATE TEMP TRIGGER reject_decision BEFORE UPDATE OF state ON thread_decisions
         BEGIN SELECT raise(ABORT,'fixture stopped decision update'); END;",
    )
    .unwrap();
    assert!(delegation::stop(&db, "parent", "child")
        .unwrap_err()
        .contains("fixture stopped decision update"));
    assert_eq!(
        strings(&db, "SELECT state FROM tasks WHERE child_thread_id='child'"),
        ["ready"]
    );
    assert_eq!(strings(&db, waiters), ["archived", "cancelled"]);
    db.execute_batch("DROP TRIGGER temp.reject_decision")
        .unwrap();
    delegation::stop(&db, "parent", "child").unwrap();
    model::mutate(
        &mut db,
        Mutation::ArchiveThread {
            id: "archive".into(),
            archived: true,
        },
    )
    .unwrap();
    assert!(strings(&db, waiters).is_empty());
    assert_eq!(
        strings(
            &db,
            "SELECT id FROM thread_decisions WHERE state='cancelled' ORDER BY id"
        ),
        ["archived", "cancelled"]
    );

    db.execute_batch("UPDATE tasks SET interrupted=1 WHERE request='task'")
        .unwrap();
    immediate(&db, |tx| {
        delegation::set_state(tx, delegation::TaskChange::Reopen { child: "child" })
    })
    .unwrap();
    assert_eq!(
        strings(
            &db,
            "SELECT cast(interrupted AS text) FROM tasks WHERE request='task'"
        ),
        ["0"]
    );
}
