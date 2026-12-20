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

    let (_profile, mut db) = crate::test_support::profile_database();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('project','project','Project','team');
         INSERT INTO threads(id,space_id,title) VALUES
           ('owner','project','Owner'),('peer','project','Peer'),('next','project','Next');",
    )
    .map_err(err)?;
    crate::jobs::prepare_overview(&db)?;
    let options =
        serde_json::from_value(json!({"runner":Codex,"model":"","effort":null})).map_err(err)?;
    let target = WaitFor::Conversation { id: "peer".into() };
    let waiting = |db: &Connection| -> Result<i64> {
        db.query_row(
            "SELECT count(*) FROM run_jobs WHERE state='waiting'",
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
    db.execute("INSERT INTO deliveries(request,thread_id,text,state) VALUES('peer-run','peer','','submitted')", [])
        .map_err(err)?;
    finish(&db, &peer)?;
    assert!(active(&db, 12)?.is_empty());
    assert_eq!(wake(&mut db, 12)?, 0);

    db.execute(
        "UPDATE deliveries SET state='done' WHERE thread_id='peer'",
        [],
    )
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

#[test]
fn dispatch_leases_only_followups_in_active_threads() -> Result<()> {
    use crate::jobs::resume;
    let mut db = Connection::open_in_memory().map_err(err)?;
    crate::sqlite_trace::attach(&db);
    db.execute_batch(include_str!("../../schema.sql"))
        .map_err(err)?;
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Fixture','team');
         INSERT INTO threads(id,space_id,title,archived) VALUES
             ('active','p','Active',0),('archived','p','Archived',1);
         INSERT INTO followups(id,thread_id,text,options,rank) VALUES
             (1,'active','','{}',0),(2,'archived','','{}',0);
         INSERT INTO async_results(thread_id,kind,target,followup_id) VALUES
             ('active','fixture','a',1),('archived','fixture','b',2);
         INSERT INTO run_jobs(id,thread_id,record) VALUES
             ('a','active','{\"state\":\"waiting\",\"nextAt\":0}'),
             ('b','archived','{\"state\":\"waiting\",\"nextAt\":0}');
         INSERT INTO wait_resumes(job_id,options,followup_id) VALUES('a','{}',1),('b','{}',2);",
    )
    .map_err(err)?;

    assert_eq!(resume::dispatchable(&mut db, 100)?, ["active"]);
    for sql in [
        "SELECT lease FROM async_results ORDER BY target",
        "SELECT lease FROM wait_resumes ORDER BY job_id",
    ] {
        let mut query = db.prepare(sql).map_err(err)?;
        let leases = query
            .query_map([], |row| row.get::<_, i64>(0))
            .map_err(err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?;
        assert_eq!(leases, [220, 0], "{sql}");
    }
    Ok(())
}
