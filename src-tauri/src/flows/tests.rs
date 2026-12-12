use super::*;
use crate::workspace::model;
use serde_json::json;
fn body(db: &Connection, id: Uuid) -> Value {
    let raw: String = db
        .query_row(
            "SELECT body FROM bot_flows WHERE id=?",
            [id.to_string()],
            |r| r.get(0),
        )
        .unwrap();
    serde_json::from_str(&raw).unwrap()
}
#[test]
fn a_step_that_asks_the_user_pauses_the_flow_and_continues_from_the_same_task() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot,autonomous)VALUES('b',0);").unwrap();
    let id = Uuid::new_v4();
    let act = |value: Value| -> Action { serde_json::from_value(value).unwrap() };
    handle(
        home.path(),
        "parent",
        act(json!({"op":"propose","id":id,"draft":{"title":"Release","steps":[{"kind":"work","title":"Draft the notes","project":"p","branch":null}]},"options":{"runner":"claude","model":"","effort":null}})),
        |_, _| panic!("a draft must not run"),
    )
    .unwrap();
    let mut runs = vec![];
    handle(
        home.path(),
        "parent",
        act(json!({"op":"approve","id":id,"rev":body(&db, id)["rev"]})),
        |turn, _| {
            runs.push((turn.id.clone(), turn.request.clone()));
            model::database(home.path()).unwrap().execute(
                "INSERT INTO thread_decisions(id,thread,source,root,kind,prompt,choices,options) VALUES('ask',?1,?2,?2,'question','Which tone?','[]','{}')",
                params![turn.id, turn.request],
            )
            .map_err(err)?;
            Ok(())
        },
    )
    .unwrap();
    let paused = body(&db, id);
    assert_eq!(paused["state"], "waiting");
    assert_eq!(paused["steps"][0]["state"], "running");
    assert!(paused["steps"][0]["error"].is_null());
    let resume = |db: &Connection| {
        handle(
            home.path(),
            "parent",
            act(json!({"op":"resume","id":id,"rev":body(db, id)["rev"]})),
            |_, _| panic!("the step must not run a second time"),
        )
        .unwrap();
    };
    resume(&db);
    assert_eq!(body(&db, id)["state"], "waiting");
    let (child, request) = runs[0].clone();
    db.execute(
        "UPDATE thread_decisions SET state='answered' WHERE id='ask'",
        [],
    )
    .unwrap();
    model::delegation::report(&db, &child, &request, "Notes drafted", "done").unwrap();
    resume(&db);
    let finished = body(&db, id);
    assert_eq!(finished["state"], "done");
    assert_eq!(finished["steps"][0]["state"], "done");
    assert_eq!(runs.len(), 1);
}

#[test]
fn completed_task_with_an_unsettled_delivery_defers_the_next_step() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');
      INSERT INTO threads(id,space,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot,autonomous)VALUES('b',0);").unwrap();
    let id = Uuid::new_v4();
    let act = |v| serde_json::from_value(v).unwrap();
    handle(home.path(),"parent",act(json!({"op":"propose","id":id,"draft":{"title":"Release","steps":[{"kind":"work","title":"Draft","project":"p"},{"kind":"work","title":"Review","project":"p"}]},"options":{"runner":"claude","model":""}})),|_,_|panic!()).unwrap();
    let mut runs = 0;
    let mut run = |turn: &Turn, _: Options| {
        runs += 1;
        model::delegation::report(&db, &turn.id, &turn.request, "ok", "done")?;
        if runs == 1 {
            db.execute(
                "INSERT INTO deliveries VALUES('active',?,'User turn','submitted')",
                [&turn.id],
            )
            .map_err(err)?;
        }
        Ok(())
    };
    for op in ["approve", "resume"] {
        handle(
            home.path(),
            "parent",
            act(json!({"op":op,"id":id,"rev":body(&db,id)["rev"]})),
            &mut run,
        )
        .unwrap();
        assert_eq!(body(&db, id)["state"], "waiting");
    }
    db.execute("UPDATE deliveries SET thread='parent'", [])
        .unwrap();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"resume","id":id,"rev":body(&db,id)["rev"]})),
        &mut run,
    )
    .unwrap();
    assert_eq!(body(&db, id)["state"], "waiting");
    db.execute("UPDATE deliveries SET state='done'", [])
        .unwrap();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"resume","id":id,"rev":body(&db,id)["rev"]})),
        &mut run,
    )
    .unwrap();
    assert_eq!(runs, 2);
    assert_eq!(body(&db, id)["state"], "done");
}
