use super::*;
use crate::workspace::model::{self, database};
use rusqlite::Connection;
use std::cell::RefCell;

struct Fixture {
    profile: tempfile::TempDir,
    _folders: Vec<tempfile::TempDir>,
    db: Connection,
    thread: String,
    foreign: String,
    personal: (String, i64),
    company: (String, i64),
}

fn act(db: &mut Connection, data: Value) -> Value {
    model::mutate(db, serde_json::from_value(data).unwrap()).unwrap()
}

fn id(v: &Value) -> String {
    v["id"].as_str().unwrap().to_owned()
}

fn inbox(f: &Fixture, request: Value) -> Value {
    crate::inbox::act(
        &ProfileRoot(f.profile.path().to_path_buf()),
        serde_json::from_value(request).unwrap(),
    )
    .unwrap()
}

fn seed(profile: &std::path::Path, org: &str) -> (String, i64) {
    let mut db = database(profile).unwrap();
    crate::inbox::model::setup(&db).unwrap();
    let source = crate::inbox::model::dispatch(
        &mut db,
        serde_json::from_value(
            json!({"kind":"saveSource","organization":org,"name":"Team chat","service":"slack",
            "connector":"fd86508a-e822-4106-a473-5dc073f47777","revision":1,"readAction":"history",
            "replyAction":"reply","account":null,"target":"channel-id","place":"Support"}),
        )
        .unwrap(),
    )
    .unwrap();
    let source = id(&source);
    crate::inbox::model::ingest_on(
        &mut db,
        org,
        &source,
        &json!({"messages":[{"ts":format!("{org}-1"),"user":"Guest","text":format!("{org} question?"),"thread_ts":"thread"}]}),
        chrono::Local::now().date_naive(),
    )
    .unwrap();
    let notice = crate::inbox::model::notice_page(&db, org, "", false, true, 0).unwrap()[0]["id"]
        .as_i64()
        .unwrap();
    (source, notice)
}

fn fixture() -> Fixture {
    let profile = tempfile::tempdir().unwrap();
    let folders = vec![tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let mut db = database(profile.path()).unwrap();
    let project = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[0].path(),"org":"personal"}),
    );
    let other = act(
        &mut db,
        json!({"kind":"connectProject","path":folders[1].path(),"org":"company"}),
    );
    let thread = id(&act(
        &mut db,
        json!({"kind":"newThread","space":project["id"],"title":"Inbox"}),
    ));
    let foreign = id(&act(
        &mut db,
        json!({"kind":"newThread","space":other["id"],"title":"Elsewhere"}),
    ));
    let personal = seed(profile.path(), "personal");
    let company = seed(profile.path(), "company");
    Fixture {
        profile,
        _folders: folders,
        db,
        thread,
        foreign,
        personal,
        company,
    }
}

struct Run<'a> {
    read_only: bool,
    sending: bool,
    sent: &'a RefCell<Vec<Value>>,
}

fn run_as(f: &Fixture, thread: &str, action: &str, args: Value, how: Run) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread,
        options: &options,
        notify: &|_| {},
        read_only: how.read_only,
    };
    let scope = super::super::scope(&f.db, thread)?;
    let sent = how.sent;
    call_with(
        &ctx,
        &scope,
        action,
        &args,
        &mut |c| {
            sent.borrow_mut().push(c);
            Ok(json!({"ok":true}))
        },
        how.sending,
    )
}

fn run(
    f: &Fixture,
    thread: &str,
    action: &str,
    args: Value,
    sent: &RefCell<Vec<Value>>,
) -> Result<Value> {
    run_as(
        f,
        thread,
        action,
        args,
        Run {
            read_only: false,
            sent,
            sending: true,
        },
    )
}

fn reply_state(f: &Fixture, org: &str) -> Value {
    inbox(
        f,
        json!({"kind":"list","organization":org,"search":"","unread":false,"includeHidden":true,"offset":0}),
    )[0]["replyState"]
        .clone()
}

#[test]
fn inbox_reply_asks_first_and_sends_once_only_with_its_own_approval() {
    let f = fixture();
    let sent = RefCell::new(vec![]);
    let notice = f.personal.1;
    let args = json!({"noticeId":notice,"text":"  On it  "});
    let asked = run(&f, &f.thread, "inbox_reply", args.clone(), &sent).unwrap();
    let approval = &asked["approvalRequired"];
    assert_eq!(approval["operation"], "create");
    assert!(approval["title"].as_str().unwrap().contains("Team chat"));
    assert!(approval["details"].as_str().unwrap().contains("On it"));
    let token = approval["token"].as_str().unwrap().to_owned();
    assert!(sent.borrow().is_empty());
    assert_eq!(reply_state(&f, "personal"), "draft");

    let changed = json!({"noticeId":notice,"text":"Something else","confirmToken":token});
    assert!(run(&f, &f.thread, "inbox_reply", changed, &sent).is_err());
    let mut elsewhere = args.clone();
    elsewhere["confirmToken"] = json!(token);
    assert!(run(&f, &f.foreign, "inbox_reply", elsewhere.clone(), &sent).is_err());
    assert!(sent.borrow().is_empty());

    let done = run(&f, &f.thread, "inbox_reply", elsewhere.clone(), &sent).unwrap();
    assert_eq!(done["sent"], true);
    assert_eq!(sent.borrow().len(), 1);
    assert_eq!(
        sent.borrow()[0]["body"],
        json!({"channel":"channel-id","thread_ts":"thread","text":"On it"})
    );
    assert_eq!(reply_state(&f, "personal"), "sent");

    assert!(run(&f, &f.thread, "inbox_reply", elsewhere, &sent).is_err());
    assert!(run(&f, &f.thread, "inbox_reply", args, &sent).is_err());
    let again = json!({"noticeId":notice,"text":"A second answer"});
    assert!(run(&f, &f.thread, "inbox_reply", again, &sent).is_err());
    assert_eq!(sent.borrow().len(), 1);
}

#[test]
fn a_declined_reply_sends_nothing_and_other_organizations_and_read_only_chats_cannot_reply() {
    let f = fixture();
    let sent = RefCell::new(vec![]);
    let asked = run(
        &f,
        &f.thread,
        "inbox_reply",
        json!({"noticeId":f.personal.1,"text":"Later"}),
        &sent,
    )
    .unwrap();
    assert!(asked["approvalRequired"]["token"].is_string());
    assert!(sent.borrow().is_empty());
    assert_eq!(reply_state(&f, "personal"), "draft");

    let theirs = json!({"noticeId":f.company.1,"text":"Hi"});
    assert!(run(&f, &f.thread, "inbox_reply", theirs, &sent).is_err());
    let mine_from_there = json!({"noticeId":f.personal.1,"text":"Hi"});
    assert!(run(&f, &f.foreign, "inbox_reply", mine_from_there, &sent).is_err());
    let read_only = run_as(
        &f,
        &f.thread,
        "inbox_reply",
        json!({"noticeId":f.personal.1,"text":"Quiet"}),
        Run {
            read_only: true,
            sending: true,
            sent: &sent,
        },
    );
    assert!(read_only.is_err());

    let token = asked["approvalRequired"]["token"].as_str().unwrap();
    let isolated = run_as(
        &f,
        &f.thread,
        "inbox_reply",
        json!({"noticeId":f.personal.1,"text":"Later","confirmToken":token}),
        Run {
            read_only: false,
            sending: false,
            sent: &sent,
        },
    );
    assert!(isolated.is_err());
    assert!(sent.borrow().is_empty());
    assert_eq!(reply_state(&f, "personal"), "draft");
}

#[test]
fn notice_rules_are_listed_added_and_removed_only_in_this_organization() {
    let f = fixture();
    let sent = RefCell::new(vec![]);
    let empty = run(&f, &f.thread, "notice_rules", json!({}), &sent).unwrap();
    assert_eq!(empty, json!({"org":"personal","rules":[]}));
    let added = run(
        &f,
        &f.thread,
        "notice_rules",
        json!({"action":"add","field":"place","term":"Support","label":"hide"}),
        &sent,
    )
    .unwrap();
    assert_eq!(added["rule"]["term"], "Support");
    assert_eq!(added["rule"]["label"], "hide");
    let rule = added["rule"]["id"].as_i64().unwrap();
    let rows = inbox(
        &f,
        json!({"kind":"list","organization":"personal","search":"","unread":false,"includeHidden":true,"offset":0}),
    );
    assert_eq!(rows[0]["bucket"], "hide");
    let theirs = inbox(
        &f,
        json!({"kind":"list","organization":"company","search":"","unread":false,"includeHidden":true,"offset":0}),
    );
    assert_ne!(theirs[0]["bucket"], "hide");

    let listed = run(
        &f,
        &f.thread,
        "notice_rules",
        json!({"action":"list"}),
        &sent,
    )
    .unwrap();
    assert_eq!(listed["rules"].as_array().unwrap().len(), 1);
    let foreign = run(&f, &f.foreign, "notice_rules", json!({}), &sent).unwrap();
    assert_eq!(foreign["rules"], json!([]));
    let remove = json!({"action":"remove","id":rule});
    assert!(run(&f, &f.foreign, "notice_rules", remove.clone(), &sent).is_err());

    let quiet = |args: Value| {
        run_as(
            &f,
            &f.thread,
            "notice_rules",
            args,
            Run {
                read_only: true,
                sending: true,
                sent: &sent,
            },
        )
    };
    assert_eq!(
        quiet(json!({})).unwrap()["rules"].as_array().unwrap().len(),
        1
    );
    assert!(quiet(remove.clone()).is_err());
    assert!(
        quiet(json!({"action":"add","field":"sender","term":"Kim","label":"important"})).is_err()
    );
    assert!(run(
        &f,
        &f.thread,
        "notice_rules",
        json!({"action":"add","field":"sender","term":"Kim","label":"urgent"}),
        &sent
    )
    .is_err());

    run(&f, &f.thread, "notice_rules", remove, &sent).unwrap();
    let after = run(&f, &f.thread, "notice_rules", json!({}), &sent).unwrap();
    assert_eq!(after["rules"], json!([]));
    assert!(sent.borrow().is_empty());
}

#[test]
fn notification_sources_show_status_and_pause_only_this_organizations_sources() {
    let f = fixture();
    let sent = RefCell::new(vec![]);
    let listed = run(&f, &f.thread, "notification_sources", json!({}), &sent).unwrap();
    assert_eq!(listed["org"], "personal");
    let sources = listed["sources"].as_array().unwrap();
    assert_eq!(sources.len(), 1);
    let source = &sources[0];
    assert_eq!(source["id"], f.personal.0.as_str());
    assert_eq!(source["name"], "Team chat");
    assert_eq!(source["service"], "slack");
    assert_eq!(source["enabled"], true);
    assert_eq!(source["canReply"], true);
    assert!(source.get("lastChecked").is_some());

    let pause = json!({"action":"pause","id":f.personal.0});
    assert!(run(&f, &f.foreign, "notification_sources", pause.clone(), &sent).is_err());
    let theirs = json!({"action":"pause","id":f.company.0});
    assert!(run(&f, &f.thread, "notification_sources", theirs, &sent).is_err());
    let quiet = run_as(
        &f,
        &f.thread,
        "notification_sources",
        pause.clone(),
        Run {
            read_only: true,
            sending: true,
            sent: &sent,
        },
    );
    assert!(quiet.is_err());

    let paused = run(&f, &f.thread, "notification_sources", pause, &sent).unwrap();
    assert_eq!(paused["enabled"], false);
    let now = run(
        &f,
        &f.thread,
        "notification_sources",
        json!({"action":"list"}),
        &sent,
    )
    .unwrap();
    assert_eq!(now["sources"][0]["enabled"], false);
    let company = run(&f, &f.foreign, "notification_sources", json!({}), &sent).unwrap();
    assert_eq!(company["sources"][0]["enabled"], true);
    let resumed = run(
        &f,
        &f.thread,
        "notification_sources",
        json!({"action":"resume","id":f.personal.0}),
        &sent,
    )
    .unwrap();
    assert_eq!(resumed["enabled"], true);
    assert!(sent.borrow().is_empty());
}

fn install_telegram(f: &Fixture, org: &str) -> String {
    let manifest = json!({"schemaVersion":1,"packageId":"telegram","name":"Telegram","version":"1.0.0","kind":"connector",
        "provider":"telegram","baseUrl":"https://telegram.org","requiresAuth":true,
        "actions":[{"id":"collect","title":"Unread","operation":"read","path":"/unread"}]});
    let created = crate::artifacts::handle(
        f.profile.path(),
        json!({"op":"create","requestId":uuid::Uuid::new_v4(),"bundle":{"manifest":manifest},
               "context":{"organization":org}}),
    )
    .unwrap();
    id(&created)
}

fn read_telegram(f: &Fixture, thread: &str, args: Value, read_only: bool) -> Result<Value> {
    let options: crate::workspace::Options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let ctx = Context {
        db: &f.db,
        root: f.profile.path(),
        thread,
        options: &options,
        notify: &|_| {},
        read_only,
    };
    let scope = super::super::scope(&f.db, thread)?;
    let root = ProfileRoot(f.profile.path().to_path_buf());
    let account = serde_json::to_vec(
        &json!({"type":"t2e.telegram.v1","apiId":1,"apiHash":"a".repeat(32),
        "session":"synthetic","consent":{"direct":false,"peers":["channel:7","channel:8"]}}),
    )
    .unwrap();
    call_with(
        &ctx,
        &scope,
        "telegram_read",
        &args,
        &mut |c| {
            crate::artifacts::run_with_transport(&root, c, |plan| {
                crate::artifacts::telegram::collect_with(&account, plan, |cap| {
                    let peers: Vec<Value> = cap["consent"]["peers"].as_array().unwrap().clone();
                    let items: Vec<Value> = peers
                        .iter()
                        .enumerate()
                        .map(|(n, peer)| {
                            json!({"peer":peer,"kind":"watched","type":"channel","id":n + 1,
                                "date":"2026-01-01T00:00:00.000Z","title":format!("Room {n}"),
                                "username":"","text":format!("message {n}"),"truncated":false,"hasMedia":false})
                        })
                        .collect();
                    Ok(json!({ "items": items }))
                })
            })
        },
        true,
    )
}

#[test]
fn telegram_read_reads_only_consented_conversations_of_this_organizations_connection() {
    let f = fixture();
    let missing = read_telegram(&f, &f.thread, json!({}), false).unwrap_err();
    assert!(missing.contains("Telegram"), "{missing}");
    let connector = install_telegram(&f, "personal");
    let all = read_telegram(&f, &f.thread, json!({}), true).unwrap();
    assert_eq!(all["org"], "personal");
    assert_eq!(all["connectorId"], connector.as_str());
    let messages = all["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0]["peer"], "channel:7");
    assert_eq!(messages[0]["chat"], "Room 0");
    assert_eq!(messages[0]["text"], "message 0");
    let one = read_telegram(&f, &f.thread, json!({"target":"channel:8"}), false).unwrap();
    assert_eq!(one["messages"].as_array().unwrap().len(), 1);
    assert_eq!(one["messages"][0]["peer"], "channel:8");
    let limited = read_telegram(&f, &f.thread, json!({"limit":1}), false).unwrap();
    assert_eq!(limited["messages"].as_array().unwrap().len(), 1);
    assert_eq!(limited["more"], true);
    assert!(read_telegram(&f, &f.thread, json!({"target":"channel:9"}), false).is_err());
    assert!(read_telegram(&f, &f.foreign, json!({}), false).is_err());
    assert!(read_telegram(&f, &f.foreign, json!({"connectorId":connector}), false).is_err());
}

fn install_feed(f: &Fixture, org: &str, package: &str, actions: Value) -> String {
    let item = crate::artifacts::handle(f.profile.path(),json!({
        "op":"create","requestId":uuid::Uuid::new_v4(),"context":{"organization":org},
        "bundle":{"manifest":{"schemaVersion":1,"packageId":package,"name":"Feed","version":"1.0.0",
        "kind":"connector","baseUrl":"https://feed.example.invalid","actions":actions}}
    })).unwrap();
    id(&item)
}

fn today_feed(f: &Fixture) -> String {
    let feed = install_feed(
        f,
        "personal",
        "feed",
        json!([
            {"id":"list","title":"List","operation":"read","path":"/items"},
            {"id":"reply","title":"Reply","operation":"create","path":"/reply"}
        ]),
    );
    ProfileRoot(f.profile.path().to_owned()).write("organizations",&json!({
        "organizations":[{"id":"personal"},{"id":"company"}],
        "accounts":[
            {"id":"feed-key","owner":"personal","label":"My feed","scope":["personal"],"service":"feed","kind":"api-key","secretRef":"private-alias","token":"private-token"},
            {"id":"shared","owner":"company","label":"Shared","scope":["personal","company"],"service":"feed","needsReconnect":true},
            {"id":"foreign","owner":"company","label":"Private","scope":["company"],"service":"feed"}
        ],
        "connectorBindings":[{"organization":"personal","connectorId":feed,"origin":"https://feed.example.invalid","keyId":"feed-key","service":"feed"}]
    })).unwrap();
    f.db.execute(
        "INSERT INTO threads(id,space,title) VALUES('today-chat','today','Today')",
        [],
    )
    .unwrap();
    feed
}

#[test]
fn notification_sources_candidates_list_only_org_connectors_and_non_secret_accounts() {
    let f = fixture();
    let feed = today_feed(&f);
    let other = install_telegram(&f, "company");
    let write_only = install_feed(
        &f,
        "personal",
        "write-only",
        json!([{"id":"post","title":"Post","operation":"create","path":"/post"}]),
    );
    let sent = RefCell::new(vec![]);
    let read = |args| {
        run_as(
            &f,
            "today-chat",
            "notification_sources",
            args,
            Run {
                read_only: true,
                sending: false,
                sent: &sent,
            },
        )
    };
    assert!(read(json!({"action":"candidates"})).is_err());
    let result = read(json!({"org":"personal","action":"candidates"})).unwrap();
    assert_eq!(result["org"], "personal");
    assert_eq!(result["connectors"].as_array().unwrap().len(), 1);
    let c = &result["connectors"][0];
    assert_eq!(c["connectorId"], feed);
    assert_eq!(c["revision"], 1);
    assert_eq!(c["service"], "generic");
    assert_eq!(c["readActions"], json!(["list"]));
    assert_eq!(c["replyActions"], json!(["reply"]));
    assert_eq!(result["accounts"].as_array().unwrap().len(), 2);
    assert_eq!(result["accounts"][0]["label"], "My feed");
    assert_eq!(result["accounts"][1]["needsReconnect"], true);
    for hidden in [
        "private-alias",
        "secretRef",
        "private-token",
        "foreign",
        &other,
        &write_only,
    ] {
        assert!(!result.to_string().contains(hidden));
    }
    assert_eq!(
        read(json!({"org":"personal"})).unwrap()["collector"]["enabled"],
        false
    );
    assert!(sent.borrow().is_empty());
}

#[test]
fn notification_sources_resolve_read_actions_and_validate_accounts() {
    let f = fixture();
    let feed = today_feed(&f);
    let actions = json!([{"id":"first","title":"First","operation":"read","path":"/first"},{"id":"second","title":"Second","operation":"read","path":"/second"}]);
    let multi = install_feed(&f, "personal", "multi", actions.clone());
    let mut preferred = actions;
    preferred[1]["id"] = json!("collect");
    let collect = install_feed(&f, "personal", "preferred", preferred);
    let sent = RefCell::new(vec![]);
    let register = |args| run(&f, &f.thread, "notification_sources", args, &sent);
    assert!(register(json!({"action":"register","connectorId":feed,"account":"foreign"})).is_err());
    assert!(register(json!({"action":"register","connectorId":multi}))
        .unwrap_err()
        .contains("readAction"));
    for (connector, action, expected) in
        [(multi, Some("first"), "first"), (collect, None, "collect")]
    {
        let result =
            register(json!({"action":"register","connectorId":connector,"readAction":action}))
                .unwrap();
        let source =
            crate::inbox::model::source(&f.db, "personal", &id(&result["source"])).unwrap();
        assert_eq!(source.read_action, expected);
        assert_eq!(source.name, "Feed");
    }
    assert!(sent.borrow().is_empty());
}

#[test]
fn notification_sources_register_sync_collector_and_remove_work_within_org_and_block_read_only() {
    let f = fixture();
    let feed = today_feed(&f);
    let foreign = install_telegram(&f, "company");
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let thread = "today-chat";
    let scope = super::super::scope(&f.db, thread).unwrap();
    let settings = RefCell::new(Vec::new());
    let sends = std::cell::Cell::new(0);
    let invoke = |mut args: Value, read_only: bool, sending: bool| {
        args["org"] = json!("personal");
        let ctx = Context {
            db: &f.db,
            root: f.profile.path(),
            thread,
            options: &options,
            notify: &|_| {},
            read_only,
        };
        call_with_collector(
            &ctx,
            &scope,
            "notification_sources",
            &args,
            &mut |c| {
                assert_eq!(c["context"]["organization"], "personal");
                assert_eq!(c["id"], feed);
                assert_eq!(c["account"], "feed-key");
                assert_eq!(c["action"], "list");
                sends.set(sends.get() + 1);
                Ok(
                    json!({"items":[{"id":format!("item-{}",sends.get()),"title":"Fixture","body":"Alert"}]}),
                )
            },
            sending,
            &mut |on| {
                settings.borrow_mut().push(on);
                Ok(())
            },
        )
    };
    let write = |args| invoke(args, false, true);
    let register = json!({"action":"register","connectorId":feed,"account":"feed-key","name":"Updates","replyAction":"reply","place":"Channel"});
    let enable = json!({"action":"collector","enabled":true});
    for request in [
        register.clone(),
        enable.clone(),
        json!({"action":"remove","id":f.personal.0}),
        json!({"action":"sync"}),
        json!({"action":"resume","id":f.personal.0}),
    ] {
        assert_eq!(invoke(request, true, true).unwrap_err(), READ_ONLY);
    }
    assert!(write(json!({"action":"register","connectorId":foreign})).is_err());
    assert!(write(json!({"action":"remove","id":f.company.0})).is_err());
    assert!(write(json!({"action":"sync","id":f.company.0})).is_err());
    write(json!({"action":"pause","id":f.personal.0})).unwrap();
    assert!(write(enable.clone()).is_err());
    assert!(write(json!({"action":"sync"})).is_err());
    assert!(settings.borrow().is_empty());
    let saved = write(register.clone()).unwrap();
    let source = id(&saved["source"]);
    assert_eq!(write(register).unwrap()["source"]["id"], source);
    let listed = invoke(json!({"action":"list"}), true, false).unwrap();
    let row = listed["sources"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == source)
        .unwrap();
    assert_eq!(row["name"], "Updates");
    assert_eq!(row["service"], "generic");
    assert_eq!(row["place"], "Channel");
    assert_eq!(row["canReply"], true);
    assert!(invoke(json!({"action":"sync"}), false, false)
        .unwrap_err()
        .contains("isolated"));
    assert!(write(json!({"action":"sync","id":false})).is_err());
    assert_eq!(sends.get(), 0);
    let single = write(json!({"action":"sync","id":source})).unwrap();
    assert_eq!(single["synced"], json!([{"id":source,"count":1}]));
    assert_eq!(single["totalCount"], 1);
    let all = write(json!({"action":"sync"})).unwrap();
    assert_eq!(all["synced"], single["synced"]);
    assert_eq!(all["totalCount"], 1);
    assert_eq!(all["errors"], json!([]));
    assert_eq!(
        f.db.query_row(
            "SELECT count(*) FROM notices WHERE source=?",
            [&source],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );
    write(json!({"action":"resume","id":f.personal.0})).unwrap();
    let partial = write(json!({"action":"sync"})).unwrap();
    assert_eq!(partial["totalCount"], 1);
    assert_eq!(partial["errors"][0]["id"], f.personal.0);
    assert_eq!(sends.get(), 3);
    assert_eq!(write(enable).unwrap()["collector"]["enabled"], true);
    assert_eq!(write(json!({})).unwrap()["collector"]["enabled"], true);
    assert_eq!(
        write(json!({"action":"collector","enabled":false})).unwrap()["collector"]["enabled"],
        false
    );
    assert_eq!(*settings.borrow(), [true, false]);
    assert_eq!(
        write(json!({"action":"remove","id":source})).unwrap()["removed"],
        source
    );
    assert_eq!(
        write(json!({})).unwrap()["sources"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(crate::inbox::model::source(&f.db, "company", &f.company.0).is_ok());
}
