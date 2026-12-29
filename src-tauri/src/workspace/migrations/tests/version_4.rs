use super::*;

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
