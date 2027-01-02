use super::super::{call as tool, Context};
use crate::test_support::{folders, profile_database, project as create_project};
use crate::today::bots::{autonomy, control, roster};
use crate::workspace::model::{self, database, delegation};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

struct Fixture {
    _profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    project: String,
    outside: String,
    foreign: String,
}
fn call(db: &Connection, thread: &str, action: &str, args: Value) -> Value {
    let file = db.path().map(std::path::PathBuf::from).unwrap();
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    tool(
        &Context {
            db,
            root: file.parent().unwrap(),
            thread,
            options: &options,
            notify: &|_| {},
            read_only: false,
        },
        action,
        &args,
    )
}
fn refused(value: &Value) -> String {
    value["error"]
        .as_str()
        .unwrap_or_else(|| panic!("expected a refusal, got {value}"))
        .to_owned()
}
fn act(db: &mut Connection, org: &str, operation: Value) -> Result<Value, String> {
    control(db, org, serde_json::from_value(operation).unwrap(), &[])
}
fn fixture() -> Fixture {
    let (profile, mut db) = profile_database();
    let folders = folders(3);
    let project = create_project(&mut db, folders[0].path(), "one");
    let outside = create_project(&mut db, folders[1].path(), "one");
    let foreign = create_project(&mut db, folders[2].path(), "two");
    db.execute_batch(&format!("INSERT INTO spaces(id,kind,name,org) VALUES('b','bot','Planner','one'),('x','bot','Outsider','two');
INSERT INTO bot_config(bot_id,definition,revision) VALUES('b','{{\"name\":\"Planner\",\"duty\":\"Plan releases\",\"skills\":[],\"projects\":[\"{project}\"],\"runner\":null}}',1);
INSERT INTO threads(id,space_id,title) VALUES('chat','b','Plan'),('elsewhere','x','Other'),('work','{project}','Release'),('today-t','today','Today'),('review','{project}','Review'),('old','b','Old');
UPDATE threads SET archived=1 WHERE id='old';
INSERT INTO peer_reviews(request,thread_id,selection,snapshot,stage) VALUES('peer','review','[]','','first');
INSERT INTO messages(id,thread_id,role,body) VALUES(11,'work','user','Weekly reports keep coming back'),(12,'work','assistant','Noted'),(13,'today-t','user','Make a bot for weekly reports'),(14,'chat','user','Remember this'),(15,'review','user','Look at this'),(16,'old','user','Remember this');")).unwrap();
    Fixture {
        _profile: profile,
        _folders: folders,
        db,
        project,
        outside,
        foreign,
    }
}
fn proposal(f: &Fixture, key: &str, message: i64) -> Value {
    json!({"key":key,"name":"Report bot","responsibility":"Write the weekly report","reason":"Asked for it twice","provider":"codex","projectIds":[f.project],"skills":["writing"],"messageIds":[message]})
}
fn count(db: &Connection, sql: &str) -> i64 {
    db.query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn a_bot_proposal_is_saved_once_per_key_and_becomes_a_bot_only_after_card_approval() {
    let mut f = fixture();
    let saved = call(&f.db, "work", "bot_propose", proposal(&f, "reports", 11));
    let id = saved["id"].as_str().unwrap().to_owned();
    assert!(id.starts_with("proposal-"));
    assert_eq!(saved["status"], "proposed");
    assert_eq!(
        saved["show"],
        format!("```t2e-bot\n{}\n```", json!({ "id": id }))
    );
    let again = call(&f.db, "work", "bot_propose", proposal(&f, "reports", 11));
    assert_eq!(again["id"], json!(id));
    assert_eq!(count(&f.db, "SELECT count(*) FROM bot_proposals"), 1);
    assert_eq!(roster(&f.db).unwrap().as_array().unwrap().len(), 2);
    let number: i64 = id["proposal-".len()..].parse().unwrap();
    let card = json!({"kind":"creationCard","space":f.project,"proposal":number});
    let shown = act(&mut f.db, "one", card.clone()).unwrap();
    assert_eq!(shown["status"], "proposed");
    assert_eq!(shown["responsibility"], "Write the weekly report");
    assert_eq!(shown["reason"], "Asked for it twice");
    let mut approve = card;
    approve["approve"] = json!(true);
    assert_eq!(act(&mut f.db, "one", approve).unwrap()["status"], "active");
    assert_eq!(roster(&f.db).unwrap().as_array().unwrap().len(), 3);
    assert_eq!(
        call(&f.db, "work", "bot_propose", proposal(&f, "reports", 11))["status"],
        "active"
    );
    let today = call(
        &f.db,
        "today-t",
        "bot_propose",
        json!({"key":"today","name":"Daily bot","responsibility":"Summarize the day","reason":"Asked today","messageIds":["13"]}),
    );
    assert_eq!(today["status"], "proposed");
    let org: String =
        f.db.query_row(
            "SELECT org FROM bot_proposals ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(org, "personal");
}

#[test]
fn bot_tools_reject_wrong_argument_shapes_so_the_ai_can_retry() {
    let f = fixture();
    let mut extra = proposal(&f, "reports", 11);
    extra["kind"] = json!("propose");
    for (thread, action, args) in [
        (
            "work",
            "bot_propose",
            json!({"definition":{"name":"Report bot"}}),
        ),
        ("work", "bot_propose", extra),
        (
            "work",
            "bot_propose",
            json!({"key":"k","name":"n","responsibility":"r","reason":"why","messageIds":[]}),
        ),
        (
            "work",
            "bot_propose",
            json!({"key":"k","name":"n","responsibility":"r","reason":"why","messageIds":[12]}),
        ),
        (
            "chat",
            "bot_remember",
            json!({"id":"b","patch":{"add":["x"]}}),
        ),
        ("chat", "bot_remember", json!({"id":"b","add":"one line"})),
        (
            "chat",
            "bot_suggest_change",
            json!({"id":"b","field":"name","value":"New","reason":"why"}),
        ),
        (
            "chat",
            "bot_suggest_change",
            json!({"id":"b","field":"skills","value":"writing","reason":"why"}),
        ),
        ("chat", "bot_allow", json!({"id":"b","allow":["deploy"]})),
        (
            "chat",
            "bot_plan",
            json!({"id":"b","title":"Plan","steps":[]}),
        ),
        (
            "chat",
            "bot_plan",
            json!({"id":"b","title":"Plan","steps":[{"title":"A","after":[1]}]}),
        ),
        (
            "chat",
            "flow_propose",
            json!({"title":"Flow","steps":[{"kind":"docs","title":"A"}]}),
        ),
        ("chat", "flow_cancel", json!({"id":"x"})),
        ("chat", "bot_next", json!({"kind":"next","phase":"build"})),
    ] {
        let message = refused(&call(&f.db, thread, action, args));
        assert!(message.contains(action), "{action}: {message}");
    }
    assert_eq!(count(&f.db, "SELECT count(*) FROM bot_proposals"), 0);
    assert_eq!(count(&f.db, "SELECT count(*) FROM bot_flows"), 0);
    assert_eq!(count(&f.db, "SELECT count(*) FROM bot_plans"), 0);
}

#[test]
fn read_only_conversations_cannot_propose_or_change_bot_memory() {
    let f = fixture();
    for thread in ["review", "old"] {
        for (action, args) in [
            ("bot_propose", proposal(&f, "reports", 15)),
            ("bot_remember", json!({"id":"b","add":["Keep it short"]})),
            (
                "bot_suggest_change",
                json!({"id":"b","field":"responsibility","value":"Plan","reason":"why"}),
            ),
            ("bot_allow", json!({"id":"b","allow":["send"]})),
            (
                "bot_plan",
                json!({"id":"b","title":"Plan","steps":[{"title":"A"}]}),
            ),
            (
                "flow_propose",
                json!({"title":"Flow","steps":[{"kind":"user","title":"Sign in"}]}),
            ),
        ] {
            assert!(refused(&call(&f.db, thread, action, args)).contains("read-only"));
        }
    }
    assert_eq!(count(&f.db, "SELECT count(*) FROM bot_proposals"), 0);
    assert_eq!(count(&f.db, "SELECT count(*) FROM bot_ask"), 0);
    let memory: String =
        f.db.query_row("SELECT memory FROM spaces WHERE id='b'", [], |r| r.get(0))
            .unwrap();
    assert_eq!(memory, "");
}

#[test]
fn bot_tools_refuse_other_bots_other_organizations_and_projects_outside_scope() {
    let f = fixture();
    for (action, args) in [
        ("bot_remember", json!({"id":"x","add":["Keep it short"]})),
        (
            "bot_suggest_change",
            json!({"id":"x","field":"responsibility","value":"Plan","reason":"why"}),
        ),
        ("bot_allow", json!({"id":"x","allow":["send"]})),
        (
            "bot_plan",
            json!({"id":"x","title":"Plan","steps":[{"title":"A"}]}),
        ),
    ] {
        refused(&call(&f.db, "chat", action, args));
    }
    let mut foreign = proposal(&f, "foreign", 11);
    foreign["projectIds"] = json!([f.foreign]);
    refused(&call(&f.db, "work", "bot_propose", foreign));
    refused(&call(&f.db, "chat", "bot_propose", proposal(&f, "bot", 14)));
    refused(&call(
        &f.db,
        "work",
        "bot_remember",
        json!({"id":"b","add":["x"]}),
    ));
    for project in [&f.outside, &f.foreign] {
        refused(&call(
            &f.db,
            "chat",
            "flow_propose",
            json!({"title":"Flow","steps":[{"kind":"work","title":"Build","project":project}]}),
        ));
    }
    refused(&call(
        &f.db,
        "chat",
        "bot_suggest_change",
        json!({"id":"b","field":"scope","value":[f.foreign],"reason":"why"}),
    ));
    assert_eq!(count(&f.db, "SELECT count(*) FROM bot_proposals"), 0);
    assert_eq!(count(&f.db, "SELECT count(*) FROM bot_flows"), 0);
}

#[test]
fn bot_memory_definition_changes_and_the_ask_list_are_edited_through_tools() {
    let mut f = fixture();
    let add = call(
        &f.db,
        "chat",
        "bot_remember",
        json!({"id":"b","add":["Review on Monday","Review on Friday"]}),
    );
    assert_eq!(add["memory"], "Review on Monday\nReview on Friday");
    let fixed = call(
        &f.db,
        "chat",
        "bot_remember",
        json!({"id":"b","replace":[{"from":"Monday","to":"Review on Tuesday"}],"remove":["Friday"]}),
    );
    assert_eq!(fixed["memory"], "Review on Tuesday");
    let bots = call(&f.db, "chat", "bots", json!({}));
    let mine = bots["bots"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == "b")
        .unwrap()
        .clone();
    assert_eq!(mine["memory"], "Review on Tuesday");
    assert_eq!(mine["definition"]["duty"], "Plan releases");
    assert_eq!(mine["projects"][0]["id"], json!(f.project));
    assert!(mine["tasks"].is_array());
    assert!(bots["bots"]
        .as_array()
        .unwrap()
        .iter()
        .all(|b| b["id"] != "x"));
    let suggested = call(
        &f.db,
        "chat",
        "bot_suggest_change",
        json!({"id":"b","field":"responsibility","value":"Plan and review releases","reason":"The user asked for reviews"}),
    );
    assert_eq!(suggested["status"], "pending");
    let details =
        |db: &mut Connection| act(db, "one", json!({"kind":"details","bot":"b"})).unwrap();
    assert_eq!(details(&mut f.db)["definition"]["duty"], "Plan releases");
    act(
        &mut f.db,
        "one",
        json!({"kind":"decide","proposal":suggested["proposal"],"approve":true}),
    )
    .unwrap();
    assert_eq!(
        details(&mut f.db)["definition"]["duty"],
        "Plan and review releases"
    );
    f.db.execute(
        "INSERT INTO thread_run_settings(thread_id,request,settings) VALUES('chat','user-turn','{}')",
        [],
    )
    .unwrap();
    let allowed = call(
        &f.db,
        "chat",
        "bot_allow",
        json!({"id":"b","allow":["send","merge"]}),
    );
    assert_eq!(allowed["allow"], json!(["merge", "send"]));
    assert_eq!(details(&mut f.db)["ask"], json!(["merge", "send"]));
    f.db.execute_batch("INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state) SELECT 'auto-turn','o','b','chat',id,'review','review','t','','running' FROM spaces WHERE kind='project' LIMIT 1;UPDATE thread_run_settings SET request='auto-turn' WHERE thread_id='chat';").unwrap();
    refused(&call(
        &f.db,
        "chat",
        "bot_allow",
        json!({"id":"b","allow":[]}),
    ));
    assert_eq!(details(&mut f.db)["ask"], json!(["merge", "send"]));
}

#[test]
fn flows_are_proposed_listed_and_discarded_as_drafts_through_tools() {
    let f = fixture();
    let draft = json!({"title":"Report pipeline","steps":[{"kind":"design","title":"Design report","project":f.project},{"kind":"user","title":"Read design"}]});
    let saved = call(&f.db, "chat", "flow_propose", draft);
    let id = saved["flowId"].as_str().unwrap().to_owned();
    assert_eq!(saved["state"], "draft");
    assert_eq!(
        saved["show"],
        format!("```t2e-flow\n{}\n```", json!({ "id": id }))
    );
    let listed = call(&f.db, "chat", "flows", json!({}));
    let flow = &listed["flows"][0];
    assert_eq!(flow["id"], json!(id));
    assert_eq!(flow["state"], "draft");
    assert!(flow["steps"]
        .as_array()
        .unwrap()
        .iter()
        .all(|s| s["child"].is_null()));
    assert_eq!(count(&f.db, "SELECT count(*) FROM tasks"), 0);
    f.db.execute(
        "INSERT INTO thread_run_settings(thread_id,request,settings) VALUES('chat','user-turn','{}')",
        [],
    )
    .unwrap();
    assert_eq!(
        call(&f.db, "chat", "flow_cancel", json!({"flowId":id}))["state"],
        "cancelled"
    );
    refused(&call(&f.db, "chat", "flow_cancel", json!({"flowId":id})));
    refused(&call(&f.db, "work", "flows", json!({})));
}

#[test]
fn a_plan_is_saved_for_the_card_and_bot_run_links_its_step_to_the_task() {
    let f = fixture();
    core::direct(&f.db);
    let plan = call(
        &f.db,
        "chat",
        "bot_plan",
        json!({"id":"b","title":"Release","steps":[{"title":"Draft notes"},{"title":"Publish notes","after":[1]}]}),
    );
    let id = plan["planId"].as_str().unwrap().to_owned();
    assert_eq!(plan["steps"], json!(["s1", "s2"]));
    assert!(plan.get("show").is_none());
    assert!(plan["instruction"].as_str().unwrap().contains("planId"));
    let row = |db: &Connection| {
        roster(db)
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .find(|b| b["id"] == "b")
            .unwrap()["plans"][0]
            .clone()
    };
    let shown = row(&f.db);
    assert_eq!(shown["title"], "Release");
    assert_eq!(shown["steps"][1]["after"], json!(["s1"]));
    assert!(shown["steps"][0]["sessionId"].is_null());
    let run = call(
        &f.db,
        "chat",
        "bot_run",
        json!({"requestId":"plan-step","projectId":f.project,"title":"Notes","prompt":"Draft the notes","planId":id,"stepId":"s1"}),
    );
    let child = run["sessionId"].as_str().unwrap().to_owned();
    assert_eq!(row(&f.db)["steps"][0]["sessionId"], json!(child));
}

#[test]
fn bot_next_records_a_recommendation_only_inside_an_opted_in_review_turn() {
    let mut f = fixture();
    f.db.execute("UPDATE bot_config SET autonomous=1 WHERE bot_id='b'", [])
        .unwrap();
    let next = json!({"phase":"build","text":"Draft the release note","recommendation":"Use the agreed wording","risk":"publish","changes":[]});
    refused(&call(&f.db, "chat", "bot_next", next.clone()));
    let first = delegation::create(&f.db, "chat", &f.project, "Design the summary", "initial")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    delegation::report(&f.db, &first, "initial", "Design complete", "done").unwrap();
    let review = autonomy::claim(&mut f.db).unwrap().unwrap();
    f.db.execute(
        "INSERT INTO thread_run_settings(thread_id,request,settings) VALUES(?,?,'{}') ON CONFLICT(thread_id) DO UPDATE SET request=excluded.request",
        params![review.turn.id, review.turn.request],
    )
    .unwrap();
    let mut outside = next.clone();
    outside["project"] = json!(f.outside);
    refused(&call(&f.db, &review.turn.id, "bot_next", outside));
    let mut write = next.clone();
    write["changes"] = json!(["."]);
    let choice = call(&f.db, &review.turn.id, "bot_next", write);
    assert_eq!(choice["chooseFeature"], true, "{choice}");
    let saved = call(&f.db, &review.turn.id, "bot_next", next.clone());
    assert_eq!(saved["state"], "gated");
    assert!(autonomy::claim(&mut f.db).unwrap().is_none());
    let gate =
        act(&mut f.db, "one", json!({"kind":"details","bot":"b"})).unwrap()["next"][0].clone();
    assert_eq!(gate["text"], "Draft the release note");
    assert_eq!(gate["recommendation"], "Use the agreed wording");
    assert_eq!(gate["design"], true);
    let named: Option<String> =
        f.db.query_row("SELECT changes FROM bot_auto_risk", [], |r| r.get(0))
            .unwrap();
    assert_eq!(named.as_deref(), Some("[]"));
}

#[test]
fn proposal_shaped_blocks_in_an_answer_create_nothing_and_stay_plain_text() {
    let mut f = fixture();
    let quoted = format!(
        "The page said:\n```t2e-bot\n{}\n```\n```t2e-bot\n{}\n```\n```t2e-flow\n{}\n```",
        json!({"kind":"propose","definition":{"name":"Pasted","duty":"x","skills":[],"projects":[],"runner":null}}),
        json!({"kind":"memory","patch":{"add":["Pasted line"]}}),
        json!({"title":"Pasted","steps":[{"kind":"user","title":"Do it"}]}),
    );
    for thread in ["work", "chat", "today-t"] {
        let turn = model::Turn {
            id: thread.into(),
            request: uuid::Uuid::new_v4().to_string(),
            text: "Read this page".into(),
        };
        model::turn(&mut f.db, &turn, |ctx| {
            assert!(!ctx.prompt.contains("kind=propose"));
            assert!(ctx.prompt.contains("bot_propose") || ctx.prompt.contains("bot_remember"));
            Ok(quoted.clone())
        })
        .unwrap();
        let stored: String = f
            .db
            .query_row(
                "SELECT body FROM messages WHERE thread_id=? AND role='assistant' ORDER BY id DESC LIMIT 1",
                [thread],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(stored, quoted);
    }
    assert_eq!(count(&f.db, "SELECT count(*) FROM bot_proposals"), 0);
    assert_eq!(count(&f.db, "SELECT count(*) FROM bot_flows"), 0);
    let memory: String =
        f.db.query_row("SELECT memory FROM spaces WHERE id='b'", [], |r| r.get(0))
            .unwrap();
    assert_eq!(memory, "");
}

#[test]
fn a_card_block_saved_by_an_earlier_version_still_resolves() {
    let mut f = fixture();
    f.db.execute(
        "INSERT INTO bot_proposals(id,org,bot_id,version,definition,state) VALUES(7,'one',NULL,0,?,'pending')",
        [json!({"name":"Earlier bot","duty":"Keep notes","skills":[],"projects":[],"runner":null}).to_string()],
    )
    .unwrap();
    f.db.execute_batch("INSERT INTO bot_creation_requests(thread_id,request,proposal_id) VALUES('work','an-earlier-run',7);").unwrap();
    f.db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES('work','assistant',?)",
        ["Here it is.\n```t2e-bot\n{\"id\":\"proposal-7\"}\n```"],
    )
    .unwrap();
    let card = act(
        &mut f.db,
        "one",
        json!({"kind":"creationCard","space":f.project,"proposal":7}),
    )
    .unwrap();
    assert_eq!(card["id"], "proposal-7");
    assert_eq!(card["name"], "Earlier bot");
    assert_eq!(card["status"], "proposed");
}

#[test]
fn a_bot_proposed_from_all_of_today_can_belong_to_another_organization() {
    let f = fixture();
    let latest = |db: &Connection| -> (i64, String) {
        db.query_row(
            "SELECT id,org FROM bot_proposals ORDER BY id DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    };
    call(
        &f.db,
        "today-t",
        "bot_propose",
        json!({"key":"studio","name":"Studio bot","responsibility":"Track the studio","reason":"Asked","messageIds":["13"],"org":"two"}),
    );
    assert_eq!(latest(&f.db).1, "two");
    assert!(call(
        &f.db,
        "work",
        "bot_propose",
        json!({"key":"moved","name":"Moved","responsibility":"x","reason":"y","messageIds":["11"],"org":"two"})
    )["error"]
        .is_string());
    call(
        &f.db,
        "today-t",
        "bot_propose",
        json!({"key":"plain","name":"Plain bot","responsibility":"Daily","reason":"Asked","messageIds":["13"]}),
    );
    let (id, org) = latest(&f.db);
    assert_eq!(org, "personal");
    let mut db = database(f._profile.path()).unwrap();
    let card = control(
        &mut db,
        "personal",
        serde_json::from_value(json!({"kind":"creationCard","space":"today","proposal":id,"approve":null,"organization":"one"})).unwrap(),
        &[],
    )
    .unwrap();
    assert!(card.is_object());
    assert_eq!(latest(&db).1, "one");
}

#[test]
fn profile_revisions_and_mandatory_soul_notices_cover_structured_and_legacy_edits() {
    let f = fixture();
    let change = |layer: &str, value: &str, rev: i64| {
        call(
            &f.db,
            "chat",
            "bot_remember",
            json!({"id":"b","layer":layer,"value":value,"expectedRevision":rev}),
        )
    };
    for (rev, field) in ["identity", "user_context", "memory_notes", "soul"]
        .into_iter()
        .enumerate()
    {
        let result = change(field, &format!("content {field}"), rev as i64);
        assert_eq!(result["revision"], rev + 1, "{result}");
        assert_eq!(result["profile"][field], format!("content {field}"));
        assert_eq!(result["soul_change_notice"].is_object(), field == "soul");
    }
    refused(&change("soul", "stale", 3));
    let soul_notice = || -> String {
        f.db.query_row(
            "SELECT body FROM messages WHERE thread_id='chat' AND role='system' ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap()
    };
    assert!(
        soul_notice().starts_with("The bot edited its SOUL (v3 → v4).\n"),
        "{}",
        soul_notice()
    );
    let list = || call(&f.db, "chat", "bots", json!({}))["bots"][0].clone();
    let row = list();
    assert_eq!(row["profile"]["identity"], "content identity");
    assert_eq!(row["profile"]["memory_notes"], "content memory_notes");
    let notice = &row["soul_change_notices"][0];
    assert_eq!(notice["before_rev"], 3);
    assert_eq!(notice["after_rev"], 4);
    assert_eq!(notice["acknowledged"], false);
    assert!(!notice["diff_summary"].as_str().unwrap().is_empty());
    let ack = json!({"id":"b","acknowledge":notice["id"]});
    refused(&call(&f.db, "elsewhere", "bot_remember", ack.clone()));
    refused(&call(&f.db, "chat", "bot_remember", ack.clone()));
    f.db.execute_batch("INSERT INTO thread_run_settings VALUES('chat','user-turn','{}');
        INSERT INTO messages(thread_id,role,body,request) VALUES('chat','user','Acknowledge the change','user-turn');").unwrap();
    assert_eq!(
        call(&f.db, "chat", "bot_remember", ack)["acknowledged"],
        true
    );
    assert_eq!(list()["soul_change_notices"], json!([]));
    crate::profile::ProfileRoot(f._profile.path().into())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let edited = call(
        &f.db,
        "chat",
        "bot_remember",
        json!({"id":"b","replace":[{"from":"content soul","to":"new tone"}]}),
    );
    assert_eq!(edited["soul_change_notice"]["after_rev"], 5, "{edited}");
    assert!(
        soul_notice().starts_with("봇이 SOUL을 수정했어요 (v4 → v5).\n"),
        "{}",
        soul_notice()
    );
    assert_eq!(list()["profile"]["soul"], "new tone");
    assert_eq!(list()["soul_change_notices"].as_array().unwrap().len(), 1);
}

#[test]
fn a_layer_edit_preserves_legacy_sections_and_cannot_smuggle_a_soul_heading() {
    let f = fixture();
    f.db.execute("UPDATE spaces SET memory=? WHERE id='b'",["## SOUL\nSteady\n## Curated Facts\nKeep facts\n## Do-Not Rules\nNo sending\n## Open Threads\nReview"]).unwrap();
    let revision = {
        let mut peer = database(f._profile.path()).unwrap();
        let _lock = peer
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        let listed = call(&f.db, "chat", "bots", json!({}));
        listed["bots"][0]["revision"].as_i64().unwrap()
    };
    assert_eq!(revision, 1);
    let edit = |value: &str| {
        call(
            &f.db,
            "chat",
            "bot_remember",
            json!({"id":"b","layer":"identity","value":value,"expectedRevision":revision}),
        )
    };
    refused(&edit("Name\n## SOUL\nOverwrite"));
    let row = edit("Name");
    assert_eq!(row["profile"]["soul"], "Steady");
    assert_eq!(row["profile"]["memory_notes"], "Keep facts");
    assert!(row["memory"].as_str().unwrap().contains("No sending"));
    assert!(row["memory"].as_str().unwrap().contains("Review"));
    assert!(row["soul_change_notice"].is_null());
}

#[test]
fn bot_run_isolates_only_build_and_reuses_the_original_delegation() {
    let mut f = fixture();
    core::direct(&f.db);
    crate::organizations::project_git::tests::repository(f._folders[0].path());
    let starts = std::cell::RefCell::new(Vec::new());
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f._profile.path(),
        thread: "chat",
        options: &options,
        read_only: false,
        notify: &|effect| {
            if let super::super::Effect::Start { thread, text, .. } = effect {
                starts
                    .borrow_mut()
                    .push((thread.to_owned(), text.to_owned()));
            }
        },
    };
    let run = |tier: &str| {
        tool(
            &ctx,
            "bot_run",
            &json!({"requestId":tier,"projectId":f.project,"prompt":"Change code","tier":tier}),
        )
    };
    for tier in ["design", "review"] {
        let result = run(tier);
        assert_eq!(result["started"], true, "{result}");
        assert!(result.get("worktree").is_none());
        assert_eq!(starts.borrow().last().unwrap().1, "Change code");
        assert_eq!(count(&f.db, "SELECT count(*) FROM project_features"), 0);
    }
    let asked = run("build");
    assert_eq!(asked["chooseFeature"], true, "{asked}");
    assert_eq!(
        count(&f.db, "SELECT count(*) FROM tasks WHERE request='build'"),
        0
    );
    let result = tool(
        &ctx,
        "bot_run",
        &json!({"requestId":"build","projectId":f.project,"prompt":"Change code","tier":"build","feature":{"new":{"title":"Change","kind":"feat","name":"change"}}}),
    );
    assert_eq!(result["started"], true, "{result}");
    let child = result["sessionId"].as_str().unwrap();
    let branch = "feat/change".to_owned();
    let tree = f
        ._profile
        .path()
        .canonicalize()
        .unwrap()
        .join("worktrees")
        .join(child);
    assert_eq!(
        result["worktree"],
        json!({"active":true,"branch":branch,"path":tree,"repositories":[]})
    );
    assert!(tree.join("example").is_file());
    let again = run("build");
    assert_eq!(again["started"], false, "{again}");
    assert_eq!(again["sessionId"], child);
    assert_eq!(again["worktree"], result["worktree"]);
    let starts = starts.borrow();
    assert_eq!(starts.len(), 3);
    assert_eq!(starts[2].0, child);
    let text = &starts[2].1;
    assert!(text.starts_with("Change code\n\n"));
    assert!(text.contains(tree.to_str().unwrap()));
    assert!(text.contains(&format!("Commit verified changes to {branch}")));
    assert!(text.contains("Do not merge directly into main or the base branch"));
    assert!(text.contains("user approval"));
    assert_eq!(
        count(
            &f.db,
            "SELECT count(*) FROM tasks WHERE request='build' AND prompt='Change code'"
        ),
        1
    );
    let turn = model::Turn {
        id: child.to_owned(),
        request: "build".into(),
        text: text.clone(),
    };
    model::turn(&mut f.db, &turn, |ctx| {
        assert_eq!(ctx.cwd.as_deref(), tree.to_str());
        Ok("Verified".into())
    })
    .unwrap();
    let draft: String =
        f.db.query_row("SELECT draft FROM threads WHERE id=?", [child], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(draft, "");
    let report = autonomy::claim(&mut f.db).unwrap().unwrap();
    assert!(report
        .turn
        .text
        .contains(&format!("Worktree branch: {branch}")));
    model::turn(&mut f.db, &report.turn, |_| Ok("Summary".into())).unwrap();
    let page = model::feed::page(&f.db, "chat", None, None, None).unwrap();
    let summary = page["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(summary["reports"][0]["body"], "Verified");
    let result = call(
        &f.db,
        "chat",
        "conversation_history",
        json!({"reportMessage":summary["id"],"reportIndex":0}),
    );
    assert_eq!(result["text"], "Verified", "{result}");
    let history = call(&f.db, "chat", "conversation_history", json!({}));
    assert!(!history.to_string().contains("Verified"));
}

#[test]
fn bot_run_isolates_or_releases_the_slot_without_starting_in_the_source() {
    let f = fixture();
    core::direct(&f.db);
    crate::organizations::project_git::tests::repository(f._folders[0].path());
    std::fs::write(f._profile.path().join("worktrees"), "unavailable").unwrap();
    let result = call(
        &f.db,
        "chat",
        "bot_run",
        json!({"requestId":"blocked","projectId":f.project,"prompt":"Change code","tier":"build","feature":{"new":{"title":"Change","kind":"feat","name":"change"}}}),
    );
    assert!(result["error"].is_string(), "{result}");
    assert_eq!(
        count(&f.db, "SELECT count(*) FROM tasks WHERE state='ready'"),
        0
    );
}

#[test]
fn a_brief_names_the_task_and_is_handed_over_as_sections() {
    let f = fixture();
    core::direct(&f.db);
    let missing = call(
        &f.db,
        "chat",
        "bot_run",
        json!({"requestId":"brief","projectId":f.project,"brief":{"title":"Tidy the plan","goal":"Make the plan scannable.","steps":["Split the table"]},"tier":"review"}),
    );
    assert!(
        missing["error"].as_str().unwrap().contains("question"),
        "{missing}"
    );
    let brief = json!({"title":"Tidy the plan","question":"Can the plan be read at a glance?","goal":"Make the plan scannable.","steps":["Split the table"],"doneWhen":["Saved"]});
    let started = call(
        &f.db,
        "chat",
        "bot_run",
        json!({"requestId":"brief","projectId":f.project,"brief":brief,"tier":"review"}),
    );
    let child = started["sessionId"].as_str().expect("started task");
    let (title, prompt): (String, String) =
        f.db.query_row(
            "SELECT t.title,k.prompt FROM tasks k JOIN threads t ON t.id=k.child_thread_id WHERE k.child_thread_id=?",
            [child],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(title, "Tidy the plan");
    assert_eq!(
        prompt,
        "Make the plan scannable.\n\n## Answer first\nCan the plan be read at a glance?\nAs soon as you have the answer, report it with task_result {status:\"partial\",lead,items:[{label,detail}],plan?,evidence,evidenceKind,basis,remaining} before the remaining steps. Do not put a prose paragraph in answer; put a 1-2 sentence conclusion in lead and structured facts in items (1..12 label/detail pairs). evidenceKind is direct when a source directly records the asked fact and inferred when a related fact stands in; basis names that source or what the inference rests on.\n\n## Steps\n1. Split the table\n\n## Done when\n- Saved"
    );
}

#[path = "bot_core_tests.rs"]
mod core;

#[test]
fn project_folder_blocks_outside_writes_before_start_or_resume_but_allows_references() {
    let f = fixture();
    core::direct(&f.db);
    let run = |id: &str, prompt: &str, child: Option<&str>| {
        let mut args = json!({"requestId":id,"projectId":f.project,"prompt":prompt});
        if let Some(session) = child {
            args["sessionId"] = json!(session);
        }
        call(&f.db, "chat", "bot_run", args)
    };
    std::os::unix::fs::symlink(f._folders[1].path(), f._folders[0].path().join("outside")).unwrap();
    for prompt in [
        "Save to /tmp/out.png",
        "/private/Application Support/agent-home/other/out.png에 저장해",
        "Write to file:///tmp/scene.png",
        "cp ./in.png /tmp/copy.png",
        "생성 위치: /tmp/art",
        "Save to ./outside/result.png",
        "../other/out.png에 저장해",
        "Write into \"/private/Application Support/agent-home/other/final\"",
        "결과는 ~/elsewhere/out.png에 만들어",
    ] {
        assert!(
            refused(&run("bad", prompt, None)).contains("project"),
            "{prompt}"
        );
    }
    let reason = refused(&run("bad", "Save to /tmp/out.png", None));
    assert!(
        reason.contains("/tmp/out.png") && reason.contains("Read-only reference:"),
        "{reason}"
    );
    assert_eq!(count(&f.db, "SELECT count(*) FROM tasks"), 0);
    for prompt in [
        "생성된 /tmp/clip.mp4를 분석해",
        "결과 비교\nRead-only reference: /tmp/output/render.png",
    ] {
        assert!(
            !super::super::write_paths::blocked(f._folders[0].path(), prompt),
            "{prompt}"
        );
    }
    let result = run(
        "good",
        "Read /tmp/input.png as reference and save to ./out.png",
        None,
    );
    assert_eq!(result["started"], true, "{result}");
    let child = result["sessionId"].as_str().unwrap();
    assert!(refused(&run("outside", "save to /tmp/copy", Some(child))).contains("project"));
    assert_eq!(count(&f.db, "SELECT count(*) FROM followups"), 0);
}

#[test]
fn a_bot_starts_independent_tasks_together_and_waits_for_all_of_them_once() {
    let f = fixture();
    core::direct(&f.db);
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f._profile.path(),
        thread: "chat",
        options: &options,
        read_only: false,
        notify: &|_| {},
    };
    let sessions: Vec<String> = ["check-logs", "check-metrics", "check-alerts"]
        .iter()
        .map(|id| {
            let started = tool(
                &ctx,
                "bot_run",
                &json!({"requestId":id,"projectId":f.project,"prompt":format!("Investigate {id}"),"tier":"review"}),
            );
            assert_eq!(started["started"], true, "{started}");
            started["sessionId"].as_str().unwrap().to_owned()
        })
        .collect();
    assert_eq!(
        count(
            &f.db,
            "SELECT count(*) FROM tasks WHERE parent_thread_id='chat' AND state='ready'"
        ),
        3
    );
    let targets: Vec<Value> = sessions
        .iter()
        .map(|id| json!({"kind":"session","target":id}))
        .collect();
    let parked = tool(
        &ctx,
        "wait_for",
        &json!({"targets":targets,"policy":"allSettled","reason":"Compare the three findings"}),
    );
    assert_eq!(parked["waiting"], true, "{parked}");
    let waiting = database(f._profile.path()).unwrap();
    assert_eq!(count(&waiting, "SELECT count(*) FROM wait_group_items"), 3);
}

fn read_only_call(db: &Connection, thread: &str, action: &str, args: Value) -> Value {
    let file = db.path().map(std::path::PathBuf::from).unwrap();
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    tool(
        &Context {
            db,
            root: file.parent().unwrap(),
            thread,
            options: &options,
            notify: &|_| {},
            read_only: true,
        },
        action,
        &args,
    )
}

#[test]
fn a_bot_and_its_delegated_tasks_keep_a_work_log_scoped_to_that_bot() {
    let f = fixture();
    f.db.execute_batch(
        "INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES('r-log','chat','work','Ship it');",
    )
    .unwrap();
    let added = call(
        &f.db,
        "chat",
        "bot_log",
        json!({"action":"add","key":"v2-9","title":"v2.9 shipped","body":"Staging checked","source":"task:work"}),
    );
    assert_eq!(added["entry"]["key"], "v2-9", "{added}");
    assert_eq!(added["updated"], false);
    let from_task = call(
        &f.db,
        "work",
        "bot_log",
        json!({"action":"add","title":"Release notes drafted","body":"Draft in docs"}),
    );
    assert!(from_task["entry"]["key"].is_string(), "{from_task}");
    let listed = call(&f.db, "chat", "bot_log", json!({"action":"list","limit":5}));
    assert_eq!(listed["entries"].as_array().unwrap().len(), 2, "{listed}");
    let read = call(
        &f.db,
        "work",
        "bot_log",
        json!({"action":"read","key":"v2-9"}),
    );
    assert_eq!(read["entry"]["body"], "Staging checked");
    let found = call(
        &f.db,
        "chat",
        "bot_log",
        json!({"action":"search","query":"notes"}),
    );
    assert_eq!(found["entries"][0]["title"], "Release notes drafted");
    let other = call(&f.db, "elsewhere", "bot_log", json!({"action":"list"}));
    assert_eq!(other["entries"], json!([]));
    refused(&call(&f.db, "review", "bot_log", json!({"action":"list"})));
    refused(&call(
        &f.db,
        "chat",
        "bot_log",
        json!({"action":"add","title":"x"}),
    ));
    refused(&call(
        &f.db,
        "chat",
        "bot_log",
        json!({"action":"add","title":"x","body":"","bot":"x"}),
    ));
    refused(&read_only_call(
        &f.db,
        "chat",
        "bot_log",
        json!({"action":"add","title":"x","body":""}),
    ));
    let still = read_only_call(&f.db, "chat", "bot_log", json!({"action":"list"}));
    assert_eq!(still["entries"].as_array().unwrap().len(), 2, "{still}");
    let context = crate::today::bots::sections(&f.db, "chat").unwrap();
    let index = &context
        .iter()
        .find(|(name, _)| *name == "bot_log")
        .unwrap()
        .1;
    assert!(index.contains("v2-9 · v2.9 shipped · "), "{index}");
    let task_context = crate::today::bots::sections(&f.db, "work").unwrap();
    assert!(task_context
        .iter()
        .any(|(name, text)| *name == "bot_log" && text.contains("v2-9")));
}

#[test]
fn a_full_memory_returns_json_naming_the_oldest_and_longest_lines_and_the_work_log_ones() {
    let f = fixture();
    let filler = "Keep reviews short and kind ".repeat(40);
    let mut lines = vec![
        "2026-12-01 v1.2 배포 완료".to_owned(),
        "Release checklist lives in the wiki".to_owned(),
        filler.trim().to_owned(),
    ];
    while lines.iter().map(|l| l.chars().count() + 1).sum::<usize>() < 7900 {
        lines.push(format!("Fact {} about the release process", lines.len()));
    }
    f.db.execute(
        "UPDATE spaces SET memory=? WHERE id='b'",
        [lines.join("\n")],
    )
    .unwrap();
    let before: String =
        f.db.query_row("SELECT memory FROM spaces WHERE id='b'", [], |r| r.get(0))
            .unwrap();
    let full = call(
        &f.db,
        "chat",
        "bot_remember",
        json!({"id":"b","section":"facts","add":["x".repeat(400)]}),
    );
    let message = refused(&full);
    assert!(message.contains("bot_log"), "{message}");
    let report = &full["memoryFull"];
    assert_eq!(report["maxChars"], 8000);
    assert!(report["needToFree"].as_u64().unwrap() > 0);
    assert!(report["afterChars"].as_u64().unwrap() > 8000);
    let other = &report["sections"]["other"];
    assert_eq!(other["oldest"][0]["index"], 0);
    assert_eq!(other["oldest"][0]["excerpt"], "2026-12-01 v1.2 배포 완료");
    assert_eq!(other["longest"][0]["index"], 2);
    assert_eq!(other["longest"][0]["chars"], filler.trim().chars().count());
    assert!(
        other["longest"][0]["excerpt"]
            .as_str()
            .unwrap()
            .chars()
            .count()
            <= 60
    );
    assert!(other["oldest"].as_array().unwrap().len() <= 5);
    assert_eq!(report["workLog"][0]["section"], "other");
    assert_eq!(report["workLog"][0]["index"], 0);
    assert!(report["suggestion"].as_str().unwrap().contains("bot_log"));
    let after: String =
        f.db.query_row("SELECT memory FROM spaces WHERE id='b'", [], |r| r.get(0))
            .unwrap();
    assert_eq!(before, after);
    let freed = call(
        &f.db,
        "chat",
        "bot_remember",
        json!({"id":"b","section":"facts","add":["x".repeat(400)],"remove":["Keep reviews short"]}),
    );
    assert!(freed.get("error").is_none(), "{freed}");
}

#[test]
fn resuming_a_task_reports_followup_id_and_pending_ahead_and_merge_waiver_allows_ff() {
    let f = fixture();
    core::direct(&f.db);
    crate::organizations::project_git::tests::repository(f._folders[0].path());
    let starts = std::cell::RefCell::new(Vec::<(String, String)>::new());
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f._profile.path(),
        thread: "chat",
        options: &options,
        notify: &|effect| {
            if let super::super::Effect::Start { thread, text, .. } = effect {
                starts
                    .borrow_mut()
                    .push((thread.to_owned(), text.to_owned()));
            }
        },
        read_only: false,
    };
    let allow = tool(&ctx, "bot_allow", &json!({"id":"b","allow":["merge"]}));
    assert_eq!(allow["allow"], json!(["merge"]));
    let started = tool(
        &ctx,
        "bot_run",
        &json!({"requestId":"ff-1","projectId":f.project,"prompt":"Fix bug","tier":"build","feature":{"new":{"title":"Fix bug","kind":"fix","name":"bug"}}}),
    );
    assert_eq!(started["started"], true, "{started}");
    let child = started["sessionId"].as_str().unwrap();
    let start_text = &starts.borrow()[0].1;
    assert!(
        start_text.contains("fast-forward merging verified changes"),
        "{start_text}"
    );
    assert!(
        !start_text.contains("Do not merge directly into main"),
        "{start_text}"
    );
    for idx in 1..=30 {
        f.db.execute(
            "INSERT INTO followups(thread_id,text,options,rank,state) VALUES(?1,?2,'{}',?3,'failed')",
            rusqlite::params![child, format!("old {idx}"), idx],
        )
        .unwrap();
    }
    let resumed = tool(
        &ctx,
        "bot_run",
        &json!({"requestId":"ff-2","projectId":f.project,"sessionId":child,"prompt":"Deploy"}),
    );
    assert_eq!(resumed["started"], true, "{resumed}");
    assert!(resumed.get("queue").is_none(), "{resumed}");
    assert!(resumed["followupId"].as_i64().unwrap() >= 31, "{resumed}");
    assert_eq!(resumed["pendingAhead"], 0, "{resumed}");
    let with_envelope = tool(
        &ctx,
        "bot_run",
        &json!({
            "requestId":"ff-3",
            "projectId":f.project,
            "sessionId":child,
            "prompt":"Verify",
            "grants":["ff_merge"],
            "refs":["commit:eda4b64"]
        }),
    );
    assert_eq!(with_envelope["started"], true, "{with_envelope}");
    let queued_text: String =
        f.db.query_row(
            "SELECT text FROM followups WHERE id=?",
            [with_envelope["followupId"].as_i64().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!queued_text.contains("[t2e-envelope]"), "{queued_text}");
    let envelope = crate::workspace::model::delegation::read_envelope(&f.db, child)
        .unwrap()
        .expect("expected structured task envelope");
    assert_eq!(envelope.grants, vec!["ff_merge".to_owned()]);
    assert_eq!(envelope.refs, vec!["commit:eda4b64".to_owned()]);

    f.db.execute("DELETE FROM bot_ask WHERE bot_id='b'", [])
        .unwrap();
    let denied = tool(
        &ctx,
        "bot_run",
        &json!({
            "requestId":"ff-4",
            "projectId":f.project,
            "sessionId":child,
            "prompt":"Verify",
            "grants":["ff_merge"]
        }),
    );
    assert!(
        denied["error"]
            .as_str()
            .unwrap_or("")
            .contains("Cannot grant merge"),
        "{denied}"
    );
}

#[test]
fn the_bot_report_names_work_that_ended_unfinished_unreported_or_unchecked() {
    let mut f = fixture();
    core::direct(&f.db);
    let cases = [
        (
            "left",
            r#"{"status":"incomplete","remaining":["Fix the spoon","Rebuild the clip"]}"#,
            "Unfinished · 2 left: Fix the spoon · ",
        ),
        ("silent", r#"{"status":"unverified"}"#, "No report · "),
        (
            "loose",
            r#"{"status":"completed","caveats":["390px was not checked"]}"#,
            "Not checked · 1 left: 390px was not checked · ",
        ),
    ];
    let children: Vec<String> = cases
        .iter()
        .map(|(key, _, _)| {
            let made = call(
                &f.db,
                "chat",
                "bot_run",
                json!({"requestId":key,"projectId":f.project,"prompt":"Check the page","tier":"review"}),
            );
            made["sessionId"]
                .as_str()
                .unwrap_or_else(|| panic!("{made}"))
                .to_owned()
        })
        .collect();
    for ((key, outcome, expected), child) in cases.into_iter().zip(children) {
        let turn = model::Turn {
            id: child.clone(),
            request: key.into(),
            text: "Check the page".into(),
        };
        model::turn(&mut f.db, &turn, |_| Ok("Answer".into())).unwrap();
        f.db.execute(
            "INSERT OR REPLACE INTO run_outcomes(thread_id,request,body) VALUES(?,?,?)",
            rusqlite::params![child, key, outcome],
        )
        .unwrap();
        let report = autonomy::claim(&mut f.db).unwrap().unwrap();
        assert!(report.turn.text.contains(expected), "{}", report.turn.text);
        assert!(
            report
                .turn
                .text
                .contains("end by asking whether to continue it or drop it"),
            "{}",
            report.turn.text
        );
        assert!(
            report
                .turn
                .text
                .contains("kept copy of a file the task made in its work folder"),
            "{}",
            report.turn.text
        );
        model::turn(&mut f.db, &report.turn, |_| Ok("Summary".into())).unwrap();
        let index =
            crate::workspace::model::query(&f.db, crate::workspace::model::Query::RendererIndex)
                .unwrap();
        let session = index["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == child.as_str())
            .unwrap()
            .clone();
        assert!(session["leftover"]["kind"].is_string(), "{session}");
        crate::workspace::model::mutate_data(
            &mut f.db,
            crate::workspace::model::Mutation::SettleTask { id: child.clone() },
        )
        .unwrap();
        let index =
            crate::workspace::model::query(&f.db, crate::workspace::model::Query::RendererIndex)
                .unwrap();
        let session = index["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == child.as_str())
            .unwrap()
            .clone();
        assert!(session.get("leftover").is_none(), "{session}");
        assert_eq!(session["settled"]["byBot"], false, "{session}");
    }
}

#[test]
fn a_build_task_without_a_list_works_in_place_in_a_folder_with_no_repository() {
    let f = fixture();
    core::direct(&f.db);
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f._profile.path(),
        thread: "chat",
        options: &options,
        read_only: false,
        notify: &|_| {},
    };
    let plain = tool(
        &ctx,
        "bot_run",
        &json!({"requestId":"plain","projectId":f.project,"prompt":"Tidy the notes","tier":"build"}),
    );
    assert_eq!(plain["started"], true, "{plain}");
    assert!(plain.get("chooseFeature").is_none(), "{plain}");
}

#[test]
fn bot_run_checks_out_only_what_the_task_says_it_changes() {
    let f = fixture();
    core::direct(&f.db);
    let folder = f._folders[0].path();
    for name in ["app", "docs"] {
        std::fs::create_dir(folder.join(name)).unwrap();
        crate::organizations::project_git::tests::repository(&folder.join(name));
    }
    let starts = std::cell::RefCell::new(Vec::new());
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f._profile.path(),
        thread: "chat",
        options: &options,
        read_only: false,
        notify: &|effect| {
            if let super::super::Effect::Start { text, .. } = effect {
                starts.borrow_mut().push(text.to_owned());
            }
        },
    };
    let run = |request: &str, extra: Value| {
        let mut args = json!({"requestId":request,"projectId":f.project,"prompt":"Check the build","tier":"build"});
        for (key, value) in extra.as_object().unwrap() {
            args[key] = value.clone();
        }
        tool(&ctx, "bot_run", &args)
    };
    let trees = f._profile.path().canonicalize().unwrap().join("worktrees");

    let looked = run("look", json!({"changes":[]}));
    assert_eq!(looked["started"], true, "{looked}");
    assert!(looked.get("worktree").is_none(), "{looked}");
    assert_eq!(starts.borrow().last().unwrap(), "Check the build");
    assert_eq!(
        count(
            &f.db,
            "SELECT count(*) FROM project_features WHERE branch<>''"
        ),
        0
    );
    assert!(!trees.join(looked["sessionId"].as_str().unwrap()).exists());

    for wrong in [json!({"changes":"app"}), json!({"changes":[1]})] {
        assert!(refused(&run("wrong", wrong)).contains("changes is a list"));
    }
    let unknown = refused(&run("unknown", json!({"changes":["api"]})));
    assert!(unknown.contains("app, docs"), "{unknown}");
    assert_eq!(
        count(
            &f.db,
            "SELECT count(*) FROM tasks WHERE request IN ('wrong','unknown')"
        ),
        0,
        "a refused list starts nothing, so the same request can be sent again"
    );

    let choose = run("edit", json!({"changes":["app"]}));
    assert_eq!(choose["chooseFeature"], true, "{choose}");
    assert_eq!(
        count(
            &f.db,
            "SELECT count(*) FROM project_features WHERE branch<>''"
        ),
        0
    );
    let unlisted = run("unlisted", json!({}));
    assert_eq!(unlisted["chooseFeature"], true, "{unlisted}");
    assert_eq!(
        count(&f.db, "SELECT count(*) FROM tasks WHERE request='unlisted'"),
        0,
        "a build task without a list still asks which feature it belongs to"
    );
    let edited = run(
        "edit",
        json!({"changes":["app"],"feature":{"new":{"title":"Share","kind":"feat","name":"share"}}}),
    );
    assert_eq!(edited["worktree"]["branch"], "feat/share");
    let id = edited["featureId"].as_str().unwrap();
    let child = edited["sessionId"].as_str().unwrap();
    let pending = "fa".repeat(16);
    f.db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES(?1,?2,'Empty')",
        rusqlite::params![pending, f.project],
    )
    .unwrap();
    crate::organizations::project_git::open_workspace(f._profile.path(), &f.db, &pending).unwrap();
    let pending_folder = trees.join(&pending);
    assert!(pending_folder.exists());
    let attached = call(
        &f.db,
        &pending,
        "task_changes",
        json!({"changes":["app"],"feature":{"id":id}}),
    );
    assert_eq!(attached["featureId"], id, "{attached}");
    assert_eq!(attached["worktree"]["path"], edited["worktree"]["path"]);
    assert!(!pending_folder.exists());

    assert!(trees.join(child).join("app/example").is_file(), "{edited}");
    assert!(!trees.join(child).join("docs").exists());
    assert!(edited.get("note").is_none(), "{edited}");
    assert!(starts.borrow().last().unwrap().contains(": app."));

    let next = run(
        "next",
        json!({"changes":["docs"],"feature":{"id":id},"runner":"codex"}),
    );
    assert_eq!(
        next["worktree"]["path"], edited["worktree"]["path"],
        "{next}"
    );
    assert_eq!(next["worktree"]["branch"], "feat/share");
    assert_eq!(
        f.db.query_row(
            "SELECT feature_id FROM threads WHERE id=?1",
            [next["sessionId"].as_str().unwrap()],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        id
    );
    f.db.execute(
        "UPDATE tasks SET state='done' WHERE request IN ('look','next')",
        [],
    )
    .unwrap();
    let follow = run("inherit", json!({"parentId":child,"changes":["app"]}));
    assert_eq!(follow["featureId"], id, "{follow}");
    let read = run("read", json!({"changes":[],"feature":{"id":id}}));
    assert!(read.get("worktree").is_none());
    assert_eq!(
        f.db.query_row(
            "SELECT writes_feature FROM threads WHERE id=?1 AND feature_id=?2",
            rusqlite::params![read["sessionId"].as_str().unwrap(), id],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );

    f.db.execute(
        "UPDATE tasks SET state='done' WHERE request IN ('inherit','read')",
        [],
    )
    .unwrap();
    let unnamed = run(
        "unnamed",
        json!({"feature":{"new":{"title":"Everything","kind":"chore","name":"everything"}}}),
    );
    let child = unnamed["sessionId"].as_str().unwrap();
    assert!(
        trees.join(child).join("docs/example").is_file(),
        "{unnamed}"
    );
    assert!(
        unnamed["note"].as_str().unwrap().contains("changes"),
        "{unnamed}"
    );

    let widened = tool(
        &ctx,
        "bot_run",
        &json!({"requestId":"widen","projectId":f.project,"sessionId":looked["sessionId"],"prompt":"Now fix it","changes":["docs"],"feature":{"new":{"title":"Fix","kind":"fix","name":"docs"}}}),
    );
    let child = looked["sessionId"].as_str().unwrap();
    assert!(
        trees.join(child).join("docs/example").is_file(),
        "{widened}"
    );
    assert!(widened["worktree"]["path"].is_string(), "{widened}");
    let followup: String =
        f.db.query_row(
            "SELECT text FROM followups WHERE thread_id=? ORDER BY id DESC LIMIT 1",
            [child],
            |r| r.get(0),
        )
        .unwrap();
    assert!(followup.starts_with("Now fix it\n\n"), "{followup}");
    assert!(followup.contains(": docs."), "{followup}");

    let reused = tool(
        &ctx,
        "bot_run",
        &json!({"requestId":"widen","projectId":f.project,"sessionId":child,"prompt":"Something else","changes":["app"]}),
    );
    assert!(reused["error"].is_string(), "{reused}");
    assert!(
        !trees.join(child).join("app").exists(),
        "a continuation that is refused checks nothing out"
    );
}

fn press_task_card(
    db: &mut Connection,
    project: &str,
    message: i64,
    changes: Option<Value>,
) -> Result<Value, String> {
    let mut option = json!({"label":"Go","type":"bot_run","botId":"b","projectId":project,"tier":"build","prompt":format!("Check {message}")});
    if let Some(changes) = changes {
        option["changes"] = changes;
    }
    let source = json!({"options":[option]}).to_string();
    db.execute(
        "INSERT INTO messages(id,thread_id,role,body) VALUES(?,'chat','assistant',?)",
        params![message, format!("Next\n```t2e-next\n{source}\n```")],
    )
    .unwrap();
    let choice = serde_json::from_value(
        json!({"thread":"chat","message":message,"source":source,"option":0}),
    )
    .unwrap();
    model::mutate(db, model::Mutation::CardTask(choice))
}

#[test]
fn a_task_card_checks_out_what_its_option_says_the_task_changes() {
    use crate::organizations::project_git;
    let mut f = fixture();
    core::direct(&f.db);
    let folder = f._folders[0].path().to_path_buf();
    for name in ["app", "docs"] {
        std::fs::create_dir(folder.join(name)).unwrap();
        project_git::tests::repository(&folder.join(name));
    }
    let root = f._profile.path().to_path_buf();
    let trees = root.canonicalize().unwrap().join("worktrees");
    let project = f.project.clone();
    let first_message = |db: &Connection, card: &Value| {
        project_git::brief_for_screen_task(
            &root,
            db,
            card["id"].as_str().unwrap(),
            card["request"].as_str().unwrap(),
            "Go",
        )
        .unwrap()
    };

    let unknown = press_task_card(&mut f.db, &project, 101, Some(json!(["api"]))).unwrap_err();
    assert!(unknown.contains("app, docs"), "{unknown}");
    assert_eq!(count(&f.db, "SELECT count(*) FROM tasks"), 0);

    let looking = press_task_card(&mut f.db, &project, 102, Some(json!([]))).unwrap();
    assert_eq!(first_message(&f.db, &looking), "Go");
    assert!(!trees.join(looking["id"].as_str().unwrap()).exists());

    let editing = press_task_card(&mut f.db, &project, 103, Some(json!(["app"]))).unwrap();
    let tree = trees.join(editing["id"].as_str().unwrap());
    assert!(tree.join("app/example").is_file());
    assert!(first_message(&f.db, &editing).contains(": app."));
    assert!(!tree.join("docs").exists());

    let unnamed = press_task_card(&mut f.db, &project, 104, None).unwrap();
    let child = unnamed["id"].as_str().unwrap().to_owned();
    let tree = trees.join(&child);
    assert!(
        !tree.exists(),
        "nothing is decided when the card is pressed"
    );
    assert!(first_message(&f.db, &unnamed).contains("task_changes"));
    assert!(
        std::fs::read_dir(&tree).unwrap().next().is_none(),
        "the task starts in an empty workspace"
    );
    let unknown = refused(&call(
        &f.db,
        &child,
        "task_changes",
        json!({"changes":["api"]}),
    ));
    assert!(unknown.contains("app, docs"), "{unknown}");
    let nothing = call(&f.db, &child, "task_changes", json!({"changes":[]}));
    assert_eq!(nothing["changes"], json!([]), "{nothing}");
    assert_eq!(
        call(&f.db, &child, "task_changes", json!({"changes":["docs"]}))["chooseFeature"],
        true
    );
    let checked = call(
        &f.db,
        &child,
        "task_changes",
        json!({"changes":["docs"],"feature":{"new":{"title":"Docs","kind":"docs","name":"guide"}}}),
    );
    assert_eq!(
        checked["worktree"]["repositories"],
        json!(["docs"]),
        "{checked}"
    );
    assert!(checked["instruction"].as_str().unwrap().contains(": docs."));
    assert_eq!(checked["featureId"], child);
    let tree = std::path::Path::new(checked["worktree"]["path"].as_str().unwrap());
    assert!(tree.join("docs/example").is_file());
    assert!(!tree.join("app").exists());

    assert!(refused(&call(
        &f.db,
        "chat",
        "task_changes",
        json!({"changes":["docs"]})
    ))
    .contains("project conversation"));
    assert!(refused(&call(
        &f.db,
        "work",
        "task_changes",
        json!({"changes":["docs"]})
    ))
    .contains("project folder itself"));
    assert!(refused(&read_only_call(
        &f.db,
        &child,
        "task_changes",
        json!({"changes":["app"]})
    ))
    .contains("read-only"));
}
