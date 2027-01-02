use super::*;
use serde_json::json;
use std::io::Cursor;
fn music_manifest() -> Value {
    json!({"schemaVersion":1,"kind":"connector","packageId":"fixture-music","provider":"generation",
    "name":"Music fixture","version":"1.0.0","baseUrl":"https://api.mureka.ai","requiresAuth":true,
    "actions":[
        {"id":"music","title":"Create","operation":"create","path":"/v1/song/easy-generate"},
        {"id":"status","title":"Query","operation":"read","path":"/v1/song/query"},
        {"id":"health","title":"Check","operation":"read","path":"/v1/account/billing"}
    ]})
}
fn without_studio() -> (tempfile::TempDir, ProfileRoot, rusqlite::Connection) {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(dir.path().to_path_buf()).unwrap();
    let db = super::super::media_host::db(&root.0).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('a','bot','Assist','personal'),('b','bot','Secret','work');INSERT INTO threads(id,space_id,title) VALUES('a1','a','Requests'),('b1','b','Private');").unwrap();
    (dir, root, db)
}
fn fresh() -> (tempfile::TempDir, ProfileRoot, rusqlite::Connection) {
    let (dir, root, db) = without_studio();
    crate::artifacts::handle(
        &root.0,
        json!({"op":"install","context":null,"origin":"local:creative","bundle":spec().unwrap()}),
    )
    .unwrap();
    (dir, root, db)
}
#[test]
fn studio_gallery_joins_conversation_media_project_outputs_and_filters_organization_and_hidden_bots(
) {
    let (dir, root, mut db) = fresh();
    let project = dir.path().canonicalize().unwrap().join("Creative");
    std::fs::create_dir(&project).unwrap();
    std::fs::write(project.join("poster.png"), b"img").unwrap();
    db.execute(
        "INSERT INTO spaces(id,name,kind,org,path) VALUES('p','Creative','project','personal',?)",
        [project.to_str().unwrap()],
    )
    .unwrap();
    super::super::media::store(&mut db, "a1", "slide-1.png", Cursor::new(b"png")).unwrap();
    super::super::media::store(&mut db, "b1", "secret.png", Cursor::new(b"secret")).unwrap();
    let list = index(&root, "personal", "", 0).unwrap();
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
    assert_eq!(list["threads"][0]["id"], "a1");
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"organizations":[],"bots":["a"]}}),
    )
    .unwrap();
    let visible = index(&root, "personal", "", 0).unwrap();
    assert_eq!(visible["items"].as_array().unwrap().len(), 1);
    assert_eq!(visible["items"][0]["name"], "poster.png");
    assert!(visible["threads"].as_array().unwrap().is_empty());
}
#[test]
fn files_of_the_shared_today_conversation_are_listed_for_the_organization_they_were_made_for_or_for_all(
) {
    let (_dir, root, mut db) = fresh();
    root.write(
        "organizations",
        &json!({"organizations":[{"id":"personal"},{"id":"work"}]}),
    )
    .unwrap();
    let shared: String = db
        .query_row("SELECT org FROM spaces WHERE id='today'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(shared, "");
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES('t1','today','Shared')",
        [],
    )
    .unwrap();
    for (job, org, name) in [("j1", "personal", "made.png"), ("j2", "work", "other.png")] {
        let file = super::super::media::store(&mut db, "t1", name, Cursor::new(name)).unwrap();
        db.execute(
            "INSERT INTO creative_jobs(id,thread_id,org,input,state,due,created_at) VALUES(?,'t1',?,'{}','done',0,0)",
            [job, org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO creative_outputs(job,thread_id,digest,name) VALUES(?,'t1',?,?)",
            [job, file.digest.as_str(), name],
        )
        .unwrap();
    }
    super::super::media::store(&mut db, "t1", "attached.png", Cursor::new(b"attached")).unwrap();
    let listed = |org: &str, search: &str, thread: Option<&str>| {
        let list = results(&root, org, search, 0, thread, None).unwrap();
        assert!(list["threads"]
            .as_array()
            .unwrap()
            .iter()
            .all(|thread| thread["id"] != "t1"));
        list["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| {
                let text = |key: &str| item[key].as_str().unwrap().to_owned();
                (text("name"), text("thread"), text("category"))
            })
            .collect::<Vec<_>>()
    };
    let item = |name: &str, thread: &str, category: &str| {
        (name.to_owned(), thread.to_owned(), category.to_owned())
    };
    let made = item("made.png", "t1", "generated");
    assert_eq!(listed("personal", "", None), std::slice::from_ref(&made));
    assert_eq!(
        listed("personal", "", Some("t1")),
        std::slice::from_ref(&made)
    );
    assert_eq!(
        listed("work", "", Some("t1")),
        [item("other.png", "t1", "generated")]
    );
    assert!(listed("personal", "", Some("a1")).is_empty());
    super::super::media::store(&mut db, "a1", "later.png", Cursor::new(b"later")).unwrap();
    assert_eq!(
        listed("personal", "", None),
        [item("later.png", "a1", "attachment"), made.clone()]
    );
    assert_eq!(listed("personal", "MADE", None), [made]);
    let attached = item("attached.png", "t1", "attachment");
    assert_eq!(listed("all", "", None), std::slice::from_ref(&attached));
    assert_eq!(
        listed("all", "", Some("t1")),
        std::slice::from_ref(&attached)
    );
    assert_eq!(listed("all", "ATTACH", None), [attached]);
    assert!(listed("all", "made", None).is_empty());
    assert!(listed("all", "", Some("a1")).is_empty());
    assert!(results(&root, "nobody", "", 0, None, None).is_err());
    db.execute("UPDATE threads SET archived=1 WHERE id='t1'", [])
        .unwrap();
    assert_eq!(
        listed("personal", "", None),
        [item("later.png", "a1", "attachment")]
    );
    assert!(listed("all", "", None).is_empty());
}
#[test]
fn paid_generation_never_repeats_submit_and_archives_once_after_restart() {
    let (_dir, root, db) = fresh();
    let manifest = music_manifest();
    let source=crate::artifacts::handle(&root.0,json!({"op":"install","origin":"local:mureka","context":{"organization":"personal"},"bundle":{"manifest":manifest,"files":{}}})).unwrap();
    let id = source["id"].as_str().unwrap();
    root.write("organizations",&json!({"organizations":[{"id":"personal"}],"connectorBindings":[{"organization":"personal","connectorId":id,"service":"mureka","origin":"https://api.mureka.ai","keyId":"account"}],"accounts":[{"id":"account","scope":["personal"],"service":"mureka"}]})).unwrap();
    let input = json!({"organization":"personal","thread":"a1","connector":id,"revision":source["revision"],"account":"account","kind":"audio","model":"auto","prompt":"River","ratio":"1:1","duration":6,"resolution":"720p","references":[],"schedule":1000});
    let review = queue::review(&root, input.clone(), 1000).unwrap();
    assert!(queue::due(&db, 1000).unwrap().is_empty());
    let job = review["id"].as_str().unwrap();
    queue::confirm(&root, "personal", job, 1000).unwrap();
    let mut sent = vec![];
    let mut send = |call: Value| {
        sent.push(call.clone());
        Ok(if call["action"] == "music" {
            json!({"task":"remote-1"})
        } else {
            json!({"state":"done","urls":["https://cdn.example/sound.wav"]})
        })
    };
    let mut download = |_: &Download| {
        let mut f = tempfile::tempfile().unwrap();
        std::io::Write::write_all(
            &mut f,
            include_bytes!("../../../../tests/creative/fixtures/audio.wav"),
        )
        .unwrap();
        Ok(f)
    };
    engine::tick(&root, 1000, &mut send, &mut download).unwrap();
    engine::tick(&root, 1000, &mut send, &mut download).unwrap();
    engine::tick(&root, 1100, &mut send, &mut download).unwrap();
    engine::tick(&root, 1200, &mut send, &mut download).unwrap();
    assert_eq!(sent.len(), 2);
    assert_eq!(
        job_state(&db, "personal", Some("a1"), job)
            .unwrap()
            .as_deref(),
        Some("done")
    );
    assert_eq!(job_state(&db, "other", None, job).unwrap(), None);
    assert_eq!(job_state(&db, "personal", Some("b1"), job).unwrap(), None);
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM messages WHERE thread_id='a1' AND role='assistant'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    let page = index(&root, "personal", "", 0).unwrap();
    assert_eq!(page["items"][0]["category"], "generated");
    assert!(page["items"][0]["bytes"].as_i64().unwrap() > 100);
    let retry = queue::review(&root, input, 1200).unwrap();
    let retry = retry["id"].as_str().unwrap();
    queue::confirm(&root, "personal", retry, 1200).unwrap();
    let mut ambiguous = 0;
    for now in [1200, 1300] {
        engine::tick(
            &root,
            now,
            &mut |_| {
                ambiguous += 1;
                Err("lost connection".into())
            },
            &mut download,
        )
        .unwrap();
    }
    assert_eq!(ambiguous, 1);
    assert_eq!(
        db.query_row("SELECT state FROM creative_jobs WHERE id=?", [retry], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "uncertain"
    );
}

#[test]
fn a_bot_lists_engines_and_a_free_workflow_on_the_users_own_server_runs_once_to_a_shown_file() {
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::{Arc, Mutex},
    };
    let (_dir, root, db) = without_studio();
    assert!(index(&root, "personal", "", 0).is_ok());
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let home = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let record = seen.clone();
    let task = "0d5c6a0e-4f0f-4a44-9a0c-6a1f3a1f7b10";
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut raw = vec![];
            let mut part = [0; 4096];
            let text = loop {
                let n = stream.read(&mut part).unwrap();
                raw.extend_from_slice(&part[..n]);
                let text = String::from_utf8_lossy(&raw).into_owned();
                let Some((head, body)) = text.split_once("\r\n\r\n") else {
                    continue;
                };
                let length = head
                    .lines()
                    .filter_map(|l| l.split_once(": "))
                    .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
                    .map_or(0, |(_, v)| v.parse::<usize>().unwrap());
                if n == 0 || body.len() >= length {
                    break text;
                }
            };
            let line = text.lines().next().unwrap().to_owned();
            record.lock().unwrap().push(text);
            let reply: Vec<u8> = if line.starts_with("POST /prompt ") {
                json!({"prompt_id":task}).to_string().into_bytes()
            } else if line.starts_with(&format!("GET /history/{task} ")) {
                json!({task:{"status":{"completed":true,"status_str":"success"},"outputs":{"4":{"images":[
                    {"filename":"draft.png","subfolder":"","type":"temp"},
                    {"filename":"a b.png","subfolder":"day","type":"output"}]}}}})
                .to_string()
                .into_bytes()
            } else if line.starts_with("GET /view?") {
                include_bytes!("../../../../tests/creative/fixtures/slide.png").to_vec()
            } else {
                b"{}".to_vec()
            };
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                reply.len()
            );
            stream.write_all(head.as_bytes()).unwrap();
            stream.write_all(&reply).unwrap();
        }
    });
    let examples: Value = serde_json::from_str(include_str!(
        "../../../declarations/generation-examples.json"
    ))
    .unwrap();
    let mut manifest = examples["workflow"].clone();
    manifest["baseUrl"] = json!(home);
    let install = |manifest: &Value| {
        crate::artifacts::handle(
            &root.0,
            json!({"op":"install","origin":"local:engine","context":{"organization":"personal"},"bundle":{"manifest":manifest,"files":{}}}),
        )
    };
    let source = install(&manifest).unwrap();
    let id = source["id"].as_str().unwrap();
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let call = |args: Value, read_only: bool| {
        crate::workspace::tools::call(
            &crate::workspace::tools::Context {
                db: &db,
                root: &root.0,
                thread: "a1",
                options: &options,
                notify: &|_| {},
                read_only,
            },
            "generate",
            &args,
        )
    };
    let listed = call(json!({}), false);
    assert_eq!(listed["engines"][0]["connector"], id, "{listed}");
    assert_eq!(listed["engines"][0]["paid"], false);
    assert_eq!(listed["engines"][0]["makes"][0]["kind"], "image");
    let wanted =
        json!({"connector":id,"kind":"image","prompt":"A lake \"at\" dawn","ratio":"16:9"});
    assert!(call(wanted.clone(), true)["error"].is_string());
    db.execute(
        "INSERT INTO permissions(thread_id,mode) VALUES('a1','ask')",
        [],
    )
    .unwrap();
    let asked = call(wanted.clone(), false);
    assert!(asked["ticket"].is_string(), "{asked}");
    assert!(queue::due(&db, i64::MAX / 2).unwrap().is_empty());
    db.execute("DELETE FROM permissions", []).unwrap();
    let queued = call(wanted, false);
    assert_eq!(queued["queued"], true, "{queued}");
    let job = queued["job"].as_str().unwrap();
    let after_the_job_was_queued = crate::test_support::FAR;
    let now = after_the_job_was_queued;
    for step in 0..5 {
        engine::tick(
            &root,
            now + step * 60,
            &mut |c| crate::artifacts::run_local_action(&root, c),
            &mut |wanted| download::fetch(&root, wanted),
        )
        .unwrap();
    }
    assert_eq!(
        job_state(&db, "personal", Some("a1"), job)
            .unwrap()
            .as_deref(),
        Some("done")
    );
    let seen = seen.lock().unwrap();
    let posts: Vec<_> = seen.iter().filter(|r| r.starts_with("POST ")).collect();
    assert_eq!(posts.len(), 1);
    let sent: Value = serde_json::from_str(posts[0].split_once("\r\n\r\n").unwrap().1).unwrap();
    let graph = &sent["prompt"];
    assert_eq!(graph["1"]["inputs"]["text"], "A lake \"at\" dawn");
    assert_eq!(graph["2"]["inputs"], json!({"width":1344,"height":768}));
    assert!(graph["3"]["inputs"]["seed"].as_u64().unwrap() > 0);
    assert_eq!(graph["3"]["inputs"]["image"], json!(["2", 0]));
    assert!(seen
        .iter()
        .any(|r| r.starts_with("GET /view?type=output&filename=a+b.png&subfolder=day ")));
    let said: Vec<String> = db
        .prepare("SELECT body FROM messages WHERE thread_id='a1' AND role='assistant'")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(said.len(), 1);
    let link = said[0]
        .split_once("](")
        .and_then(|(_, rest)| rest.split_once(')'))
        .unwrap()
        .0;
    assert!(said[0].contains("!["));
    let kept = url::Url::parse(link).unwrap().to_file_path().unwrap();
    assert!(kept.to_string_lossy().contains("agent-home/a1/media/"));
    assert_eq!(
        std::fs::read(kept).unwrap(),
        include_bytes!("../../../../tests/creative/fixtures/slide.png")
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM async_results", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    let elsewhere = Download {
        url: "http://127.0.0.1:9/view?filename=x.png".into(),
        server: Some(crate::artifacts::ResultSource {
            connector: id.to_owned(),
            organization: "personal".into(),
            account: None,
        }),
    };
    assert!(download::fetch(&root, &elsewhere).is_err());
    assert!(download::fetch(
        &root,
        &Download {
            url: format!("{home}/view?filename=x.png"),
            server: None
        }
    )
    .is_err());
}

#[test]
fn a_conversation_generation_waits_for_its_confirmation_card_before_anything_is_queued() {
    let (_dir, root, db) = without_studio();
    root.write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let manifest = music_manifest();
    let source=crate::artifacts::handle(&root.0,json!({"op":"install","origin":"local:mureka","context":{"organization":"personal"},"bundle":{"manifest":manifest,"files":{}}})).unwrap();
    let id = source["id"].as_str().unwrap();

    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    let call = |action: &str, args: Value| {
        crate::workspace::tools::call(
            &crate::workspace::tools::Context {
                db: &db,
                root: &root.0,
                thread: "a1",
                options: &options,
                notify: &|_| {},
                read_only: false,
            },
            action,
            &args,
        )
    };
    let made = call(
        "generate",
        json!({"connector":id,"kind":"audio","model":"auto","prompt":"River at dawn","ratio":"1:1","duration":6,"resolution":"720p"}),
    );
    let ticket = made["ticket"]
        .as_str()
        .unwrap_or_else(|| panic!("{made}"))
        .to_owned();
    let card = crate::tickets::review(&root.0, &ticket).unwrap();
    assert_eq!(card["kind"], "creative.generate");
    assert_eq!(card["confirmLabel"], "생성");
    assert!(card["rows"].to_string().contains("River at dawn"));
    assert!(card["warnings"][0].as_str().unwrap().contains("유료"));
    assert!(queue::due(&db, i64::MAX / 2).unwrap().is_empty());
    assert_eq!(call("generation_status", json!({}))["jobs"], json!([]));
    assert_eq!(
        card["generationKey"],
        json!({"connectorId":id,"org":"personal","origin":"https://api.mureka.ai"})
    );
    assert!(crate::tickets::commit(&root.0, &ticket).is_err());
    assert!(queue::due(&db, i64::MAX / 2).unwrap().is_empty());
    root.write("organizations",&json!({"organizations":[{"id":"personal"}],"connectorBindings":[{"organization":"personal","connectorId":id,"service":"mureka","origin":"https://api.mureka.ai","keyId":"account"}],"accounts":[{"id":"account","scope":["personal"],"service":"mureka"}]})).unwrap();
    let done = crate::tickets::commit(&root.0, &ticket).unwrap();
    assert_eq!(done["state"], "done");
    assert_eq!(queue::due(&db, i64::MAX / 2).unwrap().len(), 1);
    let history = call("generation_status", json!({}));
    assert_eq!(history["jobs"][0]["prompt"], "River at dawn", "{history}");
    assert_eq!(history["jobs"][0]["state"], "queued");
    let cross_org = call(
        "generate",
        json!({"connector":id,"account":"account","kind":"audio","model":"auto","prompt":"Second","ratio":"1:1","duration":6,"resolution":"720p","org":"work"}),
    );
    assert!(cross_org["error"].is_string(), "{cross_org}");
    let other = call(
        "generate",
        json!({"connector":id,"account":"account","kind":"audio","model":"auto","prompt":"Second","ratio":"1:1","duration":6,"resolution":"720p"}),
    );
    let second = other["ticket"].as_str().unwrap().to_owned();
    crate::tickets::cancel(&root.0, &second).unwrap();
    assert_eq!(queue::due(&db, i64::MAX / 2).unwrap().len(), 1);
}

#[test]
fn panel_keeps_history_and_scopes_actions_to_visible_jobs() {
    let (_dir, root, db) = without_studio();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES('a2','a','Second')")
        .unwrap();
    for (id, thread, state) in [
        ("a", "a1", "queued"),
        ("b", "a2", "failed"),
        ("c", "a2", "blocked"),
        ("d", "a1", "done"),
        ("e", "b1", "queued"),
    ] {
        db.execute("INSERT INTO creative_jobs(id,thread_id,org,state,input,due,created_at,remote) VALUES(?,?,'personal',?,?,1,1,'saved')",params![id,thread,state,json!({"prompt":id,"model":"test","connector":"missing"}).to_string()]).unwrap();
    }
    let act = |op: &str, id: &str| {
        handle(
            &root,
            serde_json::from_value(json!({"op":op,"organization":"personal","id":id})).unwrap(),
        )
    };
    let list = |thread: Option<&str>| {
        handle(
            &root,
            serde_json::from_value(
                json!({"op":"status","organization":"personal","thread":thread}),
            )
            .unwrap(),
        )
        .unwrap()
    };
    assert_eq!(list(None).as_array().unwrap().len(), 3);
    assert_eq!(list(Some("a1"))[0]["prompt"], "a");
    assert_eq!(list(Some("a1")).as_array().unwrap().len(), 1);
    assert!(act("retry", "b").is_err());
    assert!(act("cancel", "e").is_err());
    act("acknowledge", "b").unwrap();
    act("cancel", "a").unwrap();
    act("retry", "c").unwrap();
    assert_eq!(list(None).as_array().unwrap().len(), 1);
    assert_eq!(list(None)[0]["state"], "polling");
    assert!(act("cancel", "c").is_err());
    assert_eq!(history(&root, "personal").unwrap().len(), 4);
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"bots":["a"]}}),
    )
    .unwrap();
    assert_eq!(list(None), json!([]));
}

#[test]
fn a_stale_job_action_says_so_in_the_display_language() {
    let (_dir, root, _db) = fresh();
    let cancel = || {
        super::handle(
            &root,
            super::Action::Cancel {
                org: "personal".into(),
                id: "missing".into(),
            },
        )
        .unwrap_err()
    };
    assert_eq!(cancel(), "The task's status has changed. Check again.");
    root.write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    assert_eq!(cancel(), "작업 상태가 바뀌었어요. 다시 확인해 주세요.");
}

#[test]
fn outputs_of_an_archived_bot_task_stay_listed_while_the_bot_chat_that_assigned_it_is_live() {
    let (dir, root, mut db) = fresh();
    let site = dir.path().canonicalize().unwrap().join("Site");
    std::fs::create_dir(&site).unwrap();
    db.execute(
        "INSERT INTO spaces(id,name,kind,org,path) VALUES('site','Site','project','personal',?)",
        [site.to_str().unwrap()],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,name,kind,org) VALUES('maker','Maker','bot','personal');
         INSERT INTO threads(id,space_id,title) VALUES('lead','maker','Lead'),('job','site','Job');
         INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt,state) VALUES('rq','lead','job','Make','archived');",
    )
    .unwrap();
    super::super::media::store(&mut db, "job", "made.png", Cursor::new(b"made")).unwrap();
    let names = || -> Vec<String> {
        index(&root, "personal", "", 0).unwrap()["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["thread"] == "job")
            .map(|item| item["name"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(names(), ["made.png"]);
    db.execute("UPDATE threads SET archived=1 WHERE id='job'", [])
        .unwrap();
    assert_eq!(names(), ["made.png"]);
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"organizations":[],"bots":["maker"]}}),
    )
    .unwrap();
    assert!(names().is_empty());
    root.write("preferences", &json!({})).unwrap();
    db.execute("UPDATE threads SET archived=1 WHERE id='lead'", [])
        .unwrap();
    assert!(names().is_empty());
}
