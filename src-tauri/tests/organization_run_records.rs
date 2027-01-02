use rusqlite::params;
use serde_json::json;
use t2e::{profile::ProfileRoot, workspace::model};
#[test]
fn completed_project_turns_create_one_automatic_record_and_expire_only_automatic_history() {
    t2e::clock::hold_at(1_781_492_400);
    let root = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,name,kind,org,path)VALUES('project','Demo','project','personal',?)",
        [project.path().to_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title)VALUES('thread','project','Test')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO memories(space_id,category,body)VALUES('project','run','handwritten')",
        [],
    )
    .unwrap();
    let request = model::Turn {
        id: "thread".into(),
        request: "synthetic-request".into(),
        text: "Provide a summary".into(),
    };
    model::turn(&mut db, &request, |_| Ok("Synthetic answer.".into())).unwrap();
    model::turn(&mut db, &request, |_| panic!("replay called runner")).unwrap();
    let count =
        |db: &rusqlite::Connection, q: &str| db.query_row(q, [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(count(&db, "SELECT COUNT(*) FROM automatic_run_records"), 1);
    db.execute(
        "UPDATE automatic_run_records SET created_at=unixepoch()-91*86400",
        [],
    )
    .unwrap();
    let profile = ProfileRoot(root.path().to_owned());
    profile
        .write("preferences", &json!({"runHistoryDays":0}))
        .unwrap();
    assert_eq!(count(&db, "SELECT COUNT(*) FROM memories"), 2);
    profile
        .write("preferences", &json!({"runHistoryDays":90}))
        .unwrap();
    assert_eq!(count(&db, "SELECT COUNT(*) FROM automatic_run_records"), 0);
    assert_eq!(
        db.query_row(
            "SELECT body FROM memories WHERE space_id=? AND category=?",
            params!["project", "run"],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "handwritten"
    );
    let second = model::Turn {
        request: "second".into(),
        ..request
    };
    model::turn(&mut db, &second, |_| Ok("Next result".into())).unwrap();
    db.execute(
        "UPDATE automatic_run_records SET created_at=unixepoch()-100*86400",
        [],
    )
    .unwrap();
    db.execute("UPDATE automatic_prune SET day=day-1", [])
        .unwrap();
    let third = model::Turn {
        request: "third".into(),
        ..second
    };
    model::turn(&mut db, &third, |_| Ok("Latest result".into())).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT group_concat(request) FROM automatic_run_records",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "third"
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM memories"), 2);
}
