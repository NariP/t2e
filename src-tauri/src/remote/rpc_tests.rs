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
    crate::inbox::model::setup(&db).unwrap();
    for org in ["shared", "hidden", "private"] {
        db.execute("INSERT INTO spaces(id,kind,name,org) VALUES(?1,'project',?1,?1),('bot-'||?1,'bot',?1,?1)",[org]).unwrap();
        db.execute(
            "INSERT INTO threads(id,space,title) VALUES(?1,?1,?1)",
            [org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO messages(thread,role,body) VALUES(?1,'user',?1)",
            [org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO memories(space,category,body) VALUES(?1,'note',?1)",
            [org],
        )
        .unwrap();
        let source=crate::inbox::model::dispatch(&mut db,serde_json::from_value(json!({"kind":"saveSource","organization":org,"name":org,"service":"generic","connector":uuid::Uuid::new_v4(),"revision":1,"readAction":"list","target":"","place":""})).unwrap()).unwrap();
        db.execute("INSERT INTO notices(source,external,sender,title,body,place,reply_target,attention,important) VALUES(?1,'same','sender',?2,'','','',0,0)",rusqlite::params![source["id"].as_str(),org]).unwrap();
    }
    db.execute(
        "INSERT INTO bot_ask(bot,kind) VALUES('bot-shared','send'),('bot-private','merge')",
        [],
    )
    .unwrap();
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
        "INSERT INTO messages(thread,role,body) VALUES('shared','assistant','new reply')",
        [],
    )
    .unwrap();
    let update = rpc(&router, &token, "workspace_sync", sync, 200).await;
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
        "UPDATE messages SET body='edited' WHERE thread='shared' AND role='user'",
        [],
    )
    .unwrap();
    let after=rpc(&router,&token,"workspace_sync",json!({"request":{"epoch":update["epoch"],"since":update["revision"],"details":{"shared":update["revision"]}}}),200).await;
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
        rpc(
            &router,
            &token,
            "workspace_sync",
            json!({"request":{"details":{(org):null}}}),
            403,
        )
        .await;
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
        "INSERT INTO threads(id,space,title) VALUES('t','p','T')",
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
            "INSERT INTO threads(id,space,title) VALUES(?1,?1,?1)",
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
    db.execute(
        "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','P','shared',?)",
        [folder.canonicalize().unwrap().to_str().unwrap()],
    )
    .unwrap();
    let args =
        json!({"projectId":"p","date":chrono::Local::now().date_naive(),"path":"report.txt"});
    let files = rpc(&router, &reader, "project_artifacts", args.clone(), 200).await;
    assert_eq!(files[0]["name"], "report.txt");
    rpc(&router, &reader, "preview_create", args.clone(), 403).await;
    rpc(&router, &outsider, "project_artifacts", args.clone(), 403).await;
    let link = rpc(&router, &writer, "preview_create", args, 200).await;
    let args = json!({"id":link["id"],"projectId":"p"});
    rpc(&router, &outsider, "preview_remove", args.clone(), 403).await;
    rpc(&router, &reader, "preview_open", args.clone(), 200).await;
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
            "INSERT INTO bot_config(bot,autonomous) VALUES(?,?)",
            rusqlite::params![id, automatic],
        )
        .unwrap();
        if let Some(mode) = mode {
            db.execute(
                "INSERT INTO bot_renderer_settings(bot,meta) VALUES(?,?)",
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
         INSERT INTO threads(id,space,title) VALUES
         ('chat','builder','Chat'),('child','project','Task'),('hidden-chat','masked','Chat'),
         ('hidden-child','project','Task'),('outside-chat','outside','Outside');
         INSERT INTO tasks(request,parent,child,prompt) VALUES
         ('job','chat','child','Task'),('hidden-job','hidden-chat','hidden-child','Task');
         INSERT INTO deliveries(request,thread,text,state) VALUES('job','child','Task','submitted');
         INSERT INTO thread_decisions(id,thread,source,root,kind,prompt,choices,options) VALUES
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
