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
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',0);").unwrap();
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
        |turn, options| {
            assert_eq!(options.tier.as_deref(),Some("build"));
            runs.push((turn.id.clone(), turn.request.clone()));
            model::database(home.path()).unwrap().execute(
                "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('ask',?1,?2,?2,'question','Which tone?','[]','{}')",
                params![turn.id, turn.request],
            )
            .map_err(err)?;
            Ok(())
        },
    )
    .unwrap();
    assert!(!advance::due(&db).unwrap().0);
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
      INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',0);").unwrap();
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
    handle(
        home.path(),
        "parent",
        act(json!({"op":"approve","id":id,"rev":body(&db,id)["rev"]})),
        &mut run,
    )
    .unwrap();
    assert_eq!(body(&db, id)["state"], "running");
    assert!(advance::due(&db).unwrap().1.is_empty());
    db.execute("UPDATE deliveries SET thread_id='parent'", [])
        .unwrap();
    assert!(advance::due(&db).unwrap().1.is_empty());
    db.execute("UPDATE deliveries SET state='done'", [])
        .unwrap();
    let reopened = model::database(home.path()).unwrap();
    let (_, actions) = advance::due(&reopened).unwrap();
    assert_eq!(actions.len(), 1);
    for (thread, action) in actions {
        handle(home.path(), &thread, action, &mut run).unwrap();
    }
    assert!(!advance::due(&reopened).unwrap().0);
    assert_eq!(runs, 2);
    assert_eq!(body(&db, id)["state"], "done");
}

#[test]
fn fan_out_retries_in_place_joins_and_wakes_once() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one'),('q','project','Site','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',0);").unwrap();
    let id = Uuid::new_v4();
    let draft = json!({"title":"Publish","steps":[
      {"id":"base","kind":"work","project":"p","title":"Base","after":[]},
      {"id":"left","kind":"work","project":"p","title":"Left","after":["base"]},
      {"id":"right","kind":"work","project":"q","title":"Right","after":["base"]},
      {"id":"join","kind":"work","project":"p","title":"Join","after":["left","right"]}
    ]});
    let act = |v| serde_json::from_value(v).unwrap();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"propose","id":id,"draft":draft,"options":{"runner":"claude","model":""}})),
        |_, _| panic!(),
    )
    .unwrap();
    let mut calls = Vec::new();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"approve","id":id,"rev":1})),
        |turn, _| {
            let label = turn.text.lines().next().unwrap();
            calls.push((label.to_string(), turn.id.clone()));
            if label == "Left" && calls.len() == 2 {
                let running = db
                    .query_row("SELECT count(*) FROM tasks WHERE state='ready'", [], |r| {
                        r.get::<_, i64>(0)
                    })
                    .unwrap();
                assert_eq!(running, 2);
                return Err("transient".into());
            }
            if label == "Join" {
                assert!(turn.text.contains("Left result") && turn.text.contains("Right result"));
            }
            db.execute(
                "INSERT INTO messages(thread_id,role,body) VALUES(?,'assistant',?)",
                params![turn.id, format!("{label} result")],
            )
            .unwrap();
            model::delegation::report(&db, &turn.id, &turn.request, "ok", "done")
        },
    )
    .unwrap();
    assert_eq!(
        calls.iter().map(|x| x.0.as_str()).collect::<Vec<_>>(),
        ["Base", "Left", "Right", "Left", "Join"]
    );
    assert_eq!(calls[1].1, calls[3].1);
    assert_eq!(body(&db, id)["state"], "done");
    let queue = model::followups::list(&db, "parent").unwrap();
    assert_eq!(queue.as_array().unwrap().len(), 1);
    assert!(queue[0]["text"].as_str().unwrap().contains("Publish"));
    assert!(queue[0]["text"]
        .as_str()
        .unwrap()
        .ends_with("\nCheck each step's result.\nReport only what was completed and what still needs checking.\nDo not start new work."));
}

#[test]
fn the_steps_of_a_flow_share_one_folder_and_work_steps_take_turns_in_it() {
    let home = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    crate::organizations::project_git::tests::repository(source.path());
    let db = model::database(home.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Release','one',?)",
        [source.path().to_str().unwrap()],
    )
    .unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',0);").unwrap();
    let id = Uuid::new_v4();
    let draft = json!({"title":"Ship","steps":[
      {"id":"write","kind":"work","project":"p","title":"Write","after":[]},
      {"id":"polish","kind":"work","project":"p","title":"Polish","after":[]},
      {"id":"plan","kind":"design","project":"p","title":"Plan","after":["write","polish"]}
    ]});
    let act = |v| serde_json::from_value(v).unwrap();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"propose","id":id,"draft":draft,"options":{"runner":"claude","model":""}})),
        |_, _| panic!(),
    )
    .unwrap();
    let place = |thread: &str| {
        crate::organizations::project_git::run_directory(
            &db,
            thread,
            Some(source.path().to_string_lossy().into_owned()),
        )
        .unwrap()
        .unwrap()
    };
    let mut seen: Vec<(String, String, String)> = Vec::new();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"approve","id":id,"rev":1})),
        |turn, options| {
            let label = turn.text.lines().next().unwrap().to_owned();
            let folder = place(&turn.id);
            let waiting: i64 = db
                .query_row("SELECT count(*) FROM tasks WHERE state='ready'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(waiting, 1, "{label} has the folder to itself");
            assert!(turn.text.contains(&folder), "{label} is told where to work");
            if label == "Polish" {
                assert!(
                    std::path::Path::new(&folder).join("Write.txt").is_file(),
                    "the earlier step's files are already there"
                );
            }
            std::fs::write(
                std::path::Path::new(&folder).join(format!("{label}.txt")),
                "made",
            )
            .unwrap();
            seen.push((label, folder, options.tier.clone().unwrap_or_default()));
            model::delegation::report(&db, &turn.id, &turn.request, "ok", "done")
        },
    )
    .unwrap();
    assert_eq!(
        seen.iter()
            .map(|s| (s.0.as_str(), s.2.as_str()))
            .collect::<Vec<_>>(),
        [
            ("Write", "build"),
            ("Polish", "build"),
            ("Plan", "design"),
            ("Review design", "review")
        ]
    );
    assert!(seen.iter().all(|s| s.1 == seen[0].1), "{seen:?}");
    assert!(seen[0].1.starts_with(
        home.path()
            .canonicalize()
            .unwrap()
            .join("worktrees")
            .to_str()
            .unwrap()
    ));
    assert!(
        !source.path().join("Write.txt").exists(),
        "the project folder is untouched"
    );
    assert_eq!(
        body(&db, id)["state"],
        "waiting",
        "whether to go on after the design is the user's call"
    );
    use crate::organizations::project_git;
    let steps = body(&db, id)["steps"].clone();
    let child = |n: usize| steps[n]["child"].as_str().unwrap().to_owned();
    let (write, polish) = (child(0), child(1));
    let branch = project_git::active_branch(&db, &write).unwrap();
    assert!(branch.is_some());
    assert_eq!(project_git::active_branch(&db, &polish).unwrap(), branch);
    let shown = project_git::handle(home.path(), &polish, "status", None).unwrap();
    assert_eq!(shown["active"], true);
    assert_eq!(shown["path"].as_str(), Some(seen[0].1.as_str()));
    project_git::handle(home.path(), &polish, "source", None).unwrap();
    assert_eq!(
        place(&write),
        source.path().to_string_lossy(),
        "leaving the folder from one step moves every step back to the project"
    );
    project_git::handle(home.path(), &polish, "isolate", None).unwrap();
    project_git::tests::commit_all(std::path::Path::new(&seen[0].1), "Steps");
    let archive = |which: &str| {
        db.execute(
            &format!("UPDATE threads SET archived=1 WHERE id IN ({which})"),
            [],
        )
        .unwrap();
        project_git::park_archived(home.path()).unwrap()
    };
    assert_eq!(archive(&format!("'{write}'")), 0);
    assert!(
        std::path::Path::new(&seen[0].1).exists(),
        "the folder stays while another step of the flow is still open"
    );
    assert_eq!(archive("SELECT child_thread_id FROM tasks"), 0);
    db.execute("UPDATE project_features SET last_active_at=0", [])
        .unwrap();
    assert_eq!(project_git::park_archived(home.path()).unwrap(), 1);
    assert!(!std::path::Path::new(&seen[0].1).exists());
}

#[test]
fn ready_workers_overlap_before_either_finishes() {
    let (a, from_a) = std::sync::mpsc::channel();
    let (b, from_b) = std::sync::mpsc::channel();
    let from_a = std::sync::Mutex::new(from_a);
    let from_b = std::sync::Mutex::new(from_b);
    let batch = ["a", "b"].map(|id| {
        (
            Turn {
                id: id.into(),
                request: id.into(),
                text: id.into(),
            },
            serde_json::from_value(json!({"runner":"claude","model":""})).unwrap(),
        )
    });
    let results = advance::parallel(batch.into(), |turn, _| {
        let (tx, rx) = if turn.id == "a" {
            (&a, &from_b)
        } else {
            (&b, &from_a)
        };
        tx.send(()).unwrap();
        rx.lock()
            .unwrap()
            .recv_timeout(std::time::Duration::from_secs(3))
            .map_err(err)
    });
    assert!(results.into_iter().all(|r| r.is_ok()));
}

#[test]
fn dependencies_require_prior_ids_and_design_approval_and_legacy_steps_remain_ordered() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',0);").unwrap();
    let draft = |steps: Value| {
        serde_json::from_value::<Draft>(json!({"title":"Plan","steps":steps})).unwrap()
    };
    for bad in [
        json!([{"kind":"user","title":"A","after":["future"]}]),
        json!([{"id":"x","kind":"user","title":"A"},{"id":"x","kind":"user","title":"B"}]),
    ] {
        assert!(new_steps(&db, "parent", &draft(bad)).is_err());
    }
    let steps=new_steps(&db,"parent",&draft(json!([{"id":"plan","kind":"design","project":"p","title":"Plan"},{"kind":"work","project":"p","title":"Build","after":["plan"]}]))).unwrap();
    assert_eq!(steps[3].dependencies, Some(vec![2]));
    let id = Uuid::new_v4();
    let old = json!({"id":id,"rev":1,"state":"running","options":{"runner":"claude","model":""},"draft":{"title":"Old","steps":[]},"steps":[{"kind":"user","title":"A","state":"pending"},{"kind":"user","title":"B","state":"pending"}]});
    db.execute(
        "INSERT INTO bot_flows VALUES(?,'parent',?)",
        params![id.to_string(), old.to_string()],
    )
    .unwrap();
    drop(db);
    let db = model::database(home.path()).unwrap();
    let flow = load(&db, "parent", id).unwrap();
    assert!(!advance::ready(&flow, 1));
}

#[test]
fn persistent_failure_stops_after_one_retry_without_waking_or_starting_dependents() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',0);").unwrap();
    let id = Uuid::new_v4();
    let draft = json!({"title":"Publish","steps":[{"kind":"work","project":"p","title":"Base"},{"kind":"work","project":"p","title":"Dependent"}]});
    let act = |v| serde_json::from_value(v).unwrap();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"propose","id":id,"draft":draft,"options":{"runner":"claude","model":""}})),
        |_, _| panic!(),
    )
    .unwrap();
    let mut attempts = vec![];
    drive_flow(
        home.path(),
        "parent",
        act(json!({"op":"approve","id":id,"rev":1})),
        |batch| {
            assert_eq!(batch.len(), 1);
            let turn = &batch[0].0;
            assert_eq!(turn.text, "Base");
            attempts.push((turn.id.clone(), turn.request.clone()));
            vec![Err("unavailable".into())]
        },
        || panic!("unexpected wake"),
    )
    .unwrap();
    assert_eq!(attempts.len(), 2);
    assert_eq!(attempts[0].0, attempts[1].0);
    assert_ne!(attempts[0].1, attempts[1].1);
    assert_eq!(body(&db, id)["state"], "failed");
    assert_eq!(body(&db, id)["steps"][1]["state"], "pending");
    assert_eq!(model::followups::list(&db, "parent").unwrap(), json!([]));
}

#[test]
fn p78_a4_inherited_lead_model_yields_to_design_then_review() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',0);").unwrap();
    let id = Uuid::new_v4();
    let act = |v| serde_json::from_value(v).unwrap();
    handle(home.path(),"parent",act(json!({"op":"propose","id":id,"draft":{"title":"Release","steps":[{"kind":"design","title":"Draft","project":"p"}]},"options":{"runner":"claude","model":"lead-picked","tier":"lead"}})),|_,_|panic!()).unwrap();
    let mut tiers = Vec::new();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"approve","id":id,"rev":body(&db,id)["rev"]})),
        |turn, opts| {
            assert_ne!(opts.model(), "lead-picked");
            tiers.push(opts.tier.unwrap());
            model::delegation::report(&db, &turn.id, &turn.request, "ok", "done")
        },
    )
    .unwrap();
    assert_eq!(tiers, ["design", "review"]);
    assert!(!advance::due(&db).unwrap().0);
}

#[test]
fn a_flow_waits_quietly_until_its_bot_has_a_free_seat() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',0);").unwrap();
    for key in ["one", "two", "three"] {
        model::delegation::create(&db, "parent", "p", "Other work", key).unwrap();
    }
    let id = Uuid::new_v4();
    let act = |v| serde_json::from_value(v).unwrap();
    handle(home.path(),"parent",act(json!({"op":"propose","id":id,"draft":{"title":"Release","steps":[{"kind":"work","title":"Draft","project":"p"}]},"options":{"runner":"claude","model":""}})),|_,_|panic!()).unwrap();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"approve","id":id,"rev":body(&db,id)["rev"]})),
        |_, _| panic!("no seat is free"),
    )
    .unwrap();
    let (pending, actions) = advance::due(&db).unwrap();
    assert!(pending && actions.is_empty());
    db.execute("UPDATE tasks SET state='done' WHERE request='one'", [])
        .unwrap();
    assert_eq!(advance::due(&db).unwrap().1.len(), 1);
}

#[test]
fn flow_step_handoff_emits_typed_packet_with_run_outcome_even_when_worker_chat_is_two_lines() {
    let home = tempfile::tempdir().unwrap();
    let db = model::database(home.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('p','project','Release','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',0);").unwrap();
    let id = Uuid::new_v4();
    let draft = json!({
        "title":"Packet flow",
        "steps":[
            {"kind":"work","project":"p","title":"Inspect build"},
            {"kind":"work","project":"p","title":"Publish release"}
        ]
    });
    let act = |v| serde_json::from_value(v).unwrap();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"propose","id":id,"draft":draft,"options":{"runner":"claude","model":""}})),
        |_, _| panic!(),
    )
    .unwrap();
    let mut step_prompts = Vec::new();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"approve","id":id,"rev":1})),
        |turn, _| {
            step_prompts.push(turn.text.clone());
            if step_prompts.len() == 1 {
                db.execute(
                    "INSERT INTO messages(thread_id,role,body) VALUES(?,'assistant','Build verified.')",
                    [&turn.id],
                )
                .unwrap();
                db.execute(
                    "INSERT INTO run_outcomes(thread_id,request,body) VALUES(?,?,?)",
                    params![
                        turn.id,
                        turn.request,
                        json!({
                            "source":"agent_report",
                            "status":"completed",
                            "summary":"All 42 checks passed on artifact v1.2",
                            "evidence":["cargo test 42/42"],
                            "remaining":[],
                            "evidenceKind":"direct",
                            "basis":"CI log"
                        })
                        .to_string()
                    ],
                )
                .unwrap();
            }
            model::delegation::report(&db, &turn.id, &turn.request, "Build verified.", "done")
        },
    )
    .unwrap();
    assert_eq!(step_prompts.len(), 2);
    let second = &step_prompts[1];
    let packet_line = second
        .split_once("Prior step result:\n")
        .map(|(_, rest)| rest.lines().next().unwrap_or(""))
        .unwrap();
    let parsed: Value = serde_json::from_str(packet_line).unwrap();
    assert_eq!(parsed["t2ePacket"], "flow_step_outcome/v1");
    assert_eq!(parsed["title"], "Inspect build");
    assert_eq!(parsed["outcome"]["t2ePacket"], "task_outcome/v1");
    assert_eq!(
        parsed["outcome"]["summary"],
        "All 42 checks passed on artifact v1.2"
    );
    assert_eq!(parsed["text"], "Build verified.");
}

#[test]
fn a_flow_step_adds_only_the_repositories_it_says_it_changes() {
    let home = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    for name in ["alpha", "beta"] {
        std::fs::create_dir(folder.path().join(name)).unwrap();
        crate::organizations::project_git::tests::repository(&folder.path().join(name));
    }
    let db = model::database(home.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','Release','one',?)",
        [folder.path().to_str().unwrap()],
    )
    .unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one');INSERT INTO threads(id,space_id,title)VALUES('parent','b','Plan');INSERT INTO bot_config(bot_id,autonomous)VALUES('b',0);").unwrap();
    let act = |v| serde_json::from_value(v).unwrap();
    let propose = |id: Uuid, steps: serde_json::Value| {
        handle(
            home.path(),
            "parent",
            act(
                json!({"op":"propose","id":id,"draft":{"title":"Ship","steps":steps},"options":{"runner":"claude","model":""}}),
            ),
            |_, _| panic!(),
        )
    };
    let Err(unknown) = propose(
        Uuid::new_v4(),
        json!([{"id":"x","kind":"work","project":"p","title":"X","after":[],"changes":["gamma"]}]),
    ) else {
        panic!("a repository the project does not have is refused")
    };
    assert!(unknown.contains("alpha, beta"), "{unknown}");

    let id = Uuid::new_v4();
    propose(
        id,
        json!([
            {"id":"look","kind":"work","project":"p","title":"Look","after":[],"changes":[]},
            {"id":"write","kind":"work","project":"p","title":"Write","after":["look"],"changes":["beta"]}
        ]),
    )
    .unwrap();
    let project = folder.path().to_string_lossy().into_owned();
    let mut seen: Vec<(String, String)> = Vec::new();
    handle(
        home.path(),
        "parent",
        act(json!({"op":"approve","id":id,"rev":1})),
        |turn, _| {
            let label = turn.text.lines().next().unwrap().to_owned();
            let place = crate::organizations::project_git::run_directory(
                &db,
                &turn.id,
                Some(project.clone()),
            )
            .unwrap()
            .unwrap();
            seen.push((label, place));
            model::delegation::report(&db, &turn.id, &turn.request, "ok", "done")
        },
    )
    .unwrap();
    assert_eq!(seen[0], ("Look".to_owned(), project.clone()));
    assert_eq!(seen[1].0, "Write");
    let shared = std::path::Path::new(&seen[1].1);
    assert!(shared.join("beta/example").is_file());
    assert!(!shared.join("alpha").exists());
}

#[test]
fn the_message_that_reports_a_finished_flow_follows_the_display_language() {
    use crate::language::Language;
    assert_eq!(
        super::advance::finished_report(Language::Korean, "Launch", 3),
        "플로우 ‘Launch’의 3개 단계가 끝났어요. 각 단계 결과를 확인하고 완료 내용과 남은 확인 사항만 사용자에게 보고하세요. 새 작업을 시작하지 마세요."
    );
    assert_eq!(
        super::advance::finished_report(Language::English, "Launch", 3),
        "All 3 steps of the flow \"Launch\" are done.\nCheck each step's result.\nReport only what was completed and what still needs checking.\nDo not start new work."
    );
    assert_eq!(
        super::advance::finished_report(Language::English, "Launch", 1),
        "The only step of the flow \"Launch\" is done.\nCheck its result.\nReport only what was completed and what still needs checking.\nDo not start new work."
    );
}
