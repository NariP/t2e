use super::*;

#[test]
fn performance_contract_wait_releases_capacity_and_resumes_once() -> Result<()> {
    use crate::jobs::resume;
    use crate::workspace::model::followups;
    use RunnerId::Codex;

    fn finish(db: &Connection, job: &Job) -> Result<()> {
        kit::finish(
            &Selected { db, id: &job.id },
            job,
            State::Succeeded,
            Value::Null,
            0,
        )
    }

    let mut db = Connection::open_in_memory().map_err(err)?;
    db.execute_batch(
        "PRAGMA foreign_keys=ON;
         CREATE TABLE spaces(id TEXT PRIMARY KEY,org TEXT,connected INTEGER);
         CREATE TABLE threads(id TEXT PRIMARY KEY,space TEXT,archived INTEGER);
         CREATE TABLE messages(thread TEXT,role TEXT,body TEXT,internal INTEGER NOT NULL DEFAULT 0,request TEXT);
         CREATE TABLE deliveries(thread TEXT,state TEXT);
         CREATE TABLE thread_decisions(thread TEXT,state TEXT);
         CREATE TABLE conversation_mail(target TEXT,state TEXT);
         INSERT INTO spaces VALUES('project','team',1);
         INSERT INTO threads VALUES('owner','project',0),('peer','project',0),('next','project',0);",
    ).map_err(err)?;
    db.execute_batch(crate::workspace::legacy_baseline::workspace::FOLLOWUPS)
        .map_err(err)?;
    crate::jobs::prepare_overview(&db)?;
    let options =
        serde_json::from_value(json!({"runner":Codex,"model":"","effort":null})).map_err(err)?;
    let target = WaitFor::Conversation { id: "peer".into() };
    let waiting = |db: &Connection| -> Result<i64> {
        db.query_row(
            "SELECT count(*) FROM run_jobs WHERE json_extract(record,'$.state')='waiting'",
            [],
            |row| row.get(0),
        )
        .map_err(err)
    };
    for id in ["owner", "peer", "next"] {
        let turn = Turn {
            id: id.into(),
            request: format!("job-{id}"),
            text: "test".into(),
        };
        enroll(&mut db, &turn, Codex, true, 10)?;
    }
    let owner = admit(&mut db, "job-owner", 10)?.unwrap();
    let peer = admit(&mut db, "job-peer", 10)?.unwrap();
    assert!(admit(&mut db, "job-next", 10)?.is_none());
    assert_eq!((active(&db, 10)?.len(), waiting(&db)?), (2, 0));

    wait_for(&mut db, &owner.id, &target, None, 11)?;
    resume::remember(&db, &owner.id, &options)?;
    assert_eq!((active(&db, 11)?.len(), waiting(&db)?), (1, 1));
    let next = admit(&mut db, "job-next", 11)?.unwrap();
    assert_eq!(active(&db, 11)?.len(), 2);
    finish(&db, &next)?;
    db.execute("INSERT INTO deliveries VALUES('peer','submitted')", [])
        .map_err(err)?;
    finish(&db, &peer)?;
    assert!(active(&db, 12)?.is_empty());
    assert_eq!(wake(&mut db, 12)?, 0);

    db.execute("UPDATE deliveries SET state='done' WHERE thread='peer'", [])
        .map_err(err)?;
    assert_eq!(wake(&mut db, 13)?, 1);
    assert_eq!((active(&db, 13)?.len(), waiting(&db)?), (0, 0));
    assert_eq!(resume::dispatchable(&mut db, 13)?, ["owner"]);
    assert!(resume::dispatchable(&mut db, 13)?.is_empty());
    let mut resumed = 0;
    followups::drain(
        &mut db,
        "owner",
        |db, turn, opts| {
            resumed += 1;
            assert_eq!(opts.runner, Codex);
            assert!(turn.text.contains("Conversation succeeded"));
            enroll(db, turn, opts.runner, false, 14)?;
            let job = admit(db, &turn.request, 14)?.unwrap();
            assert_eq!(active(db, 14)?.len(), 1);
            finish(db, &job)
        },
        || {},
    )?;
    assert_eq!(resumed, 1);
    signal(&mut db, &target, "duplicate", 15)?;
    assert_eq!(wake(&mut db, 15)?, 0);
    assert!(resume::dispatchable(&mut db, 200)?.is_empty());
    assert_eq!((active(&db, 15)?.len(), waiting(&db)?), (0, 0));
    Ok(())
}
