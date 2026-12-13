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
fn fresh() -> (tempfile::TempDir, ProfileRoot, rusqlite::Connection) {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(dir.path().to_path_buf()).unwrap();
    let db = super::super::media_host::db(&root.0).unwrap();
    crate::artifacts::handle(
        &root.0,
        json!({"op":"install","context":null,"origin":"local:creative","bundle":spec().unwrap()}),
    )
    .unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('a','bot','Assist','personal'),('b','bot','Secret','work');INSERT INTO threads(id,space,title) VALUES('a1','a','Requests'),('b1','b','Private');").unwrap();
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
    let mut download = |_: &str| {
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
            "SELECT count(*) FROM messages WHERE thread='a1' AND role='assistant'",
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
fn a_conversation_generation_waits_for_its_confirmation_card_before_anything_is_queued() {
    let (_dir, root, db) = fresh();
    let manifest = music_manifest();
    let source=crate::artifacts::handle(&root.0,json!({"op":"install","origin":"local:mureka","context":{"organization":"personal"},"bundle":{"manifest":manifest,"files":{}}})).unwrap();
    let id = source["id"].as_str().unwrap();
    root.write("organizations",&json!({"organizations":[{"id":"personal"}],"connectorBindings":[{"organization":"personal","connectorId":id,"service":"mureka","origin":"https://api.mureka.ai","keyId":"account"}],"accounts":[{"id":"account","scope":["personal"],"service":"mureka"}]})).unwrap();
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
        json!({"connector":id,"account":"account","kind":"audio","model":"auto","prompt":"River at dawn","ratio":"1:1","duration":6,"resolution":"720p"}),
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
    let done = crate::tickets::commit(
        &root.0,
        &crate::organizations::process::Processes::default(),
        &ticket,
    )
    .unwrap();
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
