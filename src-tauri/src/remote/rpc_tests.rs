use super::{http, store};
use crate::workspace::model::database;
use axum::{
    body::{to_bytes, Body},
    http::Request,
    response::Response,
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

const ORIGIN: &str = "https://phone.test";
async fn send(router: &Router, path: &str, token: &str, data: Value) -> Response {
    router
        .clone()
        .oneshot(
            Request::builder()
                .uri(path)
                .method(if data.is_null() { "GET" } else { "POST" })
                .header("host", "phone.test")
                .header("origin", ORIGIN)
                .header("content-type", "application/json")
                .header("cookie", format!("t2e_phone={token}"))
                .body(Body::from(data.to_string()))
                .unwrap(),
        )
        .await
        .unwrap()
}
async fn rpc(router: &Router, token: &str, cmd: &str, args: Value, status: u16) -> Value {
    let res = send(
        router,
        "/api/rpc",
        token,
        json!({"command":cmd,"args":args}),
    )
    .await;
    assert_eq!(res.status(), status, "{cmd}");
    let body: Value =
        serde_json::from_slice(&to_bytes(res.into_body(), 1000000).await.unwrap()).unwrap();
    if status != 200 {
        assert!(body["error"].is_string());
    }
    body["result"].clone()
}
fn phone(db: &mut rusqlite::Connection, write: bool) -> String {
    let now = store::unix_now();
    let (code, _) = store::issue_many(db, &["shared".into(), "hidden".into()], write, now).unwrap();
    store::pair(db, &code, "phone", now).unwrap()
}

#[tokio::test]
async fn remote_assets_are_restricted_to_the_bundle() {
    let dir = tempfile::tempdir().unwrap();
    let router = http::with_assets(
        dir.path().into(),
        ORIGIN.into(),
        Default::default(),
        std::sync::Arc::new(|_| Some(b"bundle".to_vec())),
        super::Host {
            answer: None,
            resume: std::sync::Arc::new(|_| {}),
            app: None,
        },
    );
    for (path, mime) in [
        ("/remote", "text/html"),
        ("/remote/", "text/html"),
        ("/assets/app.js", "javascript"),
        ("/brand/t2e-face-128.webp", "image/webp"),
    ] {
        let res = send(&router, path, "", Value::Null).await;
        assert_eq!(res.status(), 200, "{path}");
        assert!(res.headers()["content-type"]
            .to_str()
            .unwrap()
            .contains(mime));
        let csp = res.headers()["content-security-policy"].to_str().unwrap();
        assert!(csp.contains("style-src 'self' 'unsafe-inline'"));
        assert!(csp.contains("script-src 'self';"));
        assert_eq!(to_bytes(res.into_body(), 128).await.unwrap(), "bundle");
    }
    assert_eq!(
        send(&router, "/", "", Value::Null).await.headers()["location"],
        "/remote"
    );
    for path in [
        "/assets/../secret.js",
        "/assets/%2e%2E/secret.js",
        "/assets//secret.js",
        "/assets/%00.js",
        "/brand/%5Csecret.png",
        "/SPEC.md",
        "/api/unknown",
    ] {
        assert_eq!(
            send(&router, path, "", Value::Null).await.status(),
            404,
            "{path}"
        );
    }
}

fn choose_language(root: &std::path::Path, language: &str) {
    crate::profile::ProfileRoot(root.into())
        .write("onboarding", &json!({ "language": language }))
        .unwrap();
}

#[tokio::test]
async fn the_phone_page_starts_in_the_language_chosen_on_the_mac() {
    let dir = tempfile::tempdir().unwrap();
    let router = http::with_assets(
        dir.path().into(),
        ORIGIN.into(),
        Default::default(),
        std::sync::Arc::new(|path| match path {
            "remote/index.html" => {
                Some(include_bytes!("../../../desktop-ui/remote/index.html").to_vec())
            }
            "brand/t2e.webmanifest" => {
                Some(include_bytes!("../../../public/brand/t2e.webmanifest").to_vec())
            }
            "assets/plain.html" => Some(b"<title>Other</title>T2E".to_vec()),
            _ => None,
        }),
        super::Host {
            answer: None,
            resume: std::sync::Arc::new(|_| {}),
            app: None,
        },
    );
    for language in ["en", "ko"] {
        choose_language(dir.path(), language);
        let res = send(&router, "/remote", "", Value::Null).await;
        assert_eq!(res.status(), 200);
        let bytes = to_bytes(res.into_body(), 65536).await.unwrap();
        let page = String::from_utf8_lossy(&bytes);
        assert!(
            page.contains(&format!(
                r#"<html lang="{language}" data-display-language="{language}">"#
            )),
            "{language}: {}",
            page.lines().nth(1).unwrap_or_default()
        );
        assert!(page.contains(r#"<div id="root"></div>"#), "{language}");
        let name = if language == "en" { "T2E" } else { "티투이" };
        assert!(page.contains(&format!("<title>{name}</title>")));
        assert!(page.contains(&format!(
            r#"name="apple-mobile-web-app-title" content="{name}""#
        )));
        for path in ["/brand/t2e.webmanifest", "/manifest.webmanifest"] {
            let res = send(&router, path, "", Value::Null).await;
            let manifest: Value =
                serde_json::from_slice(&to_bytes(res.into_body(), 65536).await.unwrap()).unwrap();
            assert_eq!(manifest["name"], name);
            assert_eq!(manifest["short_name"], name);
            assert_eq!(manifest["lang"], language);
        }
        let plain = send(&router, "/assets/plain.html", "", Value::Null).await;
        assert_eq!(
            to_bytes(plain.into_body(), 65536).await.unwrap(),
            "<title>Other</title>T2E"
        );
    }
}

#[tokio::test]
async fn a_paired_phone_is_told_the_language_chosen_on_the_mac() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let token = phone(&mut db, true);
    let router = http::router(dir.path().into(), ORIGIN.into());
    for language in ["en", "ko"] {
        choose_language(dir.path(), language);
        let res = send(&router, "/api/command", &token, json!({"kind":"identity"})).await;
        assert_eq!(res.status(), 200);
        let bytes = to_bytes(res.into_body(), 65536).await.unwrap();
        let identity: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(identity["language"], language);
    }
}

#[tokio::test]
async fn home_screen_files_come_from_the_bundle_brand_and_the_service_worker() {
    let dir = tempfile::tempdir().unwrap();
    let router = http::with_assets(
        dir.path().into(),
        ORIGIN.into(),
        Default::default(),
        std::sync::Arc::new(|path| match path {
            "brand/t2e.webmanifest" => Some(br#"{"display":"standalone"}"#.to_vec()),
            "brand/t2e-home-192.png" => Some(b"\x89PNG192".to_vec()),
            "brand/t2e-home-512.png" => Some(b"\x89PNG512".to_vec()),
            _ => None,
        }),
        super::Host {
            answer: None,
            resume: std::sync::Arc::new(|_| {}),
            app: None,
        },
    );
    for (path, mime, body) in [
        (
            "/manifest.webmanifest",
            "application/manifest+json",
            "standalone",
        ),
        ("/icon-192.png", "image/png", "PNG192"),
        ("/icon-512.png", "image/png", "PNG512"),
        ("/sw.js", "javascript", "url.pathname"),
    ] {
        let res = send(&router, path, "", Value::Null).await;
        assert_eq!(res.status(), 200, "{path}");
        assert_eq!(res.headers()["cache-control"], "no-store", "{path}");
        assert!(res.headers()["content-type"]
            .to_str()
            .unwrap()
            .contains(mime));
        let bytes = to_bytes(res.into_body(), 65536).await.unwrap();
        assert!(String::from_utf8_lossy(&bytes).contains(body), "{path}");
    }
}

#[tokio::test]
async fn logout_revokes_both_command_and_rpc_access() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let token = phone(&mut db, true);
    let router = http::router(dir.path().into(), ORIGIN.into());
    rpc(&router, "", "workspace_state", json!({}), 401).await;
    rpc(&router, &token, "workspace_state", json!({}), 200).await;
    let res = send(&router, "/api/logout", &token, json!({})).await;
    assert_eq!(res.status(), 200);
    let cookie = res.headers()["set-cookie"].to_str().unwrap();
    assert!(
        cookie.contains("t2e_phone=;")
            && cookie.contains("Max-Age=0")
            && cookie.contains("Path=/api")
    );
    assert_eq!(store::devices(&db).unwrap(), json!([]));
    rpc(&router, &token, "workspace_state", json!({}), 401).await;
    assert_eq!(
        send(&router, "/api/command", &token, json!({"kind":"identity"}))
            .await
            .status(),
        401
    );
}

#[tokio::test]
async fn rpc_filters_snapshots_details_inbox_and_memories() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let token = phone(&mut db, true);
    crate::profile::ProfileRoot(dir.path().into())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["hidden"]}}),
        )
        .unwrap();
    for org in ["shared", "hidden", "private"] {
        db.execute("INSERT INTO spaces(id,kind,name,org) VALUES(?1,'project',?1,?1),('bot-'||?1,'bot',?1,?1)",[org]).unwrap();
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?1,?1,?1)",
            [org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO messages(thread_id,role,body) VALUES(?1,'user',?1)",
            [org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO memories(space_id,category,body) VALUES(?1,'note',?1)",
            [org],
        )
        .unwrap();
        let source=crate::inbox::model::dispatch(&mut db,serde_json::from_value(json!({"kind":"saveSource","organization":org,"name":org,"service":"generic","connector":uuid::Uuid::new_v4(),"revision":1,"readAction":"list","target":"","place":""})).unwrap()).unwrap();
        db.execute("INSERT INTO notices(inbox_source_id,external,sender,title,body,place,reply_target,attention,important) VALUES(?1,'same','sender',?2,'','','',0,0)",rusqlite::params![source["id"].as_str(),org]).unwrap();
    }
    db.execute_batch("INSERT INTO messages(thread_id,role,body,internal) VALUES('shared','user','private resume data',1);").unwrap();
    db.execute(
        "INSERT INTO bot_ask(bot_id,kind) VALUES('bot-shared','send'),('bot-private','merge')",
        [],
    )
    .unwrap();
    db.execute_batch("INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES
        ('shared','old','previous','old',1),('shared','new','check','실행 중',2),
        ('shared','new','check','first',3),('shared','new','check','실행 중',4),('shared','new','check','second',5)").unwrap();
    let router = http::router(dir.path().into(), ORIGIN.into());
    let data = rpc(
        &router,
        &token,
        "workspace_sync",
        json!({"request":{"details":{"shared":null}}}),
        200,
    )
    .await;
    assert_eq!(data["order"]["sessions"], json!(["shared"]));
    assert_eq!(data["details"][0]["messageCount"], 1);
    assert_eq!(data["details"][0]["metadata"]["decisions"], json!([]));
    assert!(!data.to_string().contains("private resume data"));
    assert_eq!(
        data["details"][0]["metadata"]["activities"],
        json!([{"text":"check","detail":"first"},{"text":"check","detail":"second"}])
    );
    assert_eq!(
        data["details"][0]["messages"][0]["message"]["text"],
        "shared"
    );
    assert_eq!(data["projects"][0]["org"], "shared");
    assert_eq!(data["bots"][0]["id"], "bot-shared");
    assert_eq!(data["bots"][0]["ask"], json!(["send"]));
    let sync = json!({"request":{"epoch":data["epoch"],"since":data["revision"],"order":data["orderKey"],"botsRevision":data["botsRevision"],"details":{"shared":data["revision"]}}});
    let idle = rpc(&router, &token, "workspace_sync", sync.clone(), 200).await;
    assert!(idle.to_string().len() < 200, "{idle}");
    assert!(idle.get("order").is_none());
    assert_eq!(idle["details"], json!([]));
    db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES('shared','assistant','new reply')",
        [],
    )
    .unwrap();
    let update = rpc(&router, &token, "workspace_sync", sync, 200).await;
    assert!(update["details"][0]["metadata"].get("decisions").is_none());
    assert_eq!(
        update["details"][0]["messages"].as_array().unwrap().len(),
        1
    );
    assert_eq!(
        update["details"][0]["messages"][0]["message"]["text"],
        "new reply"
    );
    assert_eq!(update["details"][0]["messages"][0]["index"], 1);
    assert_eq!(update["details"][0]["reset"], false);
    assert!(update.get("order").is_none());
    db.execute(
        "UPDATE messages SET body='edited' WHERE thread_id='shared' AND role='user'",
        [],
    )
    .unwrap();
    db.execute("INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options,state,answer) VALUES('done','shared','done','done','approval','Deploy\nprod','[]','{}','answered','approve')",[]).unwrap();
    let after=rpc(&router,&token,"workspace_sync",json!({"request":{"epoch":update["epoch"],"since":update["revision"],"details":{"shared":update["revision"]}}}),200).await;
    assert_eq!(
        after["details"][0]["metadata"]["decisions"][0]["id"],
        "done"
    );
    assert_eq!(
        after["details"][0]["metadata"]["decisions"][0]["state"],
        "answered"
    );
    assert_eq!(
        after["details"][0]["messages"][0]["message"]["text"],
        "edited"
    );
    assert_eq!(after["details"][0]["messages"][0]["index"], 0);
    assert_eq!(after["details"][0]["reset"], false);
    let inbox = rpc(&router, &token, "inbox_state", json!({"org":"all"}), 200).await;
    assert_eq!(inbox["items"][0]["org"], "shared");
    let mem = rpc(
        &router,
        &token,
        "project_memories",
        json!({"projectId":"shared"}),
        200,
    )
    .await;
    assert_eq!(mem[0]["title"], "shared");
    for org in ["hidden", "private"] {
        for value in [&data, &mem, &inbox] {
            assert!(!value.to_string().contains(org));
        }
        let args = json!({"request":{"details":{(org):null}}});
        let outside = rpc(&router, &token, "workspace_sync", args, 200).await;
        assert_eq!(outside["details"], json!([]));
        for cmd in [
            "project_artifacts",
            "project_memories",
            "preview_list",
            "manage_session",
            "start_work",
            "stop_work",
            "answer_work",
            "submit_followup",
            "deployment_dashboard",
        ] {
            rpc(
                &router,
                &token,
                cmd,
                json!({"projectId":org,"sessionId":org,"org":org}),
                403,
            )
            .await;
        }
        rpc(
            &router,
            &token,
            "session_handoff",
            json!({"sourceId":"shared","targetId":org}),
            403,
        )
        .await;
        rpc(
            &router,
            &token,
            "bot_control",
            json!({"operation":"chat","input":{"id":format!("bot-{org}")}}),
            403,
        )
        .await;
    }
    rpc(
        &router,
        &token,
        "manage_session",
        json!({"sessionId":"shared","title":"updated"}),
        200,
    )
    .await;
    assert_eq!(
        rpc(&router, &token, "workspace_state", json!({}), 200).await["sessions"][0]["title"],
        "updated"
    );
}

#[tokio::test]
async fn rpc_denies_desktop_commands_and_read_only_mutations() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org) VALUES('p','project','P','shared')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES('t','p','T')",
        [],
    )
    .unwrap();
    let router = http::router(dir.path().into(), ORIGIN.into());
    let reader = phone(&mut db, false);
    for cmd in [
        "start_work",
        "manage_session",
        "submit_followup",
        "preview_create",
        "preview_remove",
        "answer_work",
        "stop_work",
        "today_council",
        "inbox_mark",
        "bot_control",
    ] {
        rpc(&router,&reader,cmd,json!({"projectId":"p","sessionId":"t","title":"bad","operation":"chat","org":"shared"}),403).await;
    }
    let writer = phone(&mut db, true);
    for cmd in [
        "vault_control",
        "chrome_pair_start",
        "gh_login_start",
        "save_app_data",
        "remote_control",
        "onboarding_run",
        "workspace_mutate",
        "unknown",
    ] {
        rpc(&router, &writer, cmd, json!({}), 403).await;
    }
    db.execute("UPDATE remote_devices SET expires=0", [])
        .unwrap();
    rpc(&router, &writer, "workspace_state", json!({}), 401).await;
}

#[tokio::test]
async fn rpc_supports_scoped_transcript_helpers_and_rejects_private_records() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let router = http::router(dir.path().into(), ORIGIN.into());
    let reader = phone(&mut db, false);
    for org in ["shared", "private"] {
        db.execute(
            "INSERT INTO spaces(id,kind,name,org) VALUES(?1,'project',?1,?1)",
            [org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?1,?1,?1)",
            [org],
        )
        .unwrap();
        db.execute("INSERT INTO journal(kind,org,day,tag,title,body) VALUES('todo',?1,'2026-12-09','',?1,'')",[org]).unwrap();
    }
    for cmd in ["message_feedback", "session_servers", "inquiry_progress"] {
        rpc(
            &router,
            &reader,
            cmd,
            json!({"sessionId":"private","action":"list"}),
            403,
        )
        .await;
        assert_eq!(
            rpc(
                &router,
                &reader,
                cmd,
                json!({"sessionId":"shared","action":"list"}),
                200
            )
            .await,
            json!([])
        );
    }
    let journal = rpc(
        &router,
        &reader,
        "read_app_data",
        json!({"key":"journal"}),
        200,
    )
    .await;
    assert_eq!(journal.as_array().unwrap().len(), 1);
    assert_eq!(journal[0]["org"], "shared");
    rpc(
        &router,
        &reader,
        "read_app_data",
        json!({"key":"providers"}),
        403,
    )
    .await;
    rpc(
        &router,
        &reader,
        "message_feedback",
        json!({"sessionId":"shared","messageId":"1","value":{"keys":[],"note":"bad"}}),
        403,
    )
    .await;
    rpc(&router, &reader, "list_routines", json!({}), 200).await;
    rpc(
        &router,
        &reader,
        "session_servers",
        json!({"action":"stop","sessionId":"shared"}),
        403,
    )
    .await;
    for cmd in [
        "cloud_build_regions",
        "cloud_build_list",
        "cloud_release_list",
        "github_actions_list",
        "github_actions_schema",
        "github_actions_commit",
    ] {
        rpc(&router, &reader, cmd, json!({"org":"private"}), 403).await;
    }
}

#[tokio::test]
async fn rpc_artifacts_and_previews_are_bound_to_project_and_device_scope() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let router = http::router(dir.path().into(), ORIGIN.into());
    let reader = phone(&mut db, false);
    let writer = phone(&mut db, true);
    let now = store::unix_now();
    let private = store::issue(&mut db, "private", true, now).unwrap().0;
    let outsider = store::pair(&mut db, &private, "other", now).unwrap();
    let folder = dir.path().join("project");
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(folder.join("report.txt"), "hello").unwrap();
    let written_at = crate::test_support::NOW;
    std::fs::File::options()
        .write(true)
        .open(folder.join("report.txt"))
        .unwrap()
        .set_modified(
            std::time::UNIX_EPOCH + std::time::Duration::from_secs(written_at.unsigned_abs()),
        )
        .unwrap();
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','P','shared',?)",
        [folder.canonicalize().unwrap().to_str().unwrap()],
    )
    .unwrap();
    let written_on = crate::clock::day_of(written_at, crate::clock::user_zone(dir.path())).unwrap();
    let args = json!({"projectId":"p","date":written_on,"path":"report.txt"});
    let files = rpc(&router, &reader, "project_artifacts", args.clone(), 200).await;
    let version = files[0]["snapshot"]["version"].as_str().unwrap();
    assert_eq!(
        files,
        json!([{"path":"report.txt","name":"report.txt","size":5,"kind":"document","modified":written_at,
                       "snapshot":{"name":"report.txt","kind":"document","bytes":5,"version":version}}])
    );
    let another_day = json!({"projectId":"p","date":written_on.succ_opt().unwrap()});
    assert_eq!(
        rpc(&router, &reader, "project_artifacts", another_day, 200).await,
        json!([])
    );
    rpc(&router, &reader, "preview_create", args.clone(), 403).await;
    rpc(&router, &outsider, "project_artifacts", args.clone(), 403).await;
    std::fs::write(folder.join("card.png"), "card").unwrap();
    let mine = crate::workspace::model::new_thread(&db, "p", "mine").unwrap();
    for session in [json!(null), json!(mine)] {
        let args = json!({"projectId":"p","sessionId":session,"path":"card.png"});
        assert_eq!(
            rpc(&router, &reader, "artifact_preview", args.clone(), 200).await,
            "data:image/png;base64,Y2FyZA=="
        );
        rpc(&router, &outsider, "artifact_preview", args, 403).await;
    }
    let link = rpc(&router, &writer, "preview_create", args, 200).await;
    let preview_id = link["id"].as_str().unwrap();
    let modified = link["modified"].as_i64().unwrap();
    assert_eq!(
        link,
        json!({
            "id": preview_id, "projectId":"p", "source":"report.txt", "name":"report.txt",
            "kind":"text", "modified":modified, "size":5, "files":["report.txt"], "warnings":[],
            "url": format!("{ORIGIN}/api/preview/{preview_id}")
        })
    );
    let args = json!({"id":preview_id,"projectId":"p"});
    rpc(&router, &outsider, "preview_remove", args.clone(), 403).await;
    assert_eq!(
        rpc(&router, &reader, "preview_open", args.clone(), 200).await,
        json!({"preview":link,"url":link["url"],"expires":modified+15*60})
    );
    assert_eq!(
        rpc(&router, &reader, "preview_list", args.clone(), 200).await,
        json!([link])
    );
    rpc(&router, &writer, "preview_remove", args.clone(), 200).await;
    assert_eq!(
        rpc(&router, &reader, "preview_list", args, 200).await,
        json!([])
    );
}

#[tokio::test]
async fn rpc_snapshot_uses_saved_autonomy_before_the_automatic_execution_flag() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let token = phone(&mut db, true);
    for (id, automatic, mode) in [
        ("manual", false, None),
        ("automatic", true, None),
        ("silent", false, Some("quiet")),
        ("confirmed", false, Some("auto")),
    ] {
        db.execute(
            "INSERT INTO spaces(id,kind,name,org) VALUES(?1,'bot',?1,'shared')",
            [id],
        )
        .unwrap();
        db.execute(
            "INSERT INTO bot_config(bot_id,autonomous) VALUES(?,?)",
            rusqlite::params![id, automatic],
        )
        .unwrap();
        if let Some(mode) = mode {
            db.execute(
                "INSERT INTO bot_renderer_settings(bot_id,meta) VALUES(?,?)",
                rusqlite::params![id, json!({"autonomy":mode}).to_string()],
            )
            .unwrap();
        }
    }
    let router = http::router(dir.path().into(), ORIGIN.into());
    let data = rpc(&router, &token, "workspace_state", json!({}), 200).await;
    let mut modes = json!({});
    for bot in data["bots"].as_array().unwrap() {
        modes[bot["id"].as_str().unwrap()] = bot["autonomy"].clone();
    }
    assert_eq!(
        modes,
        json!({"manual":"suggest","automatic":"auto","silent":"quiet","confirmed":"auto"})
    );
}

#[tokio::test]
async fn remote_summaries_only_include_pending_questions_for_visible_tasks() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let token = phone(&mut db, true);
    crate::profile::ProfileRoot(dir.path().into())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["hidden"],"bots":["masked"]}}),
        )
        .unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES
         ('builder','bot','Builder','shared'),('masked','bot','Masked','shared'),
         ('project','project','Project','shared'),('outside','project','Outside','private');
         INSERT INTO threads(id,space_id,title) VALUES
         ('chat','builder','Chat'),('child','project','Task'),('hidden-chat','masked','Chat'),
         ('hidden-child','project','Task'),('outside-chat','outside','Outside');
         INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES
         ('job','chat','child','Task'),('hidden-job','hidden-chat','hidden-child','Task');
         INSERT INTO deliveries(request,thread_id,text,state) VALUES('job','child','Task','submitted');
         INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES
         ('ask','child','job','job','question','Pick','[\"A\"]','{}'),
         ('masked-ask','hidden-child','hidden-job','hidden-job','approval','Restricted task','[]','{}'),
         ('private-ask','outside-chat','private','private','approval','Restricted org','[]','{}');",
    ).unwrap();
    let router = http::router(dir.path().into(), ORIGIN.into());
    for command in ["workspace_state", "workspace_sync"] {
        let result = rpc(
            &router,
            &token,
            command,
            json!({"request":{"details":{}}}),
            200,
        )
        .await;
        let sessions = result["sessions"].as_array().unwrap();
        assert!(!result.to_string().contains("Restricted"));
        assert!(!sessions
            .iter()
            .any(|s| s["id"] == "hidden-child" || s["id"] == "outside-chat"));
        let chat = sessions.iter().find(|s| s["id"] == "chat").unwrap();
        assert_eq!(chat["approvals"], json!([]));
        let task = sessions.iter().find(|s| s["id"] == "child").unwrap();
        assert_eq!(task["summaryOnly"], true);
        assert_eq!(task["kind"], "bot-task");
        assert_eq!(
            task["approvals"],
            json!([{"id":"ask","kind":"question","title":"Pick","details":"","questions":[{"id":"ask","question":"Pick","options":[{"label":"A"}]}]}])
        );
        assert_eq!(task["status"], "waiting");
    }
    let detailed = rpc(
        &router,
        &token,
        "workspace_sync",
        json!({"request":{"details":{"child":null}}}),
        200,
    )
    .await;
    let summary = detailed["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == "child")
        .unwrap();
    assert_eq!(
        detailed["details"][0]["metadata"]["approvals"],
        summary["approvals"]
    );
}

#[tokio::test]
async fn phone_today_requires_every_visible_and_hidden_organization() {
    use crate::workspace::model::{mutate, Mutation};
    let dir = tempfile::tempdir().unwrap();
    let root = crate::profile::ProfileRoot(dir.path().into());
    let mut db = database(dir.path()).unwrap();
    let a = uuid::Uuid::new_v4().to_string();
    let b = uuid::Uuid::new_v4().to_string();
    let directory = |name: &str| json!({"organizations":[{"id":"personal","name":"Personal"},{"id":a,"name":name},{"id":b,"name":"Second"}]});
    root.write("organizations", &directory("First")).unwrap();
    let mut pair = |orgs: &[String], writable| {
        let now = store::unix_now();
        let (code, _) = store::issue_many(&mut db, orgs, writable, now).unwrap();
        store::pair(&mut db, &code, "phone", now).unwrap()
    };
    let orgs = ["personal".into(), a.clone(), b.clone()];
    let full = pair(&orgs, true);
    let reader = pair(&orgs, false);
    let partial = pair(&orgs[..2], true);
    let router = http::router(dir.path().into(), ORIGIN.into());
    let empty = rpc(&router, &full, "workspace_state", json!({}), 200).await;
    assert_eq!(empty["projects"][0]["id"], "today");
    assert_eq!(empty["sessions"], json!([]));
    for org in &orgs {
        let space = format!("today:{org}");
        db.execute(
            "INSERT INTO spaces(id,kind,name,org) VALUES(?,'today','Today',?)",
            [&space, org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?1,?1,'Legacy')",
            [&space],
        )
        .unwrap();
    }
    db.execute_batch(r#"INSERT INTO threads(id,space_id,title) VALUES('desktop','today','Desktop'),('older','today','Old');
        UPDATE thread_activity SET updated_at=unixepoch('2000-01-01') WHERE thread_id='older';
        INSERT INTO messages(thread_id,role,body) VALUES('desktop','user','Shared conversation');
        INSERT INTO thread_run_settings(thread_id,request,settings) VALUES('desktop','turn','{"runner":"codex","model":"fixture","effort":null}');
        INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('ask','desktop','turn','turn','approval','Allow?','[]','{"runner":"codex","model":"fixture","effort":null}');"#).unwrap();
    let presentation =
        json!({"title":"Review","reason":"Confirm","targets":[],"blocks":[],"expanded":true});
    db.execute("UPDATE thread_decisions SET options=json_set(options,'$.presentation',json(?)) WHERE id='ask'", [presentation.to_string()]).unwrap();
    let details = json!({"request":{"details":{"desktop":null}}});
    for token in [&full, &reader] {
        let data = rpc(&router, token, "workspace_sync", details.clone(), 200).await;
        assert_eq!(data["projects"].as_array().unwrap().len(), 1);
        assert_eq!(data["projects"][0]["org"], "all");
        assert_eq!(data["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(
            data["details"][0]["messages"][0]["message"]["text"],
            "Shared conversation"
        );
        assert_eq!(data["sessions"][0]["approvals"][0]["id"], "ask");
        assert_eq!(
            data["sessions"][0]["approvals"][0]["presentation"],
            presentation
        );
        let other = json!({"request":{"details":{"today:personal":null}}});
        let other = rpc(&router, token, "workspace_sync", other, 200).await;
        assert_eq!(other["details"], json!([]));
    }
    let scoped = rpc(&router, &partial, "workspace_state", json!({}), 200).await;
    assert_eq!(scoped["projects"], json!([]));
    assert_eq!(scoped["sessions"], json!([]));
    let denied = rpc(&router, &partial, "workspace_sync", details.clone(), 200).await;
    assert_eq!(
        (&denied["sessions"], &denied["details"]),
        (&json!([]), &json!([]))
    );
    let names = rpc(&router, &partial, "organizations", json!({}), 200).await;
    assert_eq!(
        names,
        json!([{"id":"personal","name":"Personal"},{"id":a,"name":"First"}])
    );
    root.write("organizations", &directory("Renamed")).unwrap();
    assert_eq!(
        rpc(&router, &partial, "organizations", json!({}), 200).await[1]["name"],
        "Renamed"
    );
    let send = json!({"projectId":"today","sessionId":"desktop","prompt":"Phone","clientMessageId":uuid::Uuid::new_v4(),"provider":"codex","manualRunner":true,"attachments":[{"name":"image.png","dataUrl":"data:image/png;base64,aW1hZ2U="}]});
    let answer = json!({"sessionId":"desktop","approvalId":"ask","allow":true});
    for token in [&partial, &reader] {
        rpc(&router, token, "start_work", send.clone(), 403).await;
        rpc(&router, token, "submit_followup", send.clone(), 403).await;
        rpc(&router, token, "answer_work", answer.clone(), 403).await;
    }
    let result = mutate(
        &mut db,
        Mutation::SubmissionThread {
            space: "today".into(),
            request: "racing-first-turn".into(),
            title: "Phone".into(),
        },
    )
    .unwrap();
    assert_eq!(result["id"], "desktop");
    assert_eq!(
        rpc(&router, &full, "submit_followup", send.clone(), 200).await,
        "desktop"
    );
    let route:(String,bool)=db.query_row("SELECT json_extract(f.options,'$.runner'),json_extract(q.body,'$.manualRunner') FROM renderer_queue_submissions q JOIN followups f ON f.id=q.row_id WHERE q.request=?",[send["clientMessageId"].as_str().unwrap()],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(route, ("codex".into(), true));
    let feed = rpc(&router, &reader, "workspace_sync", details.clone(), 200).await;
    assert_eq!(
        feed["details"][0]["metadata"]["followUps"][0]["message"]["request"],
        send["clientMessageId"]
    );
    let digest: String = db
        .query_row(
            "SELECT digest FROM media_links WHERE thread_id='desktop'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let image = json!({"projectId":"today","id":digest});
    assert_eq!(
        rpc(&router, &reader, "attachment_image", image.clone(), 200).await,
        "data:image/png;base64,aW1hZ2U="
    );
    rpc(&router, &partial, "attachment_image", image, 403).await;
    let asked = json!({"organization":"all","thread":"desktop","search":"","offset":0});
    let listed = rpc(&router, &reader, "creative_index", asked.clone(), 200).await;
    assert_eq!(listed["total"], 1);
    assert_eq!(listed["items"][0]["name"], "image.png");
    assert_eq!(listed["items"][0]["digest"], digest);
    assert_eq!(
        rpc(&router, &partial, "creative_index", asked, 200).await,
        json!({"items":[],"total":0,"unavailable":[]})
    );
    rpc(&router, &full, "answer_work", answer, 200).await;
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"organizations":[b]}}),
    )
    .unwrap();
    let hidden = rpc(&router, &full, "workspace_sync", details, 200).await;
    assert_eq!(
        (&hidden["sessions"], &hidden["details"]),
        (&json!([]), &json!([]))
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM threads WHERE space_id LIKE 'today:%' AND title='Legacy'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        3
    );
}

#[test]
fn phone_conversation_menu_excludes_organization_today_without_removing_history() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let token = phone(&mut db, true);
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('today:shared','today','Today','shared'),('notes','project','Notes','shared');
        INSERT INTO threads(id,space_id,title) VALUES('history','today:shared','Legacy'),('project','notes','Keep');").unwrap();
    let data = store::access(&mut db, &token, store::Command::Threads, store::unix_now()).unwrap();
    assert_eq!(data["threads"].as_array().unwrap().len(), 1);
    assert_eq!(data["threads"][0]["id"], "project");
}

#[test]
fn phone_first_submission_and_mentions_continue_the_same_desktop_today() {
    use crate::{
        today::dialogue,
        workspace::model::{mutate, turn, Mutation, Turn},
    };
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let submit = |db: &mut rusqlite::Connection, request: &str| {
        mutate(
            db,
            Mutation::SubmissionThread {
                space: "today".into(),
                request: request.into(),
                title: "Today".into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let id = submit(&mut db, "from-phone");
    turn(
        &mut db,
        &Turn {
            id: id.clone(),
            request: "from-phone".into(),
            text: "On phone".into(),
        },
        |_| Ok("Fixture reply".into()),
    )
    .unwrap();
    assert_eq!(submit(&mut db, "from-desktop"), id);
    db.execute(
        "INSERT INTO spaces(id,kind,name,org) VALUES('bot','bot','Writer','personal')",
        [],
    )
    .unwrap();
    let request = dialogue::Request {
        thread: id.clone(),
        request: "mention".into(),
        text: "@Writer draft".into(),
        organization: "personal".into(),
        language: "ko".into(),
        kind: dialogue::Kind::Meeting,
    };
    dialogue::respond(&mut db, &request, &[], |_| Ok("Fixture response".into())).unwrap();
    assert_eq!(db.query_row("SELECT count(*) FROM messages WHERE thread_id=? AND role='user' AND request IN ('from-phone','mention')",[id],|r|r.get::<_,i64>(0)).unwrap(),2);
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM threads WHERE space_id LIKE 'today%'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
}

#[tokio::test]
async fn mobile_project_actions_obey_scope_and_execution_rights() {
    let dir = tempfile::tempdir().unwrap();
    let root = crate::profile::ProfileRoot(dir.path().into());
    let mut db = database(dir.path()).unwrap();
    let a = uuid::Uuid::new_v4().to_string();
    let b = uuid::Uuid::new_v4().to_string();
    root.write("organizations",&json!({"organizations":[{"id":"personal","name":"Personal"},{"id":a,"name":"One"},{"id":b,"name":"Two"}]})).unwrap();
    let mut pair = |orgs: &[String], writable| {
        let now = store::unix_now();
        let (code, _) = store::issue_many(&mut db, orgs, writable, now).unwrap();
        store::pair(&mut db, &code, "phone", now).unwrap()
    };
    let orgs = ["personal".into(), a.clone(), b.clone()];
    let full = pair(&orgs, true);
    let reader = pair(&orgs, false);
    let partial = pair(&orgs[..2], true);
    let router = http::router(dir.path().into(), ORIGIN.into());
    for (id, org) in [("one", &a), ("two", &b)] {
        let path = dir.path().join(id);
        std::fs::create_dir(&path).unwrap();
        db.execute(
            "INSERT INTO spaces(id,kind,name,org,path) VALUES(?1,'project',?1,?2,?3)",
            rusqlite::params![id, org, path.to_str().unwrap()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?1,?1,'Notes')",
            [id],
        )
        .unwrap();
    }
    for service in ["cloud_build", "cloud_release", "github_actions"] {
        for operation in ["prepare", "commit"] {
            let command = format!("{service}_{operation}");
            let args = json!({"org":b,"accountId":"test","ticket":"invalid"});
            rpc(&router, &reader, &command, args.clone(), 403).await;
            rpc(&router, &partial, &command, args, 403).await;
        }
    }
    let save = json!({"projectId":"two","kind":"note","title":"Title","content":"Body"});
    for token in [&reader, &partial] {
        rpc(&router, token, "save_project_memory", save.clone(), 403).await;
    }
    let memory = rpc(&router, &full, "save_project_memory", save, 200).await;
    let delete = json!({"projectId":"two","memoryId":memory["id"].to_string()});
    for token in [&reader, &partial] {
        rpc(&router, token, "delete_project_memory", delete.clone(), 403).await;
    }
    assert_eq!(
        rpc(
            &router,
            &reader,
            "project_memories",
            json!({"projectId":"two"}),
            200
        )
        .await[0]["content"],
        "Body"
    );
    let mut update =
        json!({"projectId":"one","memoryId":memory["id"],"title":"Revised","content":"Edit"});
    rpc(
        &router,
        &partial,
        "save_project_memory",
        update.clone(),
        403,
    )
    .await;
    update["projectId"] = json!("two");
    rpc(&router, &full, "save_project_memory", update, 200).await;
    assert_eq!(
        rpc(
            &router,
            &reader,
            "project_memories",
            json!({"projectId":"two"}),
            200
        )
        .await[0]["title"],
        "Revised"
    );
    rpc(&router, &full, "delete_project_memory", delete, 200).await;
    assert_eq!(
        rpc(
            &router,
            &reader,
            "project_memories",
            json!({"projectId":"two"}),
            200
        )
        .await,
        json!([])
    );
    let project = json!({"projectId":"two"});
    rpc(&router, &partial, "project_diff", project.clone(), 403).await;
    assert_eq!(
        rpc(&router, &reader, "project_diff", project, 200).await["git"],
        false
    );
}

#[tokio::test]
async fn mobile_capture_preserves_private_entries_and_checks_existing_routines() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let router = http::router(dir.path().into(), ORIGIN.into());
    let writer = phone(&mut db, true);
    let reader = phone(&mut db, false);
    db.execute_batch("INSERT INTO spaces(id,name,kind,org) VALUES('p','P','project','shared'),('q','Q','project','private');
    INSERT INTO threads(id,space_id,title) VALUES ('t','p','T'),('u','q','U');
    INSERT INTO journal(org,kind,day,tag,title,body) VALUES ('private','todo','2026-01-01','','Not shared','');").unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let entry = json!({"id":id,"org":"shared","kind":"todo","date":"2026-01-01","title":"Plan","projectId":"p"});
    let change = json!({"key":"journal","id":id,"value":entry,"expected":null});
    rpc(&router, &reader, "mutate_app_record", change.clone(), 403).await;
    let saved = rpc(&router, &writer, "mutate_app_record", change.clone(), 200).await;
    assert_eq!(saved.as_array().unwrap().len(), 1);
    assert_eq!(saved[0]["title"], "Plan");
    rpc(&router, &writer, "mutate_app_record", change.clone(), 400).await;
    let mut edit = change.clone();
    edit["expected"] = saved[0].clone();
    edit["value"]["title"] = json!("Updated");
    let updated = rpc(&router, &writer, "mutate_app_record", edit.clone(), 200).await;
    assert_eq!(updated[0]["title"], "Updated");
    edit["expected"] = updated[0].clone();
    edit["value"]["org"] = json!("private");
    rpc(&router, &writer, "mutate_app_record", edit.clone(), 403).await;
    edit["value"] = Value::Null;
    rpc(&router, &writer, "mutate_app_record", edit, 200).await;
    let private =
        crate::renderer::journal_entries(&crate::profile::ProfileRoot(dir.path().into())).unwrap();
    assert_eq!(private[0]["title"], "Not shared");
    rpc(
        &router,
        &writer,
        "mutate_app_record",
        json!({"key":"journal","id":private[0]["id"],"value":null,"expected":private[0]}),
        403,
    )
    .await;
    rpc(
        &router,
        &writer,
        "mutate_app_record",
        json!({"key":"other","id":id}),
        403,
    )
    .await;
    let spec = json!({"project":"p","thread":"t","name":"Plan","prompt":"Review","options":{"runner":"codex","model":""},"trigger":{"kind":"clock","at":2000000000,"repeat":"once"}});
    let rid = crate::routines::model::save(
        &mut db,
        "shared",
        None,
        serde_json::from_value(spec).unwrap(),
        false,
        crate::test_support::NOW,
    )
    .unwrap();
    let args = json!({"id":rid,"projectId":"p","expected":false,"enabled":true});
    let card = rpc(&router, &reader, "chat_routine", args.clone(), 200).await;
    assert_eq!(card["enabled"], false);
    assert_eq!(card["spaceId"], "p");
    assert_eq!(card["sessionId"], "t");
    rpc(&router, &reader, "chat_routine_toggle", args.clone(), 403).await;
    assert_eq!(
        rpc(&router, &writer, "chat_routine_toggle", args.clone(), 200).await["enabled"],
        true
    );
    rpc(&router, &writer, "chat_routine_toggle", args.clone(), 400).await;
    let mut item = card;
    item["prompt"] = json!("Revised");
    rpc(&router, &reader, "save_routine", json!({"item":item}), 403).await;
    rpc(&router, &writer, "save_routine", json!({"item":item}), 200).await;
    assert_eq!(
        rpc(&router, &reader, "chat_routine", args, 200).await["prompt"],
        "Revised"
    );
    item.as_object_mut().unwrap().remove("sessionId");
    item["targetSessionId"] = json!("u");
    rpc(&router, &writer, "save_routine", json!({"item":item}), 403).await;
    rpc(
        &router,
        &writer,
        "chat_routine",
        json!({"projectId":"q","id":rid}),
        403,
    )
    .await;
}

#[tokio::test]
async fn a_phone_save_keeps_the_kind_of_schedule_a_routine_has() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let router = http::router(dir.path().into(), ORIGIN.into());
    let writer = phone(&mut db, true);
    db.execute_batch(
        "INSERT INTO spaces(id,name,kind,org) VALUES('p','P','project','shared');
    INSERT INTO threads(id,space_id,title) VALUES ('t','p','T');",
    )
    .unwrap();
    let create = |db: &mut rusqlite::Connection, trigger: Value| {
        let spec = json!({"project":"p","thread":"t","name":"Plan","prompt":"Review","options":{"runner":"codex","model":""},"precheck":{"command":"true","timeoutSecs":20},"trigger":trigger});
        crate::routines::model::save(
            db,
            "shared",
            None,
            serde_json::from_value(spec).unwrap(),
            true,
            crate::test_support::NOW,
        )
        .unwrap()
    };
    let stored = |db: &rusqlite::Connection, id: &str| -> Value {
        let text: String = db
            .query_row("SELECT definition FROM routines WHERE id=?", [id], |r| {
                r.get(0)
            })
            .unwrap();
        serde_json::from_str(&text).unwrap()
    };
    let cron = create(
        &mut db,
        json!({"kind":"cron","expr":"0 9 * * 1-5","tz":"Asia/Seoul"}),
    );
    let shown = json!({"id":cron,"projectId":"p"});
    let card = rpc(&router, &writer, "chat_routine", shown, 200).await;
    assert_eq!(card["scheduleKind"], "cron");
    assert_eq!(card["cron"], "0 9 * * 1-5");
    assert_eq!(card["precheckCommand"], "true");
    assert_eq!(card["precheckTimeoutSecs"], 20);
    let mut edit = card.clone();
    edit["prompt"] = json!("Revised");
    rpc(&router, &writer, "save_routine", json!({"item":edit}), 200).await;
    let after = stored(&db, &cron);
    assert_eq!(after["prompt"], "Revised");
    assert_eq!(
        after["trigger"],
        json!({"kind":"cron","expr":"0 9 * * 1-5","tz":"Asia/Seoul"}),
        "editing the prompt on the phone leaves a weekday routine a weekday routine"
    );
    assert_eq!(after["precheck"]["command"], "true");
    let mut old_page = card.clone();
    for key in [
        "scheduleKind",
        "cron",
        "intervalMinutes",
        "precheckCommand",
        "precheckTimeoutSecs",
    ] {
        old_page.as_object_mut().unwrap().remove(key);
    }
    old_page["prompt"] = json!("From an old page");
    rpc(
        &router,
        &writer,
        "save_routine",
        json!({"item":old_page}),
        200,
    )
    .await;
    let after = stored(&db, &cron);
    assert_eq!(after["prompt"], "From an old page");
    assert_eq!(after["trigger"]["kind"], "cron");
    assert_eq!(after["precheck"]["command"], "true");
    let interval = create(
        &mut db,
        json!({"kind":"interval","minutes":30,"anchor":2000000000}),
    );
    let shown = json!({"id":interval,"projectId":"p"});
    let mut card = rpc(&router, &writer, "chat_routine", shown, 200).await;
    assert_eq!(card["scheduleKind"], "interval");
    assert_eq!(card["intervalMinutes"], 30);
    card["intervalMinutes"] = json!(45);
    card["precheckCommand"] = json!("");
    rpc(&router, &writer, "save_routine", json!({"item":card}), 200).await;
    let after = stored(&db, &interval);
    assert_eq!(after["trigger"]["kind"], "interval");
    assert_eq!(after["trigger"]["minutes"], 45);
    assert!(after["precheck"].is_null());
    let mut daily = rpc(
        &router,
        &writer,
        "chat_routine",
        json!({"id":cron,"projectId":"p"}),
        200,
    )
    .await;
    daily["scheduleKind"] = json!("clock");
    daily["repeat"] = json!("daily");
    daily["nextRun"] = json!("2033-05-18T03:33:20.000Z");
    rpc(&router, &writer, "save_routine", json!({"item":daily}), 200).await;
    let after = stored(&db, &cron);
    assert_eq!(after["trigger"]["kind"], "clock");
    assert_eq!(after["trigger"]["repeat"], "daily");
}

#[tokio::test]
async fn a_phone_creates_and_removes_a_routine_within_its_scope() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let router = http::router(dir.path().into(), ORIGIN.into());
    let writer = phone(&mut db, true);
    let reader = phone(&mut db, false);
    db.execute_batch(
        "INSERT INTO spaces(id,name,kind,org) VALUES('p','P','project','shared'),('x','X','project','elsewhere');
    INSERT INTO threads(id,space_id,title) VALUES ('t','p','T');",
    )
    .unwrap();
    let draft = json!({"id":"","name":"Morning check","spaceId":"p","provider":"claude","model":"","effort":null,
        "prompt":"Check the build","enabled":true,"sessionId":null,"whenBusy":"skip","scheduleKind":"interval",
        "intervalMinutes":30,"nextRun":"2030-01-02T09:00:00.000Z","repeat":"once","precheckCommand":"true","precheckTimeoutSecs":10});
    rpc(&router, &reader, "save_routine", json!({"item":draft}), 403).await;
    let mut elsewhere = draft.clone();
    elsewhere["spaceId"] = json!("x");
    rpc(
        &router,
        &writer,
        "save_routine",
        json!({"item":elsewhere}),
        403,
    )
    .await;
    let made = rpc(&router, &writer, "save_routine", json!({"item":draft}), 200).await;
    let id = made["id"]
        .as_str()
        .expect("the new routine's id")
        .to_owned();
    assert_eq!(made["name"], "Morning check");
    assert_eq!(made["scheduleKind"], "interval");
    assert_eq!(made["intervalMinutes"], 30);
    assert_eq!(made["whenBusy"], "skip");
    assert_eq!(made["precheckCommand"], "true");
    assert_eq!(made["enabled"], true);
    let listed = rpc(&router, &reader, "list_routines", json!({}), 200).await;
    assert_eq!(listed.as_array().unwrap().len(), 1);

    rpc(&router, &reader, "remove_routine", json!({"id":id}), 403).await;
    rpc(
        &router,
        &writer,
        "remove_routine",
        json!({"id":"missing"}),
        400,
    )
    .await;
    rpc(&router, &writer, "remove_routine", json!({"id":id}), 200).await;
    let left = rpc(&router, &reader, "list_routines", json!({}), 200).await;
    assert_eq!(left, json!([]));
}

#[tokio::test]
async fn a_phone_shows_the_preset_a_bot_uses_and_moves_a_visible_bot_to_another() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let router = http::router(dir.path().into(), ORIGIN.into());
    let writer = phone(&mut db, true);
    let reader = phone(&mut db, false);
    db.execute_batch(
        "INSERT INTO spaces(id,name,kind,org) VALUES('writer','Writer','bot','shared'),('far','Far','bot','elsewhere'),('p','P','project','shared');",
    )
    .unwrap();
    crate::profile::ProfileRoot(dir.path().to_owned())
        .write(
            "preferences",
            &json!({
                "tiers":{"build":{"codex":{"model":"plain","effort":"medium"}}},
                "tierPresets":[{"id":"lean","name":"Lean","tierRunners":{"build":"codex"},"tiers":{"build":{"codex":{"model":"small","effort":"low"}}}}],
                "botTierPresets":{"far":"lean"}
            }),
        )
        .unwrap();
    let listed = rpc(
        &router,
        &reader,
        "tier_presets",
        json!({"operation":"list"}),
        200,
    )
    .await;
    assert_eq!(
        listed["presets"],
        json!([{"id":"default","name":"Default"},{"id":"lean","name":"Lean"}])
    );
    crate::profile::ProfileRoot(dir.path().to_path_buf())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let korean = rpc(
        &router,
        &reader,
        "tier_presets",
        json!({"operation":"list"}),
        200,
    )
    .await;
    assert_eq!(
        korean["presets"],
        json!([{"id":"default","name":"기본"},{"id":"lean","name":"Lean"}])
    );
    assert_eq!(
        listed["bots"],
        json!({}),
        "a bot outside the device's scope is not shown"
    );
    let table = |bot: &str| json!({"operation":"get","bot":bot});
    let before = rpc(&router, &reader, "model_tiers", table("writer"), 200).await;
    assert_eq!(before["build"]["codex"]["model"], "plain");

    let assign =
        |bot: &str, preset: &str| json!({"operation":"assign","bots":[bot],"preset":preset});
    rpc(
        &router,
        &reader,
        "tier_presets",
        assign("writer", "lean"),
        403,
    )
    .await;
    rpc(&router, &writer, "tier_presets", assign("far", "lean"), 403).await;
    rpc(&router, &writer, "tier_presets", assign("p", "lean"), 403).await;
    rpc(
        &router,
        &writer,
        "tier_presets",
        assign("writer", "missing"),
        400,
    )
    .await;
    rpc(
        &router,
        &writer,
        "tier_presets",
        json!({"operation":"remove","id":"lean"}),
        403,
    )
    .await;
    let moved = rpc(
        &router,
        &writer,
        "tier_presets",
        assign("writer", "lean"),
        200,
    )
    .await;
    assert_eq!(moved["bots"], json!({"writer":"lean"}));
    let after = rpc(&router, &reader, "model_tiers", table("writer"), 200).await;
    assert_eq!(after["build"]["codex"]["model"], "small");
    assert_eq!(after["build"]["preferred"], "codex");
    let named = rpc(
        &router,
        &reader,
        "model_tiers",
        json!({"operation":"get","preset":"lean"}),
        200,
    )
    .await;
    assert_eq!(named["build"]["codex"]["model"], "small");
    let back = rpc(
        &router,
        &writer,
        "tier_presets",
        assign("writer", "default"),
        200,
    )
    .await;
    assert_eq!(back["bots"], json!({}));
}

#[tokio::test]
async fn mobile_code_and_git_use_the_reviewed_project_session() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("repo");
    std::fs::create_dir(&project).unwrap();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .current_dir(&project)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(&["init", "-q", "-b", "topic"]);
    git(&[
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--allow-empty",
        "-qm",
        "fixture",
    ]);
    git(&["update-ref", "refs/t2e/recovery/t", "HEAD"]);
    std::fs::write(project.join("sample.txt"), "Example").unwrap();
    let mut db = database(dir.path()).unwrap();
    let router = http::router(dir.path().into(), ORIGIN.into());
    let writer = phone(&mut db, true);
    let other = phone(&mut db, true);
    let reader = phone(&mut db, false);
    db.execute("INSERT INTO spaces(id,name,kind,org,path) VALUES('p','P','project','shared',?1),('q','Q','project','private',NULL)",[project.to_str().unwrap()]).unwrap();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES ('t','p','T'),('u','q','U')")
        .unwrap();
    let mut code = json!({"projectId":"p","sessionId":"t","what":"file","input":{"path":"sample.txt","diff":false}});
    assert_eq!(
        rpc(&router, &reader, "code_view", code.clone(), 200).await["after"]["text"],
        "Example"
    );
    code["input"]["path"] = json!("../workspace.sqlite3");
    rpc(&router, &reader, "code_view", code.clone(), 200).await;
    code["what"] = json!("files");
    code["projectId"] = json!("q");
    rpc(&router, &reader, "code_view", code, 403).await;
    let mut args = json!({"sessionId":"t","operation":"reset"});
    rpc(&router, &reader, "git_op", args.clone(), 403).await;
    rpc(
        &router,
        &writer,
        "git_op",
        json!({"sessionId":"u","operation":"reset"}),
        403,
    )
    .await;
    let review = rpc(&router, &writer, "git_op", args.clone(), 200).await;
    assert_eq!(review["subject"]["branch"], "topic");
    args["token"] = review["token"].clone();
    rpc(&router, &other, "git_op", args.clone(), 403).await;
    assert_eq!(
        rpc(&router, &writer, "git_op", args.clone(), 200).await["result"],
        "done"
    );
    rpc(&router, &writer, "git_op", args, 400).await;
}

#[tokio::test]
async fn p71_mobile_suggestions_enforce_all_orgs_and_share_desktop_decisions() {
    let dir = tempfile::tempdir().unwrap();
    let root = crate::profile::ProfileRoot(dir.path().into());
    let mut db = database(dir.path()).unwrap();
    let a = uuid::Uuid::new_v4().to_string();
    let b = uuid::Uuid::new_v4().to_string();
    root.write("organizations",&json!({"organizations":[{"id":"personal","name":"Personal"},{"id":a,"name":"One"},{"id":b,"name":"Two"}]})).unwrap();
    let mut pair = |orgs: &[String], write| {
        let now = store::unix_now();
        let (code, _) = store::issue_many(&mut db, orgs, write, now).unwrap();
        store::pair(&mut db, &code, "phone", now).unwrap()
    };
    let orgs = ["personal".into(), a.clone(), b.clone()];
    let full = pair(&orgs, true);
    let reader = pair(&orgs, false);
    let partial = pair(&orgs[..2], true);
    let router = http::router(dir.path().into(), ORIGIN.into());
    for org in [&a, &b] {
        db.execute(
            "INSERT INTO bot_proposals(org,version,definition,state) VALUES(?,0,?,'pending')",
            rusqlite::params![
                org,
                json!({"name":"Planner","duty":"Plan","skills":[],"projects":[],"runner":"codex"})
                    .to_string()
            ],
        )
        .unwrap();
    }
    let cmd = "bot_suggestions";
    for op in ["list", "draft", "accept", "dismiss"] {
        rpc(
            &router,
            &partial,
            cmd,
            json!({"operation":op,"id":"proposal-1"}),
            403,
        )
        .await;
    }
    for op in ["accept", "dismiss"] {
        rpc(
            &router,
            &reader,
            cmd,
            json!({"operation":op,"id":"proposal-1"}),
            403,
        )
        .await;
    }
    let list = json!({"operation":"list"});
    let rows = rpc(&router, &reader, cmd, list.clone(), 200).await;
    assert_eq!(rows.as_array().unwrap().len(), 2);
    let draft = rpc(
        &router,
        &reader,
        cmd,
        json!({"operation":"draft","id":rows[0]["id"]}),
        200,
    )
    .await;
    assert_eq!(draft["responsibility"], "Plan");
    let act = json!({"operation":"accept","id":rows[0]["id"],"patch":{"name":"Editor","responsibility":"Edit docs"}});
    let result = rpc(&router, &full, cmd, act.clone(), 200).await;
    assert!(result["result"]["bot"]["id"].is_string());
    rpc(&router, &full, cmd, act, 400).await;
    let before = rpc(
        &router,
        &reader,
        "workspace_sync",
        json!({"request":{"details":{}}}),
        200,
    )
    .await;
    let before_desktop = crate::workspace::model::conditional_query(
        &db,
        crate::workspace::model::Query::RendererIndex,
        true,
        None,
    )
    .unwrap();
    rpc(
        &router,
        &full,
        cmd,
        json!({"operation":"dismiss","id":rows[1]["id"]}),
        200,
    )
    .await;
    assert_eq!(rpc(&router, &reader, cmd, list, 200).await, json!([]));
    let after=rpc(&router,&reader,"workspace_sync",json!({"request":{"epoch":before["epoch"],"since":before["revision"],"botsRevision":before["botsRevision"],"details":{}}}),200).await;
    assert!(after["botsRevision"].is_number());
    assert_ne!(before["botsRevision"], after["botsRevision"]);
    let desktop = crate::workspace::model::conditional_query(
        &db,
        crate::workspace::model::Query::RendererIndex,
        true,
        before_desktop["revision"].as_str(),
    )
    .unwrap();
    assert_ne!(desktop["revision"], before_desktop["revision"]);
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM spaces WHERE name='Editor' AND kind='bot'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
}

#[path = "rpc_stage_tests.rs"]
mod stage;

#[tokio::test]
async fn generation_panel_respects_read_only_and_organization_scope() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let reader = phone(&mut db, false);
    let writer = phone(&mut db, true);
    let router = http::router(dir.path().into(), ORIGIN.into());
    crate::profile::ProfileRoot(dir.path().into())
        .write(
            "organizations",
            &json!({"organizations":[{"id":"shared"},{"id":"private"}]}),
        )
        .unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','bot','bot','shared');INSERT INTO threads(id,space_id,title) VALUES('t','p','talk')").unwrap();
    db.execute("INSERT INTO creative_jobs(id,thread_id,org,state,input,due,created_at) VALUES('j','t','shared','queued',?,1,1)",[json!({"prompt":"river","connector":"missing","model":"test"}).to_string()]).unwrap();
    let saved =
        crate::storage::media::store(&mut db, "t", "image.png", std::io::Cursor::new(b"fixture"))
            .unwrap();
    let gallery = rpc(
        &router,
        &reader,
        "creative_index",
        json!({"organization":"shared","thread":"t","search":"image","kind":"image","offset":0}),
        200,
    )
    .await;
    assert_eq!(gallery["items"][0]["digest"], saved.digest);
    let chunk = rpc(
        &router,
        &reader,
        "media_chunk",
        json!({"thread":"t","digest":saved.digest,"index":0}),
        200,
    )
    .await;
    assert_eq!(chunk, "Zml4dHVyZQ==");
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('x','bot','other','private'); INSERT INTO threads(id,space_id,title) VALUES('other','x','outside')").unwrap();
    rpc(
        &router,
        &writer,
        "media_chunk",
        json!({"thread":"other","digest":saved.digest,"index":0}),
        403,
    )
    .await;
    let list = json!({"request":{"op":"status","organization":"shared"}});
    let cancel = json!({"request":{"op":"cancel","organization":"shared","id":"j"}});
    assert_eq!(
        rpc(&router, &reader, "creative_action", list.clone(), 200).await[0]["prompt"],
        "river"
    );
    rpc(&router, &reader, "creative_action", cancel.clone(), 403).await;
    rpc(
        &router,
        &writer,
        "creative_action",
        json!({"request":{"op":"status","organization":"private"}}),
        403,
    )
    .await;
    rpc(
        &router,
        &writer,
        "creative_action",
        json!({"request":{"op":"confirm","organization":"shared","id":"j"}}),
        400,
    )
    .await;
    rpc(
        &router,
        &reader,
        "creative_index",
        json!({"organization":"private","search":"","offset":0}),
        403,
    )
    .await;
    rpc(&router, &writer, "creative_action", cancel, 200).await;
    assert_eq!(
        rpc(&router, &reader, "creative_action", list, 200).await,
        json!([])
    );
}

#[tokio::test]
async fn login_code_phone_only_a_writable_device_can_answer_and_only_status_is_returned() {
    use crate::workspace::tools::{login_code, Context};
    let root = tempfile::tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let reader = phone(&mut db, false);
    let writer = phone(&mut db, true);
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('project','project','Project','shared');INSERT INTO threads(id,space_id,title) VALUES('conversation','project','Login');").unwrap();
    let router = http::router(root.path().into(), ORIGIN.into());
    let path = root.path().to_path_buf();
    let (tx, rx) = tokio::sync::oneshot::channel();
    let task = tokio::task::spawn_blocking(move || {
        let db = database(&path).unwrap();
        let opts =
            serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
        let sender = std::cell::RefCell::new(Some(tx));
        let notify = |_: crate::workspace::tools::Effect<'_>| {
            if let Some(tx) = sender.take() {
                tx.send(()).unwrap();
            }
        };
        let ctx = Context {
            db: &db,
            root: &path,
            thread: "conversation",
            options: &opts,
            notify: &notify,
            read_only: false,
        };
        let card = json!({"kind":"secret","address":"https://fixture.test","fields":[{"name":"앞","label":"First"},{"name":"뒤","label":"Last"}]});
        login_code::wait_fields(
            &ctx,
            "login-code:phone",
            "Example · 본인 확인",
            card,
            10,
            |values| {
                values.is_some_and(|v| v.len() == 2 && *v[0] == " 7Q4X19!" && *v[1] == "A-@$&")
            },
        )
        .unwrap()
    });
    rx.await.unwrap();
    let snapshot = rpc(&router, &writer, "workspace_state", json!({}), 200).await;
    let card = &snapshot["sessions"][0]["approvals"][0];
    assert_eq!(card["kind"], "loginCode");
    assert_eq!(card["code"]["address"], "https://fixture.test");
    assert_eq!(card["code"]["fields"][1]["label"], "Last");
    let private = json!([" 7Q4X19!", "A-@$&"]).to_string();
    let args = json!({"sessionId":"conversation","approvalId":card["id"],"allow":true,"answers":{"loginCode":private}});
    rpc(&router, &reader, "answer_work", args.clone(), 403).await;
    let response = rpc(&router, &writer, "answer_work", args, 200).await;
    assert!(!response.to_string().contains("7Q4X19"));
    assert_eq!(task.await.unwrap(), json!({"status":"filled"}));
    let summary = rpc(&router, &writer, "workspace_state", json!({}), 200).await;
    assert!(!summary.to_string().contains("7Q4X19"));
    assert_eq!(summary["sessions"][0]["approvals"], json!([]));
}

#[tokio::test]
async fn github_connection_on_phone_is_status_only_even_for_writable_devices() {
    let root = tempfile::tempdir().unwrap();
    let mut db = database(root.path()).unwrap();
    let writer = phone(&mut db, true);
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('project','project','Project','shared');INSERT INTO threads(id,space_id,title) VALUES('conversation','project','Login');").unwrap();
    crate::profile::ProfileRoot(root.path().into()).write("organizations",&json!({"organizations":[{"id":"shared","name":"Example"}],"git":{"profiles":[{"id":"a","org":"shared","cliLogin":"chosen"}],"bindings":[{"org":"shared","repository":null,"profile":"a"}]}})).unwrap();
    let opts = serde_json::from_value(json!({"runner":"codex","model":"","effort":null})).unwrap();
    crate::workspace::tools::github_connection::show(
        &db,
        "conversation",
        "request",
        "GitHub",
        &opts,
    )
    .unwrap();
    let router = http::router(root.path().into(), ORIGIN.into());
    let snapshot = rpc(&router, &writer, "workspace_state", json!({}), 200).await;
    let card = &snapshot["sessions"][0]["approvals"][0];
    assert_eq!(card["kind"], "gitConnection");
    assert_eq!(card["details"], "Connected · @chosen");
    crate::profile::ProfileRoot(root.path().to_path_buf())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let korean = rpc(&router, &writer, "workspace_state", json!({}), 200).await;
    assert_eq!(
        korean["sessions"][0]["approvals"][0]["details"],
        "연결됨 · @chosen"
    );
    assert!(card["code"].is_null());
    let args = json!({"sessionId":"conversation","approvalId":card["id"],"allow":true,"answers":{"org":"shared"}});
    rpc(&router, &writer, "answer_work", args, 403).await;
    assert_eq!(
        crate::workspace::model::decisions::pending(&db, None, None).unwrap()[0]["state"],
        "pending"
    );
}

#[tokio::test]
async fn a_record_changed_elsewhere_is_explained_on_the_phone_in_the_display_language() {
    for (language, said) in [
        (
            "en",
            "This record was changed on another screen. Check it again.",
        ),
        ("ko", "다른 화면에서 변경된 기록입니다. 다시 확인해 주세요."),
    ] {
        let dir = tempfile::tempdir().unwrap();
        crate::profile::ProfileRoot(dir.path().into())
            .write("onboarding", &json!({ "language": language }))
            .unwrap();
        let mut db = database(dir.path()).unwrap();
        let router = http::router(dir.path().into(), ORIGIN.into());
        let writer = phone(&mut db, true);
        db.execute_batch(
            "INSERT INTO spaces(id,name,kind,org) VALUES('p','P','project','shared');",
        )
        .unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let entry = json!({"id":id,"org":"shared","kind":"todo","date":"2026-01-01","title":"Plan","projectId":"p"});
        let change = json!({"command":"mutate_app_record","args":{"key":"journal","id":id,"value":entry,"expected":null}});
        let first = send(&router, "/api/rpc", &writer, change.clone()).await;
        assert_eq!(first.status(), 200);
        let again = send(&router, "/api/rpc", &writer, change).await;
        assert_eq!(again.status(), 400);
        let body: Value =
            serde_json::from_slice(&to_bytes(again.into_body(), 100000).await.unwrap()).unwrap();
        assert_eq!(body["error"], said);
        assert_eq!(body["language"], language);
    }
}

#[tokio::test]
async fn a_paired_phone_gets_the_pack_for_its_screens() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let token = phone(&mut db, false);
    let router = http::router(dir.path().into(), ORIGIN.into());
    let folder = dir.path().join("language-packs");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("ja.json"),json!({"code":"ja","name":"Japanese","entries":{"Settings":"設定","Unknown private key":"hidden","Failed.":"失敗しました。"}}).to_string()).unwrap();
    crate::profile::ProfileRoot(dir.path().into())
        .write("onboarding", &json!({"language":"en","languagePack":"ja"}))
        .unwrap();
    let assets = http::with_assets(
        dir.path().into(),
        ORIGIN.into(),
        Default::default(),
        std::sync::Arc::new(|_| Some(br#"<html lang="en">"#.to_vec())),
        super::Host {
            answer: None,
            resume: std::sync::Arc::new(|_| {}),
            app: None,
        },
    );
    let page = to_bytes(
        send(&assets, "/remote", "", Value::Null).await.into_body(),
        65536,
    )
    .await
    .unwrap();
    assert!(String::from_utf8_lossy(&page)
        .contains(r#"lang="ja" data-display-language="en" data-pack-digest="#));
    let read = |kind: &'static str| send(&router, "/api/command", &token, json!({"kind":kind}));
    let identity: Value = serde_json::from_slice(
        &to_bytes(read("identity").await.into_body(), 65536)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(identity["pack"]["digest"].is_string());
    assert_ne!(
        send(&router, "/api/command", "", json!({"kind":"screenPack"}))
            .await
            .status(),
        200
    );
    let pack: Value = serde_json::from_slice(
        &to_bytes(read("screenPack").await.into_body(), 65536)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(pack["digest"], identity["pack"]["digest"]);
    assert_eq!(pack["entries"], json!({"Settings":"設定"}));
}
