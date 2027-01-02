use super::*;

#[test]
fn s3c_swarm_keeps_board_and_member_after_thread_removal() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 24);
    db.execute_batch(
        "INSERT INTO swarm_boards(id,org_id,repo_root,title,created_at,lead_thread) VALUES
           ('board','personal','fixture','Board',1,'a'),
           ('solo','personal','fixture','Solo',2,'');
         INSERT INTO swarm_members(board_id,handle,thread_id,created_at,updated_at)
           VALUES('board','worker','a',1,2);",
    )
    .unwrap();
    s3b_apply(&mut db, &root, 25);
    assert_eq!(
        strings(&db, "SELECT id FROM swarm_boards WHERE lead_thread IS NULL"),
        ["solo"]
    );
    db.execute("DELETE FROM threads WHERE id='a'", []).unwrap();
    assert_eq!(
        strings(
            &db,
            "SELECT id FROM swarm_boards WHERE lead_thread IS NULL ORDER BY id"
        ),
        ["board", "solo"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT handle FROM swarm_members WHERE thread_id IS NULL"
        ),
        ["worker"]
    );
    assert!(strings(&db, "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND strict=0 AND name NOT LIKE 'sqlite_%'").is_empty());
}

#[test]
fn s3c_upgrades_threads_deleted_before_foreign_keys_were_added() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 18);
    db.execute_batch(
        "INSERT INTO routines(id,org,definition,enabled) VALUES('routine','team','{}',1);
         INSERT INTO routine_runs(id,routine,cause,due,thread,status) VALUES
           ('a','routine','clock:90',90,'a','succeeded'), ('b','routine','clock:91',91,'b','succeeded');
         INSERT INTO tickets(ticket,thread,org,space,project,kind,payload,card,expires,created) VALUES
           ('a','a','team','a',0,'fixture','{}','{}',99,90), ('b','b','team','b',0,'fixture','{}','{}',99,90);
         INSERT INTO tool_approvals(token,thread,call,expires) VALUES('a','a','{}',99), ('b','b','{}',99);
         INSERT INTO project_folder_cards(token,decision,target) VALUES('a','a','folder'), ('b','b','folder');
         INSERT INTO workflow_runs(id,artifact,org,thread,body,state) VALUES
           ('a','workflow','team','a','{}','done'), ('b','workflow','team','b','{}','done');
         INSERT INTO swarm_boards(id,org_id,repo_root,title,created_at,lead_thread) VALUES
           ('a','team','fixture','A',1,'a'), ('b','team','fixture','B',2,'b'), ('solo','team','fixture','Solo',3,'');
         INSERT INTO swarm_members(board_id,handle,thread_id,created_at,updated_at) VALUES
           ('a','a','a',1,2), ('b','b','b',1,2);
         UPDATE threads SET archived=1 WHERE id='a';
         DELETE FROM threads WHERE id='a' AND archived=1;",
    ).unwrap();

    for sql in [
        "SELECT id FROM routine_runs WHERE thread='a'",
        "SELECT ticket FROM tickets WHERE thread='a'",
        "SELECT token FROM tool_approvals WHERE thread='a'",
        "SELECT id FROM workflow_runs WHERE thread='a'",
        "SELECT id FROM swarm_boards WHERE lead_thread='a'",
        "SELECT handle FROM swarm_members WHERE thread_id='a'",
        "SELECT token FROM project_folder_cards WHERE token='a'",
    ] {
        assert_eq!(strings(&db, sql), ["a"], "{sql}");
    }
    assert!(strings(&db, "SELECT id FROM threads WHERE id='a'").is_empty());

    s3b_apply(&mut db, &root, 25);
    assert_eq!(version(&db).unwrap(), 25);
    for sql in [
        "SELECT ticket FROM tickets",
        "SELECT token FROM tool_approvals",
        "SELECT token FROM project_folder_cards",
        "SELECT id FROM workflow_runs",
    ] {
        assert_eq!(strings(&db, sql), ["b"], "{sql}");
    }
    assert_eq!(
        strings(
            &db,
            "SELECT id||':'||coalesce(thread,'NULL') FROM routine_runs ORDER BY id"
        ),
        ["a:NULL", "b:b"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT id||':'||coalesce(lead_thread,'NULL') FROM swarm_boards ORDER BY id"
        ),
        ["a:NULL", "b:b", "solo:NULL"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT handle||':'||coalesce(thread_id,'NULL') FROM swarm_members ORDER BY handle"
        ),
        ["a:NULL", "b:b"]
    );
    assert!(strings(&db, "PRAGMA foreign_key_check").is_empty());
}
