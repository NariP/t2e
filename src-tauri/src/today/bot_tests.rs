use super::*;
use serde_json::json;
fn act(db: &mut Connection, org: &str, v: Value) -> Result<Value> {
    control(db, org, serde_json::from_value(v).unwrap(), &[])
}
fn tool(root: &std::path::Path, thread: &str, action: &str, args: Value) -> Value {
    let db = crate::workspace::model::database(root).unwrap();
    let options =
        serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    crate::workspace::tools::call(
        &crate::workspace::tools::Context {
            db: &db,
            root,
            thread,
            options: &options,
            notify: &|_| {},
            read_only: false,
        },
        action,
        &args,
    )
}
#[test]
fn approved_bot_definitions_shape_scoped_roster_reordering_memory_and_ask_rules() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('base','bot','Base','one'),('other','bot','Other','two'),('p','project','Release','one'),('q','project','Elsewhere','two');").unwrap();
    let mut spec = json!({"name":"Editor","duty":"Review release writing","skills":["style"],"projects":["p"],"runner":"claude"});
    let proposal = act(
        &mut db,
        "one",
        json!({"kind":"propose","bot":null,"definition":spec}),
    )
    .unwrap();
    assert_eq!(roster(&db).unwrap().as_array().unwrap().len(), 2);
    assert!(act(
        &mut db,
        "two",
        json!({"kind":"decide","proposal":proposal["id"],"approve":true})
    )
    .is_err());
    let id = act(
        &mut db,
        "one",
        json!({"kind":"decide","proposal":proposal["id"],"approve":true}),
    )
    .unwrap()["bot"]
        .as_str()
        .unwrap()
        .to_owned();
    act(
        &mut db,
        "one",
        json!({"kind":"decide","proposal":proposal["id"],"approve":true}),
    )
    .unwrap();
    assert_eq!(roster(&db).unwrap().as_array().unwrap().len(), 3);
    spec["runner"] = json!("gemini");
    spec["projects"] = json!(["q"]);
    assert!(act(
        &mut db,
        "one",
        json!({"kind":"propose","bot":id,"definition":spec})
    )
    .is_err());
    spec["projects"] = json!(["p"]);
    let p = act(
        &mut db,
        "one",
        json!({"kind":"propose","bot":id,"definition":spec}),
    )
    .unwrap();
    assert_eq!(
        details(&db, "one", &id).unwrap()["definition"]["runner"],
        "claude"
    );
    act(
        &mut db,
        "one",
        json!({"kind":"decide","proposal":p["id"],"approve":true}),
    )
    .unwrap();
    assert_eq!(
        details(&db, "one", &id).unwrap()["definition"]["runner"],
        "gemini"
    );
    act(&mut db, "one", json!({"kind":"reorder","ids":[id,"base"]})).unwrap();
    let org = roster(&db)
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .filter(|x| x["org"] == "one")
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(org[0]["id"], id);
    assert!(act(
        &mut db,
        "one",
        json!({"kind":"reorder","ids":["other","base"]})
    )
    .is_err());
    act(
        &mut db,
        "one",
        json!({"kind":"editMemory","bot":id,"patch":{"add":["Build on Monday","Build on Friday"]}}),
    )
    .unwrap();
    assert!(act(
        &mut db,
        "one",
        json!({"kind":"editMemory","bot":id,"patch":{"remove":["Build on"]}})
    )
    .is_err());
    act(&mut db,"one",json!({"kind":"editMemory","bot":id,"patch":{"replace":[{"from":"Monday","to":"Build on Tuesday"}]}})).unwrap();
    assert!(act(
        &mut db,
        "one",
        json!({"kind":"editMemory","bot":id,"patch":{"add":["a".repeat(8001)]}})
    )
    .is_err());
    act(
        &mut db,
        "one",
        json!({"kind":"setAsk","bot":id,"category":"send","allowed":true}),
    )
    .unwrap();
    assert!(act(
        &mut db,
        "one",
        json!({"kind":"setAsk","bot":"other","category":"send","allowed":true})
    )
    .is_err());
    let config = details(&db, "one", &id).unwrap();
    assert_eq!(config["ask"], json!(["send"]));
    assert_eq!(config["memory"], "Build on Tuesday\nBuild on Friday");
}

#[test]
fn a_failed_memory_edit_says_how_full_the_memory_is_and_how_to_succeed_next_time() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,memory) VALUES('b','bot','Planner','one',?)",
        [format!(
            "Build on Monday\nBuild on Friday\n{}",
            "a".repeat(7900)
        )],
    )
    .unwrap();
    let mut edit = |patch: Value| {
        act(
            &mut db,
            "one",
            json!({"kind":"editMemory","bot":"b","patch":patch}),
        )
    };
    let used = "Build on Monday\nBuild on Friday\n".chars().count() + 7900;
    let full = edit(json!({"add":["b".repeat(300)]})).unwrap_err();
    assert!(full.contains(&format!("usedChars={used}")), "{full}");
    assert!(full.contains("maxChars=8000"), "{full}");
    assert!(
        full.contains(&format!("at least {} characters", used + 301 - 8000)),
        "{full}"
    );
    assert!(full.contains("replace") && full.contains("remove"));
    assert!(full.contains("Nothing was changed"));
    assert!(full.chars().count() < 1500);
    let missing = edit(json!({"remove":["Ship on Sunday"]})).unwrap_err();
    assert!(
        missing.contains("Ship on Sunday") && missing.contains("Build on Friday"),
        "{missing}"
    );
    assert!(missing.contains(&format!("usedChars={used}")));
    let many = edit(json!({"replace":[{"from":"Build on","to":"Build daily"}]})).unwrap_err();
    assert!(
        many.contains("Build on Monday") && many.contains("Build on Friday"),
        "{many}"
    );
    edit(json!({"remove":["a".repeat(50)],"add":["b".repeat(300)]})).unwrap();
}

#[test]
fn handoff_uses_same_organization_unique_role_match_and_model_can_only_request_changes_to_its_own_bot(
) {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org)VALUES('a','bot','Editor','one'),('b','bot','Editor','two');INSERT INTO threads(id,space_id,title)VALUES('today-q','today','Today');").unwrap();
    let data = json!({"name":"Editor","duty":"review release announcements","skills":["writing"],"runner":"codex","projects":[]});
    let proposed = act(
        &mut db,
        "one",
        json!({"kind":"propose","bot":"a","definition":data}),
    )
    .unwrap();
    act(
        &mut db,
        "one",
        json!({"kind":"decide","proposal":proposed["id"],"approve":true}),
    )
    .unwrap();
    let key = uuid::Uuid::new_v4().to_string();
    let handoff = json!({"kind":"handoff","source":"today-q","request":key,"bot":null,"text":"review release writing"});
    let result = act(&mut db, "one", handoff.clone()).unwrap();
    assert_eq!(result["bot"], "a");
    assert_eq!(
        act(&mut db, "one", handoff.clone()).unwrap()["thread"],
        result["thread"]
    );
    assert!(control(
        &mut db,
        "one",
        serde_json::from_value(handoff).unwrap(),
        &["a".into()]
    )
    .is_err());
    let thread = result["thread"].as_str().unwrap();
    let run = crate::workspace::model::Turn {
        id: thread.into(),
        text: "Remember my preference".into(),
        request: uuid::Uuid::new_v4().to_string(),
    };
    crate::workspace::model::turn(&mut db, &run, |ctx| {
        assert!(ctx.prompt.contains("review release announcements"));
        let saved = tool(
            root.path(),
            thread,
            "bot_remember",
            json!({"id":"a","add":["Prefer short release summaries"]}),
        );
        assert!(saved["error"].is_null(), "{saved}");
        Ok("I will keep release summaries short.".into())
    })
    .unwrap();
    assert_eq!(
        details(&db, "one", "a").unwrap()["memory"],
        "Prefer short release summaries"
    );
    assert!(tool(
        root.path(),
        thread,
        "bot_decide",
        json!({"proposal":proposed["id"],"approve":true})
    )["error"]
        .is_string());
    assert!(tool(
        root.path(),
        "today-q",
        "bot_remember",
        json!({"id":"a","remove":["Prefer"]})
    )["error"]
        .is_string());
    assert_eq!(
        details(&db, "one", "a").unwrap()["memory"],
        "Prefer short release summaries"
    );
    assert!(details(&db, "two", "b").unwrap()["memory"]
        .as_str()
        .unwrap()
        .is_empty());
    let seen = roster(&db).unwrap();
    assert!(seen
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == "a")
        .unwrap()["line"]
        .as_str()
        .unwrap()
        .contains("I will keep release summaries short."));
}

#[test]
fn read_tools_exclude_foreign_projects_and_roster_renders_the_exact_active_job() {
    let temp = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(temp.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('bot','bot','Planner','org'),('p','project','Visible release','org'),('q','project','Private foreign project','elsewhere');INSERT INTO threads(id,space_id,title) VALUES('thread','bot','Latest review');").unwrap();
    let read = tool(temp.path(), "thread", "bots", json!({}));
    let projects = read["bots"][0]["projects"].to_string();
    assert!(projects.contains("Visible release"));
    assert!(!projects.contains("Private foreign project"));
    let denied = tool(
        temp.path(),
        "thread",
        "shell",
        json!({"command":"unavailable"}),
    );
    assert!(denied["error"].as_str().unwrap().contains("not connected"));
    db.execute(
        "INSERT INTO run_jobs(id,thread_id,record,started) VALUES('a','thread',?,100)",
        [json!({"state":"queued","nextAt":0}).to_string()],
    )
    .unwrap();
    assert_eq!(roster(&db).unwrap()[0]["status"], "queued");
    db.execute(
        "UPDATE run_jobs SET record=?",
        [json!({"state":"running"}).to_string()],
    )
    .unwrap();
    let r = roster(&db).unwrap();
    assert_eq!(r[0]["status"], "running");
    assert_eq!(r[0]["line"], "Latest review");
    db.execute(
        "UPDATE run_jobs SET record=?",
        [json!({"state":"succeeded"}).to_string()],
    )
    .unwrap();
    db.execute("INSERT INTO messages(thread_id,role,body)VALUES('thread','assistant','Approved first line'||char(10)||'Another line')",[]).unwrap();
    assert_eq!(roster(&db).unwrap()[0]["line"], "Approved first line");
}
#[test]
fn dismissed_proposals_respect_scope_and_bot_visibility() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('hidden-bot','bot','Hidden','one');",
    )
    .unwrap();
    for (org, bot, state) in [
        ("one", None, "pending"),
        ("one", None, "dismissed"),
        ("one", Some("hidden-bot"), "dismissed"),
        ("two", None, "dismissed"),
        ("one", None, "approved"),
    ] {
        db.execute(
            "INSERT INTO bot_proposals(org,bot_id,version,definition,state) VALUES(?,?,0,'{}',?)",
            params![org, bot, state],
        )
        .unwrap();
    }
    let pending = act(&mut db, "one", json!({"kind":"proposals"})).unwrap();
    assert_eq!(pending.as_array().unwrap().len(), 1);
    assert_eq!(pending[0]["dismissed"], false);
    let with_hidden = control(
        &mut db,
        "one",
        serde_json::from_value(json!({"kind":"proposals","dismissed":true})).unwrap(),
        &["hidden-bot".into()],
    )
    .unwrap();
    assert_eq!(with_hidden.as_array().unwrap().len(), 2);
    assert_eq!(with_hidden[1]["dismissed"], true);
}

#[test]
fn conversation_creation_uses_the_original_scope_and_waits_for_card_approval() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Release','globex'),('wp','project','Desk','work'); INSERT INTO threads(id,space_id,title) VALUES('t','p','Chat'),('s','today','Today'),('w','wp','Chat'); INSERT INTO messages(thread_id,role,body) VALUES('s','user','Make a report bot'),('w','user','Make a report bot');").unwrap();
    let proposal = |projects: Value, thread: &str| {
        let message: i64 = crate::workspace::model::database(root.path())
            .unwrap()
            .query_row(
                "SELECT max(id) FROM messages WHERE thread_id=? AND role='user'",
                [thread],
                |r| r.get(0),
            )
            .unwrap();
        json!({"key":"weekly-report","name":"리포트 봇","responsibility":"매주 리포트 정리","reason":"사용자가 요청","projectIds":projects,"messageIds":[message]})
    };
    assert!(prompt(&db, "t").unwrap().contains("bot_propose"));
    let turn = crate::workspace::model::Turn {
        id: "t".into(),
        request: "request".into(),
        text: "이 일을 맡을 봇 만들어 줘".into(),
    };
    let shown = std::cell::RefCell::new(String::new());
    crate::workspace::model::turn(&mut db, &turn, |context| {
        assert!(context.prompt.contains("bot_propose"));
        let saved = tool(root.path(), "t", "bot_propose", proposal(json!(["p"]), "t"));
        *shown.borrow_mut() = saved["show"].as_str().unwrap().to_owned();
        Ok(format!("제안이에요.\n{}", shown.borrow()))
    })
    .unwrap();
    let card:String=db.query_row("SELECT body FROM messages WHERE thread_id='t' AND role='assistant' ORDER BY id DESC LIMIT 1",[],|r|r.get(0)).unwrap();
    assert!(card.contains("```t2e-bot"));
    assert!(card.contains(shown.borrow().as_str()));
    assert_eq!(
        tool(root.path(), "t", "bot_propose", proposal(json!(["p"]), "t"))["show"],
        json!(*shown.borrow())
    );
    assert_eq!(roster(&db).unwrap(), json!([]));
    let proposal_id = act(&mut db, "globex", json!({"kind":"proposals"})).unwrap()[0]["id"].clone();
    let read = json!({"kind":"creationCard","space":"p","proposal":proposal_id});
    let record = act(&mut db, "globex", read.clone()).unwrap();
    assert_eq!(record["status"], "proposed");
    assert_eq!(record["scopeLabel"], "globex · Release");
    assert!(act(&mut db, "personal", read.clone()).is_err());
    assert!(act(
        &mut db,
        "globex",
        json!({"kind":"creationCard","space":"today","proposal":proposal_id,"approve":true})
    )
    .is_err());
    for _ in 0..2 {
        let mut approve = read.clone();
        approve["approve"] = json!(true);
        assert_eq!(act(&mut db, "globex", approve).unwrap()["status"], "active");
    }
    assert_eq!(roster(&db).unwrap().as_array().unwrap().len(), 1);
    let bot_id = roster(&db).unwrap()[0]["id"].clone();
    let open = json!({"kind":"openChat","bot":bot_id});
    assert!(act(&mut db, "work", open.clone()).is_err());
    let first = act(&mut db, "globex", open.clone()).unwrap();
    assert_eq!(act(&mut db, "globex", open.clone()).unwrap(), first);
    db.execute(
        "UPDATE threads SET archived=1 WHERE id=?",
        [first["sessionId"].as_str().unwrap()],
    )
    .unwrap();
    assert_ne!(act(&mut db, "globex", open).unwrap(), first);
    for (thread, org) in [("s", "personal"), ("w", "work")] {
        assert!(tool(
            root.path(),
            thread,
            "bot_propose",
            proposal(json!([]), thread)
        )["show"]
            .as_str()
            .unwrap()
            .contains("```t2e-bot"));
        assert_eq!(
            act(&mut db, org, json!({"kind":"proposals"}))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    let mut foreign = proposal(json!(["p"]), "w");
    foreign["key"] = json!("foreign");
    assert!(tool(root.path(), "w", "bot_propose", foreign)["error"].is_string());
}

#[test]
fn renderer_settings_replace_only_explicit_approval_categories() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one'),('c','bot','Other','two');
        INSERT INTO threads(id,space_id,title) VALUES ('chat','b','Plan'),('other','c','Other');
        INSERT INTO bot_ask(bot_id,kind) VALUES ('b','merge'),('c','delete-outside');").unwrap();
    let save = |revision: i64, patch: Value| json!({"kind":"rendererSettings","bot":"b","op":"save","revision":revision,"patch":patch});
    let change = save(0, json!({"ask":["publish","send","publish"]}));
    assert!(act(&mut db, "two", change.clone()).is_err());
    act(&mut db, "one", change).unwrap();
    assert_eq!(allowed_actions(&db, "chat").unwrap(), ["publish", "send"]);
    let roster = roster(&db).unwrap();
    let row = roster
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == "b")
        .unwrap();
    assert_eq!(row["ask"], json!(["publish", "send"]));
    act(&mut db, "one", save(1, json!({"autonomy":"quiet"}))).unwrap();
    assert_eq!(allowed_actions(&db, "chat").unwrap(), ["publish", "send"]);
    act(
        &mut db,
        "one",
        save(2, json!({"ask":["merge","delete-outside"]})),
    )
    .unwrap();
    assert_eq!(
        allowed_actions(&db, "chat").unwrap(),
        ["delete-outside", "merge"]
    );
    act(&mut db, "one", save(3, json!({"ask":[]}))).unwrap();
    assert!(allowed_actions(&db, "chat").unwrap().is_empty());
    assert_eq!(allowed_actions(&db, "other").unwrap(), ["delete-outside"]);
}

#[test]
fn renderer_settings_reject_invalid_approval_categories_atomically() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES ('b','bot','Planner','one');
        INSERT INTO threads(id,space_id,title) VALUES ('chat','b','Plan');
        INSERT INTO bot_ask(bot_id,kind) VALUES ('b','merge');",
    )
    .unwrap();
    for ask in [
        json!(["send", "unknown"]),
        json!([true]),
        json!("send"),
        Value::Null,
    ] {
        let result = act(
            &mut db,
            "one",
            json!({"kind":"rendererSettings","bot":"b","op":"save",
            "revision":0,"patch":{"name":"Changed","ask":ask}}),
        );
        assert_eq!(result.unwrap_err(), "Unknown approval category.");
        assert_eq!(allowed_actions(&db, "chat").unwrap(), ["merge"]);
        assert_eq!(version(&db, "b").unwrap(), 0);
        assert_eq!(basic(&db, "one", "b").unwrap().0, "Planner");
    }
    let invalid_report = json!({"kind":"rendererSettings","bot":"b","op":"save",
        "revision":0,"patch":{"ask":["send"],"dailyReport":{"enabled":"invalid"}}});
    assert_eq!(
        act(&mut db, "one", invalid_report).unwrap_err(),
        "Invalid report setting"
    );
    assert_eq!(allowed_actions(&db, "chat").unwrap(), ["merge"]);
    assert_eq!(version(&db, "b").unwrap(), 0);
}

#[test]
fn a_missing_bot_suggestion_is_refused_in_the_display_language() {
    let refusal = |language: &str| {
        let (profile, db) = crate::test_support::profile_database();
        crate::profile::ProfileRoot(profile.path().to_owned())
            .write("onboarding", &json!({ "language": language }))
            .unwrap();
        suggestions::handle(&db, "org", "approve", Some(999), None, &[]).unwrap_err()
    };
    assert_eq!(
        refusal("en"),
        "No bot suggestion that can be handled was found."
    );
    assert_eq!(refusal("ko"), "처리 가능한 봇 제안을 찾지 못했어요.");
}

#[test]
fn a_lead_bot_is_shown_the_suggestion_button_format_and_the_suggest_mode_asks_for_it() {
    let (_profile, mut db) = crate::test_support::profile_database();
    let bot = crate::test_support::bot(&mut db, "one", "Planner");
    let chat = crate::test_support::conversation(&mut db, &bot, "Plan");
    let shown = sections(&db, &chat).unwrap();
    let section = |name: &str| {
        shown
            .iter()
            .find(|(section, _)| *section == name)
            .map(|(_, text)| text.as_str())
            .unwrap()
    };
    let guidance = section("bot_rules")
        .lines()
        .find(|line| line.contains("t2e-next"))
        .unwrap();
    let example = guidance
        .split("```t2e-next ")
        .nth(1)
        .and_then(|rest| rest.split(" ```").next())
        .expect("example block");
    let block: Value = serde_json::from_str(example).unwrap();
    let kinds: Vec<_> = block["options"]
        .as_array()
        .unwrap()
        .iter()
        .map(|option| option["type"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["reply", "bot_run"]);
    let written: Vec<&str> = example
        .split_once('[')
        .and_then(|(_, rest)| rest.rsplit_once(']'))
        .unwrap()
        .0
        .split("},{")
        .collect();
    let keys_in_the_order_shown = |option: &str| -> Vec<String> {
        let mut parts: Vec<&str> = option.split("\":").collect();
        parts.pop();
        parts
            .iter()
            .map(|before| before.rsplit('"').next().unwrap().to_owned())
            .collect()
    };
    assert_eq!(
        keys_in_the_order_shown(written[0]),
        ["label", "type", "prompt"]
    );
    assert_eq!(
        keys_in_the_order_shown(written[1]),
        ["label", "type", "botId", "projectId", "tier", "prompt"]
    );
    assert!(guidance.contains("\"exclusive\":true"), "{guidance}");
    assert!(
        guidance.contains("yes/no") || guidance.contains("A/B"),
        "{guidance}"
    );
    let suggest = section("bot_soul").lines().next().unwrap();
    assert!(suggest.starts_with("Proactivity: suggest."), "{suggest}");
    assert!(suggest.contains("t2e-next"), "{suggest}");
}
