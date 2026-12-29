use super::*;
use tempfile::tempdir;

fn action(db: &mut Connection, data: Value) -> Result<Value> {
    mutate(db, serde_json::from_value(data).unwrap())
}
fn lookup(db: &Connection, data: Value) -> Value {
    query(db, serde_json::from_value(data).unwrap()).unwrap()
}
#[test]
fn adding_the_saved_folder_again_continues_the_disconnected_project_with_its_conversations_and_attachments(
) {
    let profile = tempdir().unwrap();
    let folder = tempdir().unwrap();
    std::fs::write(folder.path().join("kept"), b"present").unwrap();
    let mut db = database(profile.path()).unwrap();
    let connect = json!({"kind":"connectProject","path":folder.path(),"org":"personal"});
    let project = action(&mut db, connect.clone()).unwrap();
    let key = project["id"].clone();
    assert_eq!(action(&mut db, connect.clone()).unwrap()["id"], key);
    assert!(action(
        &mut db,
        json!({"kind":"connectProject","path":folder.path(),"org":"company"})
    )
    .is_err());
    let thread = action(
        &mut db,
        json!({"kind":"newThread","space":key,"title":"Earlier work"}),
    )
    .unwrap()["id"]
        .clone();
    let thread_id = thread.as_str().unwrap();
    db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES(?1,'user','Keep this history')",
        [thread_id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO media_links(thread_id,digest,name) VALUES(?1,'digest','notes.txt')",
        [thread_id],
    )
    .unwrap();
    action(&mut db, json!({"kind":"disconnectProject","id":key})).unwrap();
    assert_eq!(lookup(&db, json!({"kind":"projects"})), json!([]));
    assert!(folder.path().join("kept").is_file());
    assert_eq!(action(&mut db, connect).unwrap()["id"], key);
    let threads = lookup(
        &db,
        json!({"kind":"threads","space":key,"search":"","archived":false}),
    );
    assert_eq!(threads.as_array().unwrap().len(), 1);
    assert_eq!(threads[0]["id"], thread);
    let kept: (i64, i64) = db
        .query_row(
            "SELECT (SELECT count(*) FROM messages WHERE thread_id=?1 AND body='Keep this history'),
                    (SELECT count(*) FROM media_links WHERE thread_id=?1 AND name='notes.txt')",
            [thread_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(kept, (1, 1));
}
#[test]
fn conversations_are_scoped_searchable_and_only_archived_ones_can_be_erased() {
    let profile = tempdir().unwrap();
    let folder = tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let project = action(
        &mut db,
        json!({"kind":"connectProject","path":folder.path(),"org":"personal"}),
    )
    .unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":project["id"],"title":"Review April changes"}),
    )
    .unwrap()["id"]
        .clone();
    action(&mut db, json!({"kind":"draft","id":id,"text":"unsent"})).unwrap();
    let other = action(
        &mut db,
        json!({"kind":"newThread","space":project["id"],"title":"Other"}),
    )
    .unwrap()["id"]
        .clone();
    drop(db);
    let mut db = database(profile.path()).unwrap();
    assert_eq!(
        lookup(&db, json!({"kind":"thread","id":id}))["draft"],
        "unsent"
    );
    assert_eq!(
        lookup(&db, json!({"kind":"thread","id":other}))["draft"],
        ""
    );
    assert!(action(&mut db, json!({"kind":"deleteThread","id":id})).is_err());
    let search = json!({"kind":"threads","space":project["id"],"search":"april","archived":false});
    assert_eq!(lookup(&db, search.clone()).as_array().unwrap().len(), 1);
    action(
        &mut db,
        json!({"kind":"archiveThread","id":id,"archived":true}),
    )
    .unwrap();
    assert_eq!(lookup(&db, search), json!([]));
    action(&mut db, json!({"kind":"deleteThread","id":id})).unwrap();
    assert!(query(
        &db,
        serde_json::from_value(json!({"kind":"thread","id":id})).unwrap()
    )
    .is_err());
}
#[test]
fn profile_and_bot_memory_remain_isolated() {
    let a = tempdir().unwrap();
    let b = tempdir().unwrap();
    let mut db = database(a.path()).unwrap();
    let bot = action(
        &mut db,
        json!({"kind":"newBot","name":"Editor","org":"team"}),
    )
    .unwrap()["id"]
        .clone();
    action(
        &mut db,
        json!({"kind":"botMemory","id":bot,"text":"line one\nline two"}),
    )
    .unwrap();
    assert!(action(
        &mut db,
        json!({"kind":"botMemory","id":bot,"text":"a".repeat(8001)})
    )
    .is_err());
    assert_eq!(
        lookup(&db, json!({"kind":"bots"}))[0]["memory"],
        "line one\nline two"
    );
    assert_eq!(
        lookup(&database(b.path()).unwrap(), json!({"kind":"bots"})),
        json!([])
    );
}
#[test]
fn dispatch_uses_thread_context_and_replaying_a_completed_request_never_calls_twice() {
    let profile = tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let thread = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Conversation"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let send = |request: &str, text: &str| Turn {
        id: thread.clone(),
        request: request.into(),
        text: text.into(),
    };
    let first = send("11111111-1111-4111-8111-111111111111", "Remember oranges");
    turn(&mut db, &first, |ctx| {
        assert!(ctx.prompt.contains("Remember oranges"));
        Ok("Noted.".into())
    })
    .unwrap();
    turn(&mut db, &first, |_| panic!("duplicate delivery")).unwrap();
    let second = send("22222222-2222-4222-8222-222222222222", "Which fruit?");
    turn(&mut db, &second, |ctx| {
        assert!(ctx.prompt.contains("Remember oranges"));
        assert!(ctx.prompt.contains("Noted."));
        Ok("Oranges".into())
    })
    .unwrap();
    let messages = lookup(&db, json!({"kind":"messages","id":thread}));
    assert_eq!(messages.as_array().unwrap().len(), 4);
    assert_eq!(messages[3]["text"], "Oranges");
    action(
        &mut db,
        json!({"kind":"feedback","id":messages[3]["id"],"rating":"up","feedback":"Correct"}),
    )
    .unwrap();
    assert_eq!(
        lookup(&db, json!({"kind":"messages","id":thread}))[3]["feedback"],
        "Correct"
    );
}
#[test]
fn an_unknown_delivery_result_keeps_the_request_and_does_not_silently_resubmit() {
    let profile = tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let thread = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Test"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let request = Turn {
        id: thread.clone(),
        request: "33333333-3333-4333-8333-333333333333".into(),
        text: "Hi".into(),
    };
    assert!(turn(&mut db, &request, |_| Err("Interrupted".into())).is_err());
    assert!(turn(&mut db, &request, |_| panic!("unexpected retry")).is_err());
    assert_eq!(
        lookup(&db, json!({"kind":"messages","id":thread}))[1]["text"],
        "Interrupted"
    );
}
#[test]
fn todays_conversations_stay_in_the_organization_where_they_started() {
    let profile = tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today:team","title":"Team planning"}),
    )
    .unwrap()["id"]
        .clone();
    action(&mut db,json!({"kind":"localExchange","id":id,"text":"organization list","answer":"Team, Personal"})).unwrap();
    assert_eq!(
        lookup(&db, json!({"kind":"messages","id":id}))[1]["text"],
        "Team, Personal"
    );
    assert_eq!(
        lookup(
            &db,
            json!({"kind":"threads","space":"today:personal","search":"","archived":false})
        ),
        json!([])
    );
}

#[test]
fn permission_is_per_thread_and_memory_is_scoped_to_the_selected_project() {
    let root = tempdir().unwrap();
    let a = tempdir().unwrap();
    let b = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let pa = action(
        &mut db,
        json!({"kind":"connectProject","org":"team","path":a.path()}),
    )
    .unwrap()["id"]
        .clone();
    let pb = action(
        &mut db,
        json!({"kind":"connectProject","org":"team","path":b.path()}),
    )
    .unwrap()["id"]
        .clone();
    let one = action(
        &mut db,
        json!({"kind":"newThread","space":pa,"title":"One"}),
    )
    .unwrap()["id"]
        .clone();
    let two = action(
        &mut db,
        json!({"kind":"newThread","space":pb,"title":"Two"}),
    )
    .unwrap()["id"]
        .clone();
    assert_eq!(
        lookup(&db, json!({"kind":"thread","id":one}))["permission"],
        "risky"
    );
    action(&mut db, json!({"kind":"permission","id":one,"mode":"ask"})).unwrap();
    assert_eq!(
        lookup(&db, json!({"kind":"thread","id":two}))["permission"],
        "risky"
    );
    let saved=action(&mut db,json!({"kind":"saveMemory","space":pa,"category":"decision","text":"Use a weekly report","id":null})).unwrap()["id"].clone();
    assert!(action(
        &mut db,
        json!({"kind":"saveMemory","space":pb,"category":"note","text":"Wrong project","id":saved})
    )
    .is_err());
    assert_eq!(
        lookup(&db, json!({"kind":"memories","space":pb})),
        json!([])
    );
    let run = Turn {
        id: one.as_str().unwrap().to_owned(),
        request: "memory-example".into(),
        text: "Summarize".into(),
    };
    turn(&mut db, &run, |ctx| {
        assert!(ctx.prompt.contains("Use a weekly report"));
        Ok("Done".into())
    })
    .unwrap();
    action(
        &mut db,
        json!({"kind":"deleteMemory","space":pa,"id":saved}),
    )
    .unwrap();
    let memories = lookup(&db, json!({"kind":"memories","space":pa}));
    assert_eq!(memories.as_array().unwrap().len(), 1);
    assert_eq!(memories[0]["category"], "run");
    assert_eq!(memories[0]["text"], "Summarize\nDone");
    assert_eq!(
        lookup(&db, json!({"kind":"memories","space":pb})),
        json!([])
    );
}

#[test]
fn s3a_project_memory_uses_organization_even_when_space_matches() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','team');
         INSERT INTO threads(id,space_id,title) VALUES('thread','p','Notes');
         INSERT INTO memories(id,space_id,org,scope_kind,category,body) VALUES
          (1,'p','team','project','note','Topic belongs to team'),
          (2,'p','personal','personal','note','Topic belongs to personal'),
          (3,'p','','project','note','Topic in legacy project memory');",
    )
    .unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"fixture"})).unwrap();
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    let result = memory_tools::apply(
        &tx,
        "thread",
        "request",
        "root",
        "```t2e-memory\n{\"op\":\"search\",\"query\":\"Topic\"}\n```",
        &opts,
    )
    .unwrap()
    .unwrap();
    assert!(result.body.contains("Topic belongs to team"));
    assert!(result.body.contains("Topic in legacy project memory"));
    assert!(!result.body.contains("Topic belongs to personal"));
    tx.rollback().unwrap();

    let list = lookup(&db, json!({"kind":"memories","space":"p"}));
    assert_eq!(
        list.as_array()
            .unwrap()
            .iter()
            .map(|row| row["id"].as_i64().unwrap())
            .collect::<Vec<_>>(),
        [3, 1]
    );
    assert!(action(
        &mut db,
        json!({"kind":"saveMemory","space":"p","category":"note","text":"Updated","id":2})
    )
    .is_err());
    assert!(action(&mut db, json!({"kind":"deleteMemory","space":"p","id":2})).is_err());
    assert_eq!(
        db.query_row("SELECT body FROM memories WHERE id=2", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "Topic belongs to personal"
    );
}
#[test]
fn journal_scopes_filters_completion_proof_and_saved_message_origin_survive_reopen() {
    let profile = tempdir().unwrap();
    let folder = tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let project = action(
        &mut db,
        json!({"kind":"connectProject","org":"personal","path":folder.path()}),
    )
    .unwrap()["id"]
        .clone();
    let thread = action(
        &mut db,
        json!({"kind":"newThread","space":project,"title":"Planning"}),
    )
    .unwrap()["id"]
        .clone();
    action(
        &mut db,
        json!({"kind":"localExchange","id":thread,"text":"progress","answer":"done"}),
    )
    .unwrap();
    let message = lookup(&db, json!({"kind":"messages","id":thread}))[1]["id"].clone();
    let entry=action(&mut db,json!({"kind":"saveEntry","entry":{"kind":"todo","id":null,"org":"personal","project":project,"day":"2028-02-29","tag":"finance","title":"Submit","body":"Attach receipt","source":message}})).unwrap()["id"].clone();
    let list = json!({"kind":"entries","org":"personal","project":project,"tag":"finance","start":"2028-02-01","end":"2028-02-29"});
    assert!(action(
        &mut db,
        json!({"kind":"completeEntry","id":entry,"evidence":""})
    )
    .is_err());
    action(
        &mut db,
        json!({"kind":"completeEntry","id":entry,"evidence":"receipt 18"}),
    )
    .unwrap();
    drop(db);
    let db = database(profile.path()).unwrap();
    let rows = lookup(&db, list.clone());
    assert_eq!(rows[0]["evidence"], "receipt 18");
    assert_eq!(rows[0]["sourceThread"], thread);
    let mut other = list;
    other["org"] = json!("company");
    assert_eq!(lookup(&db, other), json!([]));
}
#[test]
fn delegated_projects_obey_org_and_three_job_limit_and_report_to_origin() {
    let root = tempdir().unwrap();
    let folder = tempdir().unwrap();
    let foreign = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let add = |db: &mut Connection, org: &str, path: &std::path::Path| {
        action(db, json!({"kind":"connectProject","org":org,"path":path})).unwrap()["id"].clone()
    };
    let project = add(&mut db, "personal", folder.path());
    let other = add(&mut db, "elsewhere", foreign.path());
    let bot = action(
        &mut db,
        json!({"kind":"newBot","name":"Editor","org":"personal"}),
    )
    .unwrap()["id"]
        .clone();
    let parent = action(
        &mut db,
        json!({"kind":"newThread","space":bot,"title":"Reports"}),
    )
    .unwrap()["id"]
        .clone();
    let delegate = |db: &mut Connection, target: &Value, key: &str| {
        action(
            db,
            json!({"kind":"delegate","from":parent,"project":target,"text":"Prepare report","request":key}),
        )
    };
    assert!(delegate(&mut db, &other, "foreign").is_err());
    let first = delegate(&mut db, &project, "first").unwrap()["id"].clone();
    assert_eq!(delegate(&mut db, &project, "first").unwrap()["id"], first);
    delegate(&mut db, &project, "second").unwrap();
    delegate(&mut db, &project, "third").unwrap();
    assert!(delegate(&mut db, &project, "fourth").is_err());
    let run = Turn {
        id: first.as_str().unwrap().into(),
        request: "first".into(),
        text: "Prepare report".into(),
    };
    turn(&mut db, &run, |_| Ok("Report ready".into())).unwrap();
    let report = crate::today::bots::autonomy::claim(&mut db)
        .unwrap()
        .unwrap();
    assert_eq!(report.turn.id, parent);
    turn(&mut db, &report.turn, |_| Ok("Summary".into())).unwrap();
    let page = lookup(&db, json!({"kind":"messageFeed","id":parent}));
    assert_eq!(page["messages"].as_array().unwrap().len(), 1);
    assert_eq!(page["messages"][0]["text"], "Summary");
    assert_eq!(page["messages"][0]["reports"][0]["body"], "Report ready");
    assert!(delegate(&mut db, &project, "fourth").is_ok());
    assert_eq!(
        lookup(&db, json!({"kind":"relations","id":parent}))
            .as_array()
            .unwrap()
            .len(),
        4
    );
    assert_eq!(
        lookup(&db, json!({"kind":"relations","id":first}))[0]["parent"],
        parent
    );
}
#[test]
fn completed_assignment_archives_only_after_thirty_minutes() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let dir = tempdir().unwrap();
    let project = action(
        &mut db,
        json!({"kind":"connectProject","org":"personal","path":dir.path()}),
    )
    .unwrap()["id"]
        .clone();
    let origin = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Dispatch"}),
    )
    .unwrap()["id"]
        .clone();
    let child=action(&mut db,json!({"kind":"delegate","from":origin,"project":project,"request":"job","text":"Research"})).unwrap()["id"].clone();
    db.execute(
        "UPDATE tasks SET state='done',finished=9000 WHERE request='job'",
        [],
    )
    .unwrap();
    assert_eq!(delegation::archive_due(&db, 10799).unwrap(), 0);
    assert_eq!(delegation::archive_due(&db, 10800).unwrap(), 1);
    assert_eq!(delegation::archive_due(&db, 10801).unwrap(), 0);
    assert_eq!(
        lookup(
            &db,
            json!({"kind":"threads","space":project,"archived":true,"search":""})
        )[0]["id"],
        child
    );
}
#[test]
fn followups_are_editable_before_claim_and_failed_delivery_needs_an_explicit_retry() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let thread = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Queue"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let enqueue = |db: &mut Connection, text: &str| {
        action(db,json!({"kind":"queueMessage","id":thread,"text":text,"options":{"runner":"codex","model":"","effort":null}})).unwrap()["id"].clone()
    };
    let control = |db: &mut Connection, id: &Value, op: &str, text: &str| {
        action(
            db,
            json!({"kind":"queueControl","thread":thread,"id":id,"op":op,"text":text}),
        )
    };
    let first = enqueue(&mut db, "one");
    let second = enqueue(&mut db, "two");
    let third = enqueue(&mut db, "three");
    control(&mut db, &first, "hold", "").unwrap();
    control(&mut db, &second, "edit", "edited").unwrap();
    control(&mut db, &third, "first", "").unwrap();
    let item = followups::claim(&mut db, &thread).unwrap().unwrap();
    assert_eq!(json!(item.id), third);
    assert!(control(&mut db, &third, "delete", "").is_err());
    followups::finish(&db, &item, Err("failed")).unwrap();
    assert!(control(&mut db, &third, "first", "").is_err());
    let next = followups::claim(&mut db, &thread).unwrap().unwrap();
    assert_eq!(next.text, "edited");
    followups::finish(&db, &next, Ok(())).unwrap();
    assert!(followups::claim(&mut db, &thread).unwrap().is_none());
    control(&mut db, &third, "retry", "").unwrap();
    let retry = followups::claim(&mut db, &thread).unwrap().unwrap();
    assert_ne!(retry.request, item.request);
    control(&mut db, &first, "delete", "").unwrap();
}

#[test]
fn running_conversation_cannot_be_archived_before_reply_and_recovered_queue_never_resends_it() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Busy"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    action(&mut db,json!({"kind":"queueMessage","id":id,"text":"single","options":{"runner":"codex","model":"","effort":null}})).unwrap();
    let item = followups::claim(&mut db, &id).unwrap().unwrap();
    let run = Turn {
        id: id.clone(),
        request: item.request.clone(),
        text: item.text.clone(),
    };
    turn(&mut db, &run, |_| {
        let mut other = database(root.path())?;
        assert!(action(
            &mut other,
            json!({"kind":"archiveThread","id":id,"archived":true})
        )
        .is_err());
        Ok("Result".into())
    })
    .unwrap();
    drop(db);
    let db = database(root.path()).unwrap();
    followups::recover(&db, &id).unwrap();
    assert_eq!(followups::list(&db, &id).unwrap(), json!([]));
    assert_eq!(
        lookup(&db, json!({"kind":"messages","id":id}))
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn interrupted_delivery_has_visible_status_and_can_be_archived_without_resending() {
    let root = tempdir().unwrap();
    crate::profile::ProfileRoot(root.path().to_owned())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let mut db = database(root.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Interrupted"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    db.execute(
        "INSERT INTO deliveries VALUES ('unknown',?,'confirm','submitted')",
        [&id],
    )
    .unwrap();
    super::recover_interrupted(&mut db, &id).unwrap();
    super::recover_interrupted(&mut db, &id).unwrap();
    assert_eq!(
        lookup(&db, json!({"kind":"messages","id":id}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let body: String = db
        .query_row("SELECT body FROM messages WHERE thread_id=?", [&id], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(body.starts_with("실행이 중단됐어요."), "{body}");
    assert!(body.contains("\"label\":\"이어서 진행\""), "{body}");
    let r = Turn {
        id: id.clone(),
        request: "unknown".into(),
        text: "confirm".into(),
    };
    assert!(turn(&mut db, &r, |_| panic!(
        "uncertain requests cannot be resent"
    ))
    .is_err());
    action(
        &mut db,
        json!({"kind":"archiveThread","id":id,"archived":true}),
    )
    .unwrap();
}

#[test]
fn performance_contract_message_delta_transfers_only_new_or_edited_rows_and_no_change_fits_in_200_bytes(
) {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"History"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    for n in 0..500 {
        db.execute(
            "INSERT INTO messages(thread_id,role,body) VALUES(?,'assistant',?)",
            params![id, format!("Message {n}")],
        )
        .unwrap();
    }
    let sync = |db: &Connection, cursor: &Value| {
        lookup(
            db,
            json!({"kind":"messageFeed","id":id,"cursor":cursor,"before":null,"oldest":1}),
        )
    };
    let opened = sync(&db, &Value::Null);
    assert_eq!(opened["messages"].as_array().unwrap().len(), 50);
    assert!(opened.to_string().len() < 9000);
    let idle = sync(&db, &opened["cursor"]);
    assert_eq!(idle["messages"], json!([]));
    assert!(idle.to_string().len() < 200);
    let rows = db.total_changes();
    db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES(?,'assistant','One extra')",
        [&id],
    )
    .unwrap();
    assert_eq!(db.total_changes() - rows, 1);
    let delta = sync(&db, &idle["cursor"]);
    assert_eq!(delta["messages"].as_array().unwrap().len(), 1);
    assert!(delta.to_string().len() < 12000);
    action(
        &mut db,
        json!({"kind":"feedback","id":488,"rating":"up","feedback":"Great"}),
    )
    .unwrap();
    let rated = sync(&db, &delta["cursor"]);
    assert_eq!(rated["messages"].as_array().unwrap().len(), 1);
    assert_eq!(rated["messages"][0]["id"], 488);
    assert_eq!(rated["messages"][0]["feedback"], "Great");
    assert_eq!(sync(&db, &rated["cursor"])["messages"], json!([]));
}

#[test]
fn conversation_relay_is_idempotent_and_keeps_source_material_separate_from_the_question() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let mut new = |space: &str| {
        action(
            &mut db,
            json!({"kind":"newThread","space":space,"title":"Trial"}),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let from = new("today:one");
    let to = new("today:one");
    let other = new("today:two");
    action(
        &mut db,
        json!({"kind":"localExchange","id":from,"text":"Initial","answer":"LATEST"}),
    )
    .unwrap();
    let relay = |db: &mut Connection, target: &str, op: &str, key: &str| {
        action(
            db,
            json!({"kind":"relayMessage","source":from,"target":target,"action":op,"instruction":"Please check","request":key,"options":{"runner":"claude","model":"","effort":null}}),
        )
    };
    assert!(relay(&mut db, &other, "forward", "foreign").is_err());
    let first = relay(&mut db, &to, "forward", "same").unwrap();
    assert_eq!(relay(&mut db, &to, "forward", "same").unwrap(), first);
    assert!(relay(&mut db, &to, "ask", "same").is_err());
    let before = followups::list(&db, &to).unwrap();
    assert_eq!(before.as_array().unwrap().len(), 1);
    assert!(before[0]["text"].as_str().unwrap().contains("LATEST"));
    followups::drain(
        &mut db,
        &to,
        |db, turn, _| super::turn(db, turn, |_| Ok("Checked".into())),
        || {},
    )
    .unwrap();
    relay(&mut db, &to, "ask", "ask").unwrap();
    let asked = followups::list(&db, &to).unwrap();
    assert!(!asked[0]["text"].as_str().unwrap().contains("LATEST"));
    followups::drain(
        &mut db,
        &to,
        |db, turn, _| super::turn(db, turn, |_| Ok("No blockers".into())),
        || {},
    )
    .unwrap();
    assert!(lookup(&db, json!({"kind":"messages","id":from}))
        .as_array()
        .unwrap()
        .last()
        .unwrap()["text"]
        .as_str()
        .unwrap()
        .contains("No blockers"));
    assert_eq!(
        lookup(&db, json!({"kind":"messages","id":other})),
        json!([])
    );
}

#[test]
fn pending_question_releases_the_runner_and_one_valid_answer_resumes_it_in_the_same_thread() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today:studio","title":"Question"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let req = Turn {
        id: id.clone(),
        request: "story".into(),
        text: "We need a title".into(),
    };
    let opts: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"gemini","model":"model-a","effort":"low"}))
            .unwrap();
    super::turn_with_options(&mut db, &req, &opts, |_| {
        Ok(r#"```t2e-decision
{"kind":"question","prompt":"Choose the title","choices":["A","B"]}
```"#
            .into())
    })
    .unwrap();
    let filter = json!({"kind":"pendingDecisions","org":"studio","thread":id});
    let q = lookup(&db, filter.clone());
    let ticket = q[0]["id"].clone();
    assert_eq!(q[0]["prompt"], "Choose the title");
    assert_eq!(
        lookup(&db, json!({"kind":"pendingDecisions","org":"wrong"})),
        json!([])
    );
    let answer = |db: &mut Connection, input: &str| {
        action(
            db,
            json!({"kind":"answerDecision","id":ticket,"thread":id,"answer":input}),
        )
    };
    assert!(answer(&mut db, "C").is_err());
    answer(&mut db, "B").unwrap();
    answer(&mut db, "B").unwrap();
    assert!(answer(&mut db, "A").is_err());
    assert_eq!(lookup(&db, filter), json!([]));
    let mut sends = 0;
    followups::drain(
        &mut db,
        &id,
        |db, turn, same| {
            sends += 1;
            assert_eq!(
                serde_json::to_value(&same).unwrap(),
                serde_json::to_value(&opts).unwrap()
            );
            super::turn(db, turn, |ctx| {
                assert!(ctx.prompt.contains("Choose the title"));
                Ok("B it is".into())
            })
        },
        || {},
    )
    .unwrap();
    assert_eq!(sends, 1);
}

#[test]
fn retry_and_cancel_update_the_sender_delivery_receipt() {
    let dir = tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let mut new = || {
        action(
            &mut db,
            json!({"kind":"newThread","space":"today","title":"Mail"}),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let source = new();
    let target = new();
    let mail = |db: &mut Connection, key: &str| {
        action(
            db,
            json!({"kind":"relayMessage","source":source,"target":target,"instruction":"Any blockers?","action":"ask","request":key,"options":{"runner":"codex","model":"","effort":null}}),
        )
    };
    mail(&mut db, "first").unwrap();
    followups::drain(
        &mut db,
        &target,
        |_, _, _| Err("Slot unavailable".into()),
        || {},
    )
    .unwrap();
    let state = |db: &Connection| {
        lookup(db, json!({"kind":"relayReceipts","id":source}))[0]["state"].clone()
    };
    assert_eq!(state(&db), "failed");
    let control = |db: &mut Connection, op: &str| {
        let row = followups::list(db, &target).unwrap()[0]["id"].clone();
        action(
            db,
            json!({"kind":"queueControl","thread":target,"id":row,"op":op,"text":""}),
        )
    };
    control(&mut db, "retry").unwrap();
    followups::drain(
        &mut db,
        &target,
        |db, t, _| turn(db, t, |_| Ok("Clear".into())),
        || {},
    )
    .unwrap();
    assert_eq!(state(&db), "done");
    mail(&mut db, "second").unwrap();
    control(&mut db, "delete").unwrap();
    assert_eq!(state(&db), "cancelled");
}

#[test]
fn only_a_confirmed_subscription_limit_triggers_fallback_to_each_remaining_runner_once() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Quota"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let req = Turn {
        id: id.clone(),
        request: "turn".into(),
        text: "Review the draft".into(),
    };
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"claude-test","effort":"high"}))
            .unwrap();
    let failure = super::turn_with_options(&mut db, &req, &options, |_| {
        Err(crate::workspace::USAGE_LIMIT.into())
    });
    assert!(failure.is_err());
    let mut tries = Vec::new();
    followups::drain(
        &mut db,
        &id,
        |db, r, next| {
            tries.push(next.runner.name());
            assert_eq!(next.model, "");
            super::turn_with_options(db, r, &next, |_| Err(crate::workspace::USAGE_LIMIT.into()))
        },
        || {},
    )
    .unwrap();
    assert_eq!(tries, ["codex", "gemini"]);
    let rows = lookup(&db, json!({"kind":"messages","id":id}));
    assert_eq!(
        rows.as_array()
            .unwrap()
            .iter()
            .filter(|r| r["role"] == "user")
            .count(),
        1
    );
    assert!(rows
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["role"] == "system" && r["text"].as_str().unwrap().contains("Codex")));
    assert_eq!(
        followups::list(&db, &id).unwrap().as_array().unwrap().len(),
        1
    );
    let permanent = Turn {
        id: id.clone(),
        request: "auth-failed".into(),
        text: "Draft".into(),
    };
    assert!(
        super::turn_with_options(&mut db, &permanent, &options, |_| Err(
            "Authentication failed".into()
        ))
        .is_err()
    );
    assert_eq!(
        followups::list(&db, &id).unwrap().as_array().unwrap().len(),
        1
    );
}

#[test]
fn compaction_preserves_visible_history_and_commits_only_successful_prefixes() {
    let profile = tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today:personal","title":"Checkpoint"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let request = |key: &str, text: &str| Turn {
        id: id.clone(),
        request: key.into(),
        text: text.into(),
    };
    for (key, input, output) in [
        ("a", "Unique raw opening", "We agreed to use apples"),
        ("b", "Colour?", "Green"),
    ] {
        turn(&mut db, &request(key, input), |_| Ok(output.into())).unwrap();
    }
    turn(&mut db, &request("shrink", "/compact"), |ctx| {
        assert!(ctx.prompt.contains("We agreed to use apples"));
        assert!(ctx.prompt.contains("Summarize"));
        Ok("Green apples selected".into())
    })
    .unwrap();
    drop(db);
    let mut db = database(profile.path()).unwrap();
    turn(&mut db, &request("next", "Continue"), |ctx| {
        assert!(ctx.prompt.contains("Green apples selected"));
        assert!(!ctx.prompt.contains("Unique raw opening"));
        Ok("Fresh reply".into())
    })
    .unwrap();
    assert!(turn(&mut db, &request("stronger", "/compact"), |_| Err(
        "unavailable".into()
    ))
    .is_err());
    turn(&mut db, &request("verify", "Proceed"), |ctx| {
        assert!(ctx.prompt.contains("Green apples selected"));
        assert!(ctx.prompt.contains("Fresh reply"));
        Ok("done".into())
    })
    .unwrap();
    assert!(lookup(&db, json!({"kind":"messages","id":id}))
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["text"] == "Unique raw opening"));
}

#[test]
fn renderer_summary_and_first_send_retries_use_one_conversation() {
    let profile = tempdir().unwrap();
    let mut db = database(profile.path()).unwrap();
    let submit = json!({"kind":"submissionThread","space":"today:personal","request":"fixture-id","title":"Fixture conversation"});
    let first = action(&mut db, submit.clone()).unwrap();
    assert_eq!(action(&mut db, submit).unwrap(), first);
    assert!(action(&mut db, json!({"kind":"submissionThread","space":"today:another","request":"fixture-id","title":"Fixture conversation"})).is_err());
    action(&mut db,json!({"kind":"localExchange","id":first["id"],"text":"private fixture body","answer":"fixture reply"})).unwrap();
    let list = conditional_query(&db, Query::RendererIndex, true, None).unwrap();
    assert_eq!(list["rows"]["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(list["rows"]["sessions"][0]["org"], "personal");
    assert!(!list.to_string().contains("private fixture body"));
    assert_eq!(
        conditional_query(&db, Query::RendererIndex, true, list["revision"].as_str()).unwrap(),
        json!({"revision":list["revision"]})
    );
}

#[test]
fn an_agent_run_is_not_told_to_use_blocks_that_tools_replace() {
    let home = tempfile::tempdir().unwrap();
    let mut db = database(home.path()).unwrap();
    let thread = mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Conversation"}))
            .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let request = Turn {
        id: thread,
        request: "44444444-4444-4444-8444-444444444444".into(),
        text: "Plan the week".into(),
    };
    turn(&mut db, &request, |ctx| {
        let preface = &ctx.agent.as_ref().unwrap().preface;
        assert!(!preface.contains("t2e-decision"));
        assert!(!preface.contains("t2e-memory"));
        assert!(preface.contains("t2e-browser-request"));
        assert!(preface.contains("t2e-chrome-import"));
        assert!(preface.contains("Do not create a git worktree inside the project folder."));
        assert!(ctx.prompt.contains("t2e-decision"));
        Ok("Planned.".into())
    })
    .unwrap();
}

#[test]
fn an_unpicked_model_comes_from_the_tier_table() {
    let home = tempfile::tempdir().unwrap();
    let root = crate::profile::ProfileRoot(home.path().to_owned());
    root.write(
        "preferences",
        &json!({
            "tiers":{"build":{"codex":{"model":"gpt-build","effort":"high"}}},
            "models":{"codex":"gpt-default"},
            "efforts":{"codex":"low"}
        }),
    )
    .unwrap();
    let blank: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let built = blank.clone().with_tier(home.path(), "build");
    assert_eq!(built.model(), "gpt-build");
    assert_eq!(built.effort_name(), Some("high"));
    let lead = blank.clone().with_tier(home.path(), "lead");
    assert_eq!(lead.model(), "gpt-6-sol");
    assert_eq!(lead.effort_name(), Some("high"));
    let picked: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"codex","model":"gpt-picked","effort":"max"}))
            .unwrap();
    let kept = picked.with_tier(home.path(), "build");
    assert_eq!(
        (kept.model(), kept.effort_name()),
        ("gpt-picked", Some("max"))
    );
    let empty = tempfile::tempdir().unwrap();
    let plain = blank.with_tier(empty.path(), "light");
    assert_eq!(
        (plain.model(), plain.effort_name()),
        ("gpt-6-luna", Some("low"))
    );
    let claude: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let review = claude.clone().with_tier(empty.path(), "review");
    assert_eq!(
        (review.model(), review.effort_name()),
        ("opus", Some("medium"))
    );
    let light = claude.with_tier(empty.path(), "light");
    assert_eq!((light.model(), light.effort_name()), ("haiku", None));
}

#[test]
fn a_run_gets_saved_notes_within_budget_and_no_run_records() {
    let home = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut db = database(home.path()).unwrap();
    let project = mutate(
        &mut db,
        serde_json::from_value(
            json!({"kind":"connectProject","path":folder.path(),"org":"personal"}),
        )
        .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let thread = mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":project,"title":"Notes"}))
            .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    db.execute(
        "INSERT INTO memories(space_id,category,body) VALUES(?,'decision','Ship on Thursdays')",
        [&project],
    )
    .unwrap();
    for n in 0..20 {
        db.execute(
            "INSERT INTO memories(space_id,category,body) VALUES(?,'run',?)",
            params![project, format!("Run record {n}")],
        )
        .unwrap();
    }
    for _ in 0..6 {
        db.execute(
            "INSERT INTO memories(space_id,category,body) VALUES(?,'note',?)",
            params![project, "x".repeat(3000)],
        )
        .unwrap();
    }
    for (namespace, archived, body) in [
        ("do_not", 0, "Never deploy on Fridays"),
        ("fact", 1, "Old archived decision"),
    ] {
        db.execute(
            "INSERT INTO memories(space_id,category,body,namespace,archived) VALUES(?,'decision',?,?,?)",
            params![project, body, namespace, archived],
        )
        .unwrap();
    }
    db.execute(
        "INSERT INTO memories(space_id,category,body) VALUES(?,'note','Newest note')",
        [&project],
    )
    .unwrap();
    let request = Turn {
        id: thread,
        request: "55555555-5555-4555-8555-555555555555".into(),
        text: "What did we decide?".into(),
    };
    turn(&mut db, &request, |ctx| {
        let sections = &ctx.agent.as_ref().unwrap().memory;
        let memory = &sections
            .iter()
            .find(|(name, _)| *name == "pinned_notes")
            .unwrap()
            .1;
        assert!(memory.chars().count() <= 1000);
        assert!(memory.contains("Ship on Thursdays"));
        assert!(memory.find("Ship on Thursdays") < memory.find("Newest note"));
        assert!(memory.contains("Newest note"));
        assert!(memory.contains("memory_list"));
        for absent in ["Run record", "Never deploy", "Old archived"] {
            assert!(!memory.contains(absent), "{absent}");
        }
        Ok("Thursdays.".into())
    })
    .unwrap();
}

#[test]
fn compact_on_a_live_runner_session_uses_the_runner_s_own_compaction() {
    let home = tempfile::tempdir().unwrap();
    let mut db = database(home.path()).unwrap();
    let id = mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"newThread","space":"today","title":"Long"})).unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let request = |key: &str, text: &str| Turn {
        id: id.clone(),
        request: key.into(),
        text: text.into(),
    };
    turn(&mut db, &request("first", "Plan the release"), |_| {
        Ok("Planned".into())
    })
    .unwrap();
    db.execute(
        "INSERT INTO thread_sessions(thread_id,runner,remote) VALUES(?,'claude','remote-1')",
        [&id],
    )
    .unwrap();
    turn(&mut db, &request("shrink", "/compact"), |ctx| {
        let agent = ctx
            .agent
            .as_ref()
            .expect("compaction runs in the runner session");
        assert_eq!(agent.message, "/compact");
        Ok(String::new())
    })
    .unwrap();
    let texts = lookup(&db, json!({"kind":"messages","id":id}));
    let last = texts.as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["role"], "system");
    assert_eq!(last["text"], "Compacted the chat context.");
    crate::profile::ProfileRoot(home.path().into())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    turn(&mut db, &request("shrink-again", "/compact"), |_| {
        Ok(String::new())
    })
    .unwrap();
    let texts = lookup(&db, json!({"kind":"messages","id":id}));
    let last = texts.as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["text"], "대화 맥락을 압축했어요.");
    let checkpoints: i64 = db
        .query_row(
            "SELECT count(*) FROM thread_checkpoints WHERE thread_id=?",
            [&id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(checkpoints, 0);
}

#[test]
fn a_limit_moves_to_the_next_installed_runner_with_a_continue_prompt() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    for (from, to) in [("codex", "gemini"), ("gemini", "claude")] {
        let id = action(
            &mut db,
            json!({"kind":"newThread","space":"today","title":from}),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let req = Turn {
            id: id.clone(),
            request: format!("turn-{from}"),
            text: "Review the draft".into(),
        };
        let options: crate::workspace::Options =
            serde_json::from_value(json!({"runner":from,"model":"","effort":null})).unwrap();
        assert!(super::turn_with_options(&mut db, &req, &options, |_| {
            Err(crate::workspace::USAGE_LIMIT.into())
        })
        .is_err());
        let queued = followups::list(&db, &id).unwrap();
        assert_eq!(queued.as_array().unwrap().len(), 1, "{from}");
        assert_eq!(
            queued[0]["text"],
            super::fallback::continue_prompt(crate::language::Language::English)
        );
        let runner: String = db
            .query_row(
                "SELECT json_extract(options,'$.runner') FROM followups WHERE thread_id=?",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(runner, to);
    }
}

#[test]
fn fallback_strategy_skips_unready_runners_and_respects_disabled_strategy() {
    struct MapReadiness {
        claude: bool,
        codex: bool,
        gemini: bool,
    }
    impl super::fallback::RunnerReadiness for MapReadiness {
        fn is_ready(
            &self,
            _: Option<&std::path::Path>,
            runner: crate::onboarding::RunnerId,
        ) -> bool {
            match runner {
                crate::onboarding::RunnerId::Claude => self.claude,
                crate::onboarding::RunnerId::Codex => self.codex,
                crate::onboarding::RunnerId::Gemini => self.gemini,
            }
        }
    }

    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Fallback"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let turn_req = Turn {
        id: id.clone(),
        request: "turn-strategy".into(),
        text: "Continue please".into(),
    };
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();

    let disabled = super::fallback::DisabledFallbackStrategy;
    assert_eq!(
        super::fallback::plan_with_strategy(&db, &turn_req, &turn_req.request, &options, &disabled)
            .unwrap(),
        None
    );

    let skip_codex = super::fallback::ActiveProfileCrossRunnerStrategy::new(MapReadiness {
        claude: true,
        codex: false,
        gemini: true,
    });
    let planned = super::fallback::plan_with_strategy(
        &db,
        &turn_req,
        &turn_req.request,
        &options,
        &skip_codex,
    )
    .unwrap()
    .unwrap();
    assert!(planned.contains("Gemini"), "{planned}");
    let runner: String = db
        .query_row(
            "SELECT json_extract(options,'$.runner') FROM followups WHERE thread_id=?",
            [&id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(runner, "gemini");
}

#[test]
fn the_reply_is_saved_while_a_background_job_process_holds_a_write_on_the_profile() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Jobs"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let req = Turn {
        id: id.clone(),
        request: "jobs".into(),
        text: "Start the jobs".into(),
    };
    let opts: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let mut job = None;
    super::turn_with_options(&mut db, &req, &opts, |_| {
        let other = database(root.path())?;
        other.execute_batch("BEGIN IMMEDIATE").map_err(error)?;
        job = Some(std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            other.execute_batch("COMMIT").unwrap();
        }));
        Ok("Jobs started".into())
    })
    .unwrap();
    job.unwrap().join().unwrap();
    let rows = lookup(&db, json!({"kind":"messages","id":id}));
    assert_eq!(
        rows.as_array().unwrap().last().unwrap()["text"],
        "Jobs started"
    );
}

#[test]
fn a_sent_attachment_stays_with_its_message_after_reopening() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Files"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let png = b"\x89PNG\r\n\x1a\nimage";
    let stored =
        crate::storage::media::store(&mut db, &id, "shot.png", std::io::Cursor::new(png.to_vec()))
            .unwrap();
    let notes = crate::storage::media::store(
        &mut db,
        &id,
        "notes.txt",
        std::io::Cursor::new(b"alpha".to_vec()),
    )
    .unwrap();
    let req = Turn {
        id: id.clone(),
        request: "files".into(),
        text: "Look at this".into(),
    };
    let opts: crate::workspace::Options = serde_json::from_value(json!({
        "runner":"codex","model":"","effort":null,
        "attachments":[{"digest":stored.digest,"name":"shot.png"},{"digest":notes.digest,"name":"notes.txt"}]
    }))
    .unwrap();
    super::turn_with_options(&mut db, &req, &opts, |_| Ok("Seen".into())).unwrap();
    drop(db);
    let db = database(root.path()).unwrap();
    let rows = lookup(&db, json!({"kind":"messages","id":id}));
    let sent = rows
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["role"] == "user")
        .unwrap();
    assert_eq!(
        sent["attachments"],
        json!([
            {"id":stored.digest,"name":"shot.png","mime":"image/png","size":png.len()},
            {"id":notes.digest,"name":"notes.txt","mime":"application/octet-stream","size":5}
        ])
    );
    let page = super::feed::page(&db, &id, None, None, None).unwrap();
    assert_eq!(page["messages"][0]["attachments"], sent["attachments"]);
    let reply = rows
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["role"] == "assistant")
        .unwrap();
    assert_eq!(reply["attachments"], json!([]));
}

#[test]
fn a_peer_review_run_reaches_the_runner_read_only() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Changes"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    db.execute_batch(crate::workspace::legacy_baseline::workspace::PEER_REVIEWS)
        .unwrap();
    db.execute(
        "INSERT INTO peer_reviews(request,thread_id,selection,snapshot,stage) VALUES('rev',?,'[]','diff','first')",
        [&id],
    )
    .unwrap();
    let opts: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    let mut seen = vec![];
    for request in ["rev-first", "plain"] {
        let req = Turn {
            id: id.clone(),
            request: request.into(),
            text: "Look at the change".into(),
        };
        super::turn_with_options(&mut db, &req, &opts, |ctx| {
            seen.push(ctx.agent.map(|a| a.read_only));
            Ok("Done".into())
        })
        .unwrap();
    }
    assert_eq!(seen, vec![Some(true), Some(false)]);
}

fn queued_request(db: &Connection, id: &Value) -> String {
    db.query_row(
        "SELECT request FROM followups WHERE id=?",
        [id.as_i64()],
        |r| r.get(0),
    )
    .unwrap()
}
#[test]
fn messages_and_queued_items_carry_the_request_the_screen_sent() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let thread = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Requests"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let direct = Turn {
        id: thread.clone(),
        request: "a5f0c7f2-2d1b-4c55-9e57-3a1b2c3d4e5f".into(),
        text: "Start".into(),
    };
    turn(&mut db, &direct, |_| Ok("Started".into())).unwrap();
    let submitted = "0b6f1f3e-5a43-4d3c-8a0e-6f7e8d9c0b1a";
    let row = action(
        &mut db,
        json!({"kind":"queueSubmission","thread":thread,"request":submitted,"text":"Later","first":false,"attachments":[]}),
    )
    .unwrap()["id"]
        .clone();
    let plain = action(&mut db,json!({"kind":"queueMessage","id":thread,"text":"Plain","options":{"runner":"codex","model":"","effort":null}})).unwrap()["id"].clone();
    assert_ne!(queued_request(&db, &row), submitted);
    let listed = followups::list(&db, &thread).unwrap();
    assert_eq!(listed[0]["request"], submitted);
    assert_eq!(listed[1]["request"], json!(queued_request(&db, &plain)));
    let plain_request = queued_request(&db, &plain);
    followups::drain(
        &mut db,
        &thread,
        |db, turn, options| turn_with_options(db, turn, &options, |_| Ok("Done".into())),
        || {},
    )
    .unwrap();
    let messages = lookup(&db, json!({"kind":"messages","id":thread}));
    let users: Vec<(Value, Value)> = messages
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["role"] == "user")
        .map(|m| (m["text"].clone(), m["request"].clone()))
        .collect();
    assert_eq!(
        users,
        vec![
            (json!("Start"), json!(direct.request)),
            (json!("Later"), json!(submitted)),
            (json!("Plain"), json!(plain_request)),
        ]
    );
    assert!(messages
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["role"] != "user")
        .all(|m| m.get("request") == Some(&Value::Null)));
    let page = super::feed::page(&db, &thread, None, None, None).unwrap();
    assert_eq!(page["messages"][2]["request"], submitted);
    let reused = action(&mut db,json!({"kind":"queueMessage","id":thread,"text":"Again","options":{"runner":"codex","model":"","effort":null}})).unwrap()["id"].clone();
    assert_eq!(
        followups::list(&db, &thread).unwrap()[0]["request"],
        json!(queued_request(&db, &reused))
    );
}
#[test]
fn an_interrupted_queue_delivery_is_explained_in_korean() {
    interrupted_queue_delivery(
        "ko",
        "전달이 중단됐어요. 대화를 확인한 뒤 다시 시도해 주세요.",
    );
}
#[test]
fn an_interrupted_queue_delivery_is_explained_in_english() {
    interrupted_queue_delivery(
        "en",
        "Sending was interrupted. Check the chat, then try again.",
    );
}
fn interrupted_queue_delivery(language: &str, expected: &str) {
    let root = tempdir().unwrap();
    crate::profile::ProfileRoot(root.path().to_owned())
        .write("onboarding", &json!({ "language": language }))
        .unwrap();
    let mut db = database(root.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Cut"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    action(&mut db,json!({"kind":"queueMessage","id":id,"text":"single","options":{"runner":"codex","model":"","effort":null}})).unwrap();
    followups::claim(&mut db, &id).unwrap().unwrap();
    followups::recover(&db, &id).unwrap();
    let listed = followups::list(&db, &id).unwrap();
    assert_eq!(listed[0]["state"], "failed");
    assert_eq!(listed[0]["error"], expected);
}
#[test]
fn calendar_request_does_not_inject_t2e_calendar_block_instructions() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let id = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Cal"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    turn(
        &mut db,
        &Turn {
            id,
            request: "req-cal-no-block".into(),
            text: "내일 캘린더 일정 추가해줘".into(),
        },
        |ctx| {
            assert!(!ctx.prompt.contains("t2e-calendar"));
            assert!(!ctx.agent.as_ref().unwrap().preface.contains("t2e-calendar"));
            Ok("ok".into())
        },
    )
    .unwrap();
}
#[test]
fn p0_foundation_migrates_memories_fts5_context_sections_and_open_threads() {
    let root = tempdir().unwrap();
    {
        let db = rusqlite::Connection::open(root.path().join("workspace.sqlite3")).unwrap();
        db.execute_batch(
            "CREATE TABLE spaces(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))), kind TEXT NOT NULL, name TEXT NOT NULL, org TEXT NOT NULL, path TEXT UNIQUE, connected INTEGER NOT NULL DEFAULT 1, memory TEXT NOT NULL DEFAULT '');
            CREATE TABLE threads(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))), space TEXT NOT NULL REFERENCES spaces(id),title TEXT NOT NULL,draft TEXT NOT NULL DEFAULT '',archived INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE memories(id INTEGER PRIMARY KEY,space TEXT NOT NULL REFERENCES spaces(id), category TEXT NOT NULL CHECK(category IN ('note','run','decision','observation')),body TEXT NOT NULL);
            INSERT INTO spaces(id,kind,name,org) VALUES('proj-1','project','DemoProject','personal');
            INSERT INTO threads(id,space,title) VALUES('t-1','proj-1','First');
            INSERT INTO memories(id,space,category,body) VALUES(1,'proj-1','decision','Prefer billing refund verification before automatic cancellation for monthly plans.');",
        )
        .unwrap();
    }
    let db = database(root.path()).unwrap();
    let cols: Vec<String> = {
        let mut stmt = db
            .prepare("SELECT name FROM pragma_table_info('memories')")
            .unwrap();
        stmt.query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
    };
    for required in [
        "org",
        "scope_kind",
        "namespace",
        "certainty",
        "source_ref",
        "excerpt",
        "archived",
        "revision",
    ] {
        assert!(
            cols.iter().any(|c| c == required),
            "missing column {required}"
        );
    }
    let (org, scope_kind, namespace, certainty, excerpt, archived, revision): (
        String,
        String,
        String,
        String,
        String,
        i64,
        i64,
    ) = db
        .query_row(
            "SELECT org, scope_kind, namespace, certainty, excerpt, archived, revision FROM memories WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .unwrap();
    assert_eq!(org, "personal");
    assert_eq!(scope_kind, "project");
    assert_eq!(namespace, "fact");
    assert_eq!(certainty, "fact");
    assert!(!excerpt.is_empty());
    assert_eq!(archived, 0);
    assert_eq!(revision, 1);

    let fts_hits: i64 = db
        .query_row(
            "SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'refund'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(fts_hits, 1);

    db.execute(
        "INSERT INTO memories(space_id,category,body,org,scope_kind,namespace,certainty,source_ref,excerpt) VALUES('proj-1','note','Do not force push main branch directly','personal','project','do_not','fact','msg:#42','Do not force push main branch')",
        [],
    )
    .unwrap();
    let fts_new: i64 = db
        .query_row(
            "SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'branch'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(fts_new, 1);
    db.execute(
        "UPDATE memories SET body='Never force push main branch' WHERE source_ref='msg:#42'",
        [],
    )
    .unwrap();
    let fts_after_update: i64 = db
        .query_row(
            "SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'Never'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(fts_after_update, 1);

    db.execute(
        "INSERT INTO thread_context_sections(thread_id,runner,section,digest) VALUES('t-1','claude','bot_soul','abc123')",
        [],
    )
    .unwrap();
    let section_digest: String = db
        .query_row(
            "SELECT digest FROM thread_context_sections WHERE thread_id='t-1' AND runner='claude' AND section='bot_soul'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(section_digest, "abc123");

    let items = crate::today::open_threads::list(&db, "personal", &[]).unwrap();
    assert!(items.is_empty());
}

#[test]
fn renderer_index_prioritizes_pending_task_decisions_until_resolved() {
    let profile = tempdir().unwrap();
    let db = database(profile.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('builder','bot','Builder','shared'),('project','project','Project','shared');
         INSERT INTO threads(id,space_id,title) VALUES('parent','builder','Chat'),('child','project','Task');
         INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES('job','parent','child','Task');
         INSERT INTO deliveries(request,thread_id,text,state) VALUES('job','child','Task','submitted');
         INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options)
         VALUES('ask','child','job','job','approval','Check changes','[]','{}');",
    ).unwrap();
    let pending = conditional_query(&db, Query::RendererIndex, true, None).unwrap();
    fn task(index: &Value) -> &Value {
        index["rows"]["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == "child")
            .unwrap()
    }
    assert_eq!(task(&pending)["botId"], "builder");
    assert_eq!(task(&pending)["status"], "waiting");
    let approvals = pending["rows"]["approvals"].as_array().unwrap();
    assert_eq!(approvals.len(), 1);
    assert_eq!(approvals[0]["id"], "ask");
    assert_eq!(approvals[0]["thread"], "child");
    assert_eq!(approvals[0]["prompt"], "Check changes");
    db.execute(
        "UPDATE thread_decisions SET state='answered',answer='approve' WHERE id='ask'",
        [],
    )
    .unwrap();
    let resolved = conditional_query(
        &db,
        Query::RendererIndex,
        true,
        pending["revision"].as_str(),
    )
    .unwrap();
    assert_eq!(task(&resolved)["status"], "running");
    assert_eq!(resolved["rows"]["approvals"], json!([]));
}

#[path = "recovery_tests.rs"]
mod recovery_tests;

#[test]
fn parity_storage_legacy_wal_snapshot_and_concurrent_reads() {
    let profile = tempdir().unwrap();
    let path = profile.path().join("workspace.sqlite3");
    let legacy = Connection::open(&path).unwrap();
    legacy.execute_batch("PRAGMA journal_mode=DELETE; CREATE TABLE legacy_marker(name); INSERT INTO legacy_marker VALUES('kept');").unwrap();
    drop(legacy);
    let writer = database(profile.path()).unwrap();
    assert_eq!(
        writer
            .query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "wal"
    );
    writer
        .execute_batch("PRAGMA wal_autocheckpoint=0; INSERT INTO legacy_marker VALUES('committed')")
        .unwrap();
    let snapshot = profile.path().join("snapshot.sqlite");
    writer
        .execute("VACUUM INTO ?", [snapshot.to_str().unwrap()])
        .unwrap();
    let copy = Connection::open(snapshot).unwrap();
    assert_eq!(
        copy.query_row("SELECT count(*) FROM legacy_marker", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    let reader = database(profile.path()).unwrap();
    assert_eq!(
        reader
            .query_row("PRAGMA journal_size_limit", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        16777216
    );
    assert_eq!(reader.total_changes(), 0);
    writer
        .execute_batch("BEGIN IMMEDIATE; INSERT INTO legacy_marker VALUES('pending')")
        .unwrap();
    let other = database(profile.path()).unwrap();
    assert_eq!(
        other
            .query_row("SELECT count(*) FROM legacy_marker", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        2
    );
    query(&other, Query::RendererIndex).unwrap();
    assert_eq!(other.total_changes(), 0);
    writer.execute_batch("ROLLBACK; VACUUM").unwrap();
    assert_eq!(
        other
            .query_row("SELECT count(*) FROM legacy_marker", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        2
    );
}

#[test]
fn parity_storage_initializes_once_per_profile_and_retries_failed_setup() {
    let root = tempdir().unwrap();
    let path = root.path().join("workspace.sqlite3");
    let db = Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE threads(broken)").unwrap();
    assert!(database(root.path()).is_err());
    db.execute_batch("DROP TABLE threads").unwrap();
    drop(db);
    let handles: Vec<_> = (0..5)
        .map(|_| {
            let path = root.path().to_owned();
            std::thread::spawn(move || database(&path).unwrap().total_changes())
        })
        .collect();
    assert_eq!(
        handles
            .into_iter()
            .map(|h| h.join().unwrap())
            .filter(|n| *n > 0)
            .count(),
        1
    );
    assert!(database(tempdir().unwrap().path()).unwrap().total_changes() > 0);
    std::fs::remove_file(path).unwrap();
    assert!(database(root.path()).unwrap().total_changes() > 0);
}

#[test]
fn parity_storage_reader_opens_while_another_connection_owns_the_writer_slot() {
    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let _writer = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    let reader = database(root.path()).unwrap();
    query(&reader, Query::RendererIndex).unwrap();
    for table in [
        "notices",
        "run_jobs",
        "routines",
        "custom_providers",
        "swarm_boards",
        "renderer_connectors",
        "background_commands",
    ] {
        assert!(table_exists(&reader, table).unwrap(), "{table}");
    }
    assert_eq!(crate::jobs::stall_policy(&reader, None).unwrap(), 30);
    assert_eq!(
        crate::inbox::database(root.path()).unwrap().total_changes(),
        0
    );
}

#[test]
fn parity_index_only_sends_changed_threads_and_invalidates_selected_details() {
    let root = tempdir().unwrap();
    let db = database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO threads(id,space_id,title) VALUES('a','today','Open'),('b','today','Unchanged');",
    )
    .unwrap();
    let read =
        |known: Option<&str>| conditional_query(&db, Query::RendererIndex, true, known).unwrap();
    let first = read(None);
    db.execute("UPDATE threads SET title='Updated' WHERE id='a'", [])
        .unwrap();
    let delta = read(first["revision"].as_str());
    assert_eq!(delta["rows"]["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(delta["rows"]["sessions"][0]["title"], "Updated");
    assert!(delta.get("order").is_none());
    assert!(delta["patch"] == true);
    let selected = |revision: &Value| {
        read(Some(
            &json!({"revision":revision,"details":["a"]}).to_string(),
        ))
    };
    let opened = selected(&delta["revision"]);
    assert!(opened["rows"]["sessions"][0]["detailKey"].is_string());
    let idle = selected(&opened["revision"]);
    assert!(idle.get("rows").is_none());
    assert!(idle.to_string().len() < 200);
    for sql in [
        "INSERT INTO messages(thread_id,role,body) VALUES('a','user','private text')",
        "INSERT INTO conversation_context(thread_id,used) VALUES('a',25)",
        "INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES('a','r','activity','detail',0)",
    ] {
        let previous=selected(&Value::Null);
        db.execute_batch(sql).unwrap();
        let next=selected(&previous["revision"]);
        assert_eq!(next["rows"]["sessions"].as_array().unwrap().len(),1);
        assert!(!next.to_string().contains("private text"));
    }
    db.execute("DELETE FROM threads WHERE id='b'", []).unwrap();
    assert_eq!(
        selected(&opened["revision"])["order"]["sessions"],
        json!(["a"])
    );
}

#[test]
fn a_cancelled_inquiry_is_shown_for_half_an_hour_and_old_records_are_not() {
    let profile = tempdir().unwrap();
    let db = database(profile.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('inquiry-project','project','Fixture','personal');
         INSERT INTO threads(id,space_id,title) VALUES
            ('from','inquiry-project','From'),('to','inquiry-project','To');
         INSERT INTO conversation_mail(request,source_thread_id,target_thread_id,action,instruction,queue_request,state) VALUES
            ('old','from','to','ask','Old','q0','cancelled'),('now','from','to','ask','Now','q1','queued'),
            ('open','from','to','ask','Open','q2','queued');
         INSERT INTO followups(thread_id,text,options,rank,request) VALUES
            ('to','Now','{}',1,'q1'),('to','Open','{}',2,'q2');",
    )
    .unwrap();
    let expired = || -> std::collections::BTreeMap<String, bool> {
        let rows = relay::receipts(&db, "from").unwrap();
        rows.as_array()
            .unwrap()
            .iter()
            .map(|row| {
                let request = row["request"].as_str().unwrap().to_owned();
                (request, row["expired"].as_bool().unwrap())
            })
            .collect()
    };
    relay::cancel(&db, "from", "now").unwrap();
    let shown = expired();
    assert!(shown["old"] && !shown["now"] && !shown["open"]);
    db.execute(
        "UPDATE conversation_mail SET closed_at=closed_at-1801 WHERE request='now'",
        [],
    )
    .unwrap();
    assert!(expired()["now"]);

    let queued: i64 = db
        .query_row("SELECT id FROM followups WHERE request='q2'", [], |row| {
            row.get(0)
        })
        .unwrap();
    followups::control(&db, "to", queued, followups::Control::Delete, "", None).unwrap();
    let closed_at: i64 = db
        .query_row(
            "SELECT closed_at FROM conversation_mail WHERE request='open' AND state='cancelled'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(closed_at > 0);
    assert!(!expired()["open"]);
}

#[test]
fn s3c_today_uses_latest_activity_before_thread_insertion_order() {
    let profile = tempdir().unwrap();
    let db = database(profile.path()).unwrap();
    db.execute_batch(
        "INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES('today','today','Today','');
         INSERT INTO threads(id,space_id,title) VALUES
             ('first','today','First'), ('second','today','Second');
         UPDATE thread_activity SET updated_at=20 WHERE thread_id='first';
         UPDATE thread_activity SET updated_at=10 WHERE thread_id='second';",
    )
    .unwrap();
    assert_eq!(active_today(&db).unwrap().as_deref(), Some("first"));
    db.execute("UPDATE threads SET archived=1 WHERE id='first'", [])
        .unwrap();
    assert_eq!(active_today(&db).unwrap().as_deref(), Some("second"));
}

#[test]
fn s3c_task_envelope_keeps_the_latest_grants_and_references() {
    let profile = tempdir().unwrap();
    let db = database(profile.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('envelope-project','project','Fixture','personal');
         INSERT INTO threads(id,space_id,title) VALUES
             ('parent','envelope-project','Parent'), ('child','envelope-project','Child');
         INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES('fixture','parent','child','Task');",
    ).unwrap();
    delegation::save_envelope(&db, "child", &["old".into()], &["old-ref".into()]).unwrap();
    db.execute(
        "UPDATE task_envelopes SET updated_at=1 WHERE child_thread_id='child'",
        [],
    )
    .unwrap();
    delegation::save_envelope(&db, "child", &["current".into()], &["source".into()]).unwrap();
    let saved = delegation::read_envelope(&db, "child").unwrap().unwrap();
    assert_eq!(saved.grants, ["current"]);
    assert_eq!(saved.refs, ["source"]);
    let updated_at: i64 = db
        .query_row(
            "SELECT updated_at FROM task_envelopes WHERE child_thread_id='child'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(updated_at > 1);
}

#[test]
fn recent_decisions_stay_in_place_once_answered_and_reload_only_when_they_change() {
    let profile = tempdir().unwrap();
    let db = database(profile.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('builder','bot','Builder','shared'),('project','project','Project','shared');
         INSERT INTO threads(id,space_id,title) VALUES('chat','builder','Chat'),('child','project','Task'),('other','project','Other');
         INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES('job','chat','child','Task');
         INSERT INTO messages(thread_id,role,body,request) VALUES('chat','user','build it','r1');
         INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options)
         VALUES('first','chat','live:first','r1','approval','Run build\ncargo build','[\"approve\",\"approve_run\",\"deny\"]','{\"presentation\":{\"steps\":[]}}');
         INSERT INTO messages(thread_id,role,body) VALUES('chat','assistant','started a task');
         INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options)
         VALUES('task','child','live:task','job','approval','Publish plan\nsteps','[]','{\"presentation\":{\"steps\":[{\"summary\":\"a\",\"target\":\"b\"}]}}');
         INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options)
         VALUES('elsewhere','other','live:elsewhere','x','question','Unrelated','[]','{}');
         INSERT INTO messages(thread_id,role,body) VALUES('chat','assistant','later');",
    )
    .unwrap();
    let ids: Vec<i64> = db
        .prepare("SELECT id FROM messages WHERE thread_id='chat' ORDER BY id")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    let key = |id: &str| {
        let mut rows = vec![json!({ "id": id })];
        sync::mark_details(&db, &mut rows, &[id].into_iter().collect()).unwrap();
        rows[0]["detailKey"].clone()
    };
    let recent = || {
        query(
            &db,
            Query::RecentDecisions {
                thread: "chat".into(),
            },
        )
        .unwrap()
    };
    let before = recent();
    assert_eq!(
        before,
        json!([
            {"id":"first","thread":"chat","kind":"approval","state":"pending","answer":"","prompt":"Run build\ncargo build","plan":false,"after":ids[0],"presentation":null,"code":null},
            {"id":"task","thread":"child","kind":"approval","state":"pending","answer":"","prompt":"Publish plan\nsteps","plan":true,"after":ids[1],"presentation":null,"code":null}
        ])
    );
    let (chat, child) = (key("chat"), key("child"));
    assert_eq!(key("chat"), chat);
    db.execute_batch(
        "UPDATE thread_decisions SET state='answered',answer='approve_run' WHERE id='first';
         UPDATE thread_decisions SET state='denied',answer='expired' WHERE id='task';",
    )
    .unwrap();
    assert_ne!(key("chat"), chat);
    assert_ne!(key("child"), child);
    let after = recent();
    assert_eq!(after[0]["state"], "answered");
    assert_eq!(after[0]["answer"], "approve_run");
    assert_eq!(after[0]["after"], before[0]["after"]);
    assert_eq!(after[1]["answer"], "expired");
    assert!(
        after[1]["presentation"]["steps"].is_array(),
        "an answered card keeps what it showed"
    );
    for n in 0..60 {
        db.execute(
            "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options,state,answer) VALUES(?1,'chat',?1,'r1','question','Pick?','[]','{}','answered',?2)",
            params![format!("q{n}"), "x".repeat(500)],
        )
        .unwrap();
    }
    db.execute_batch(
        "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('card','chat','r2','r2','approval','Ship it?','[]','{}');
         INSERT INTO messages(thread_id,role,body) VALUES('chat','assistant','Ship it?');",
    )
    .unwrap();
    let reply = db.last_insert_rowid();
    decisions::place_after_reply(&db, "chat", "r2", reply).unwrap();
    let placed: i64 = db
        .query_row(
            "SELECT placed FROM thread_decisions WHERE id='card'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(placed, reply);
    let bounded = recent();
    let rows = bounded.as_array().unwrap();
    assert_eq!(rows.len(), 50);
    assert_eq!(rows[48]["id"], "q59");
    assert_eq!(rows[48]["answer"].as_str().unwrap().chars().count(), 300);
    assert_eq!(rows[49]["id"], "card");
}

#[test]
fn tagged_skills_are_sanitized_queued_with_the_message_and_not_kept_as_run_settings() {
    let options: super::super::Options = serde_json::from_value(json!({
        "runner":"claude","model":"","effort":null,
        "skills":[
            {"name":"code-review","insert":"/code-review"},
            {"name":"code-review","insert":"/code-review"},
            {"name":"triage","insert":"$triage"},
            {"name":"bad name","insert":"/bad"},
            {"name":"path","insert":"../etc"},
            {"name":"plugin:deep.skill_1","insert":"/plugin:deep.skill_1"}
        ]
    }))
    .unwrap();
    assert_eq!(
        serde_json::to_value(options.skill_tags()).unwrap(),
        json!([
            {"name":"code-review","insert":"/code-review"},
            {"name":"triage","insert":"$triage"},
            {"name":"plugin:deep.skill_1","insert":"/plugin:deep.skill_1"}
        ])
    );
    let plain: super::super::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    assert!(plain.skill_tags().is_empty());
    assert!(serde_json::to_value(&plain)
        .unwrap()
        .get("skills")
        .is_none());

    let root = tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let thread = action(
        &mut db,
        json!({"kind":"newThread","space":"today","title":"Tags"}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let direct = Turn {
        id: thread.clone(),
        request: "a5f0c7f2-2d1b-4c55-9e57-3a1b2c3d4e60".into(),
        text: "Start".into(),
    };
    turn(&mut db, &direct, |_| Ok("Started".into())).unwrap();
    action(
        &mut db,
        json!({"kind":"queueSubmission","thread":thread,"request":"0b6f1f3e-5a43-4d3c-8a0e-6f7e8d9c0b1b","text":"then /simplify","first":false,"attachments":[],"skills":[{"name":"simplify","insert":"/simplify"}]}),
    )
    .unwrap();
    let queued: String = db
        .query_row(
            "SELECT options FROM followups WHERE thread_id=?",
            [&thread],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&queued).unwrap()["skills"],
        json!([{"name":"simplify","insert":"/simplify"}])
    );
    let settings: Option<String> = db
        .query_row(
            "SELECT settings FROM thread_run_settings WHERE thread_id=?",
            [&thread],
            |r| r.get(0),
        )
        .optional()
        .unwrap();
    assert!(!settings.unwrap_or_default().contains("skills"));
}

#[test]
fn a_blocked_save_is_explained_in_the_display_language() {
    use crate::language::Language;
    assert_eq!(
        Saving::RunResult.blocked(Language::English),
        "Another task was saving, so the run result couldn't be saved. Check the chat and task history in a moment. Don't send work that already ran again."
    );
    assert_eq!(
        Saving::RunResult.blocked(Language::Korean),
        "다른 작업이 저장 중이라 실행 결과를 저장하지 못했어요. 잠시 후 대화와 작업 내역을 확인해 주세요. 이미 실행한 작업은 다시 보내지 마세요."
    );
    assert_eq!(
        Saving::ContextReceipt.blocked(Language::Korean),
        "다른 작업이 저장 중이라 대화 맥락 수신 상태를 저장하지 못했어요. 잠시 후 대화와 작업 내역을 확인해 주세요. 이미 실행한 작업은 다시 보내지 마세요."
    );
    assert_eq!(
        Saving::TodayReply.blocked(Language::Korean),
        "다른 작업이 저장 중이라 오늘 대화의 답변과 처리 상태를 저장하지 못했어요. 잠시 후 대화와 작업 내역을 확인해 주세요. 이미 실행한 작업은 다시 보내지 마세요."
    );
}

#[test]
fn runner_handover_prompts_follow_the_display_language() {
    use crate::language::Language;
    assert_eq!(
        super::fallback::continue_prompt(Language::Korean),
        "이전 실행이 사용 한도로 중단돼 실행기를 바꿔 이어서 진행해요. 이미 끝낸 작업은 반복하지 말고, 대화 기록과 작업 기록을 확인해 남은 일을 이어서 해 주세요."
    );
    assert_eq!(
        super::fallback::hand_up_prompt(Language::English),
        "The light model handed this job over. A larger model takes it from here. Don't repeat finished work. Check the chat history and finish the user's request. Don't hand it over again."
    );
    assert_eq!(
        super::fallback::hand_up_prompt(Language::Korean),
        "가벼운 모델이 이 일을 넘겼어요. 지금부터는 더 큰 모델이 맡습니다. 이미 끝낸 작업은 반복하지 말고, 대화 기록을 확인해 사용자의 요청을 끝까지 해 주세요. 다시 넘기지 마세요."
    );
}

#[test]
fn waiting_message_conflicts_are_explained_in_the_display_language() {
    for (language, changed, reused) in [
        (
            "en",
            "The waiting message was changed on another screen.",
            "Another waiting message already uses this request ID.",
        ),
        (
            "ko",
            "다른 화면에서 대기 메시지를 변경했어요.",
            "다른 대기 메시지에 사용된 요청 ID입니다.",
        ),
    ] {
        let home = tempdir().unwrap();
        crate::profile::ProfileRoot(home.path().into())
            .write("onboarding", &serde_json::json!({ "language": language }))
            .unwrap();
        let mut db = database(home.path()).unwrap();
        let request = uuid::Uuid::new_v4().to_string();
        db.execute_batch(&format!(
            "INSERT INTO threads(id,space_id,title) VALUES('a','today','A'),('b','today','B');
             INSERT INTO followups(id,thread_id,text,options,rank) VALUES(7,'a','Now','{{}}',1);
             INSERT INTO renderer_queue_submissions(request,thread_id,body,row_id) VALUES('{request}','a','{{}}',7);"
        ))
        .unwrap();
        let edited = followups::control(
            &db,
            "a",
            7,
            followups::Control::Edit,
            "Later",
            Some("Earlier"),
        );
        assert_eq!(edited.unwrap_err(), changed);
        let queued = mutate(
            &mut db,
            Mutation::QueueSubmission {
                thread: "b".into(),
                text: "Again".into(),
                request,
                first: false,
                provider: None,
                manual_runner: false,
                attachments: vec![],
                skills: vec![],
            },
        );
        assert_eq!(queued.unwrap_err(), reused);
    }
}

#[test]
fn core_pack_lookup_saved_message() {
    use crate::test_support::{conversation, profile_database};
    let (dir, mut db) = profile_database();
    let thread = conversation(&mut db, "today", "Chat");
    crate::language::enable_pack(
        dir.path(),
        serde_json::json!({
            "Couldn't resume: {reason}":"{reason} · ResumeJP"
        }),
    );
    resume_failed(dir.path(), &thread, "{reason}").unwrap();
    crate::profile::ProfileRoot(dir.path().into())
        .write("onboarding", &serde_json::json!({"language":"en"}))
        .unwrap();
    let saved: String = db
        .query_row(
            "SELECT body FROM messages WHERE thread_id=?",
            [thread],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(saved, "{reason} · ResumeJP");
}
