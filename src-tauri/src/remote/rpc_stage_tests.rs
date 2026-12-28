use super::*;
use crate::language::Language;
use rusqlite::Connection;

struct Phone {
    dir: tempfile::TempDir,
    db: Connection,
    router: Router,
    writer: String,
    reader: String,
    other: String,
}
impl Phone {
    fn new() -> Self {
        Self::with_answer(|_| Ok("Fixture answer".into()))
    }
    fn with_answer(
        answer: impl Fn(&str) -> Result<String, String> + Send + Sync + 'static,
    ) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let mut db = database(dir.path()).unwrap();
        let mut issue = |org, write| {
            let now = store::unix_now();
            let code = store::issue(&mut db, org, write, now).unwrap().0;
            store::pair(&mut db, &code, "Phone", now).unwrap()
        };
        let writer = issue("personal", true);
        let reader = issue("personal", false);
        let other = issue("other", true);
        let router = http::with_assets(
            dir.path().into(),
            ORIGIN.into(),
            Default::default(),
            std::sync::Arc::new(|_| None),
            super::super::Host {
                resume: std::sync::Arc::new(|_| {}),
                app: None,
                answer: Some(std::sync::Arc::new(answer)),
            },
        );
        db.execute(
            "INSERT INTO spaces(id,kind,name,org,path) VALUES('p','project','P','personal',?)",
            [dir.path().canonicalize().unwrap().to_str().unwrap()],
        )
        .unwrap();
        db.execute_batch("INSERT INTO spaces(id,kind,name,org)VALUES('b','bot','Helper','personal');
        INSERT INTO threads(id,space_id,title) VALUES('home','today','Today'),('bot','b','Helper'),('work','p','Work');").unwrap();
        Self {
            dir,
            db,
            writer,
            reader,
            other,
            router,
        }
    }
    fn status(&self, request: &str) -> String {
        self.db
            .query_row(
                "SELECT state AS status FROM today_dialogues WHERE request=?",
                [request],
                |r| r.get(0),
            )
            .unwrap()
    }
    async fn finished(&self, request: &str) {
        crate::test_support::until_async(&format!("{request} to finish"), || {
            (self.status(request) == "done").then_some(())
        })
        .await;
    }
    async fn send(&self, cmd: &str, args: Value) -> Value {
        rpc(&self.router, &self.writer, cmd, args, 200).await
    }
}

#[tokio::test]
async fn c1_stale_detail_is_dropped_without_losing_the_rest() {
    let f = Phone::new();
    let snapshot = f
        .send(
            "workspace_sync",
            json!({"request":{"details":{"gone":null,"work":null}}}),
        )
        .await;
    assert_eq!(snapshot["details"].as_array().unwrap().len(), 1);
    assert_eq!(snapshot["details"][0]["id"], "work");
    let args = json!({"request":{"details":{"work":null}}});
    let other = rpc(&f.router, &f.other, "workspace_sync", args, 200).await;
    assert_eq!(other["details"], json!([]));
    f.db.execute_batch(
        "UPDATE threads SET archived=1 WHERE id='home';
        INSERT INTO threads(id,space_id,title) VALUES('next','today','Next');",
    )
    .unwrap();
    let args = json!({"request":{"details":{"home":null,"work":null}}});
    let after = f.send("workspace_sync", args).await;
    assert_eq!(after["details"].as_array().unwrap().len(), 1);
}
#[test]
fn c11_plain_korean_reasons_reach_the_phone_but_paths_do_not() {
    let text = |error: &str| http::phone_reason(error, Language::Korean).map(str::to_owned);
    let reason = "커밋 안 한 변경이 있어서 되돌리지 않았어요.";
    assert_eq!(text(reason), Some(reason.into()));
    for hidden in [
        "파일을 열지 못했어요: /Users/example/a.txt",
        "private /tmp/example token-123",
        "키 sk-abcdef1234567890을 확인해 주세요.",
        "열지 못했어요: ~/secret",
    ] {
        assert_eq!(text(hidden), None, "{hidden}");
    }
}
#[test]
fn plain_english_reasons_reach_an_english_phone_but_technical_ones_do_not() {
    let text = |error: &str| http::phone_reason(error, Language::English).map(str::to_owned);
    let reason = "This chat can't be found.";
    assert_eq!(text(reason), Some(reason.into()));
    assert_eq!(text("커밋 안 한 변경이 있어서 되돌리지 않았어요."), None);
    for hidden in [
        "Couldn't open /Users/example/a.txt.",
        "no such table: threads",
        "Invalid value for field_name.",
        "Failed {code: 3}.",
        "Check sk-abcdef1234567890 again.",
    ] {
        assert_eq!(text(hidden), None, "{hidden}");
    }
}
#[tokio::test]
async fn c11_safe_validation_reaches_phone_and_internal_errors_are_masked() {
    let f = Phone::new();
    let rename = || {
        send(
            &f.router,
            "/api/rpc",
            &f.writer,
            json!({"command":"manage_session","args":{"sessionId":"work","title":" "}}),
        )
    };
    let reply = rename().await;
    assert_eq!(reply.status(), 400);
    let text =
        String::from_utf8(to_bytes(reply.into_body(), 4096).await.unwrap().to_vec()).unwrap();
    assert!(text.contains("Enter between"), "{text}");
    f.db.execute_batch("CREATE TRIGGER fail_change BEFORE UPDATE ON threads BEGIN SELECT RAISE(ABORT,'private /tmp/example token-123'); END;").unwrap();
    let masked = || async {
        let reply = send(
            &f.router,
            "/api/rpc",
            &f.writer,
            json!({"command":"manage_session","args":{"sessionId":"work","title":"valid"}}),
        )
        .await;
        assert_eq!(reply.status(), 400);
        String::from_utf8(to_bytes(reply.into_body(), 4096).await.unwrap().to_vec()).unwrap()
    };
    let text = masked().await;
    assert!(!text.contains("private") && !text.contains("token-123") && !text.contains("/tmp"));
    assert_eq!(
        text,
        json!({"error":"The Mac couldn't handle the request.","language":"en"}).to_string()
    );
    crate::profile::ProfileRoot(f.dir.path().to_path_buf())
        .write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let reply = rename().await;
    let validation: Value =
        serde_json::from_slice(&to_bytes(reply.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(validation["language"], "en");
    assert_eq!(
        masked().await,
        json!({"error":"요청을 처리하지 못했어요.","language":"ko"}).to_string()
    );
}
#[tokio::test]
async fn c2_next_approval_in_snapshot() {
    let f = Phone::new();
    f.db.execute_batch("INSERT INTO bot_auto(id,origin,bot_id,parent_thread_id,project_id,kind,phase,text,recommendation,state)VALUES('g','o','b','bot','p','review','review','test','go','gated')").unwrap();
    assert_eq!(f.send("bots", json!({})).await[0]["next"][0]["id"], "g");
}
#[tokio::test]
async fn c13_nested_tasks_keep_bot_and_approval() {
    let f = Phone::new();
    let mut parent = "bot".to_string();
    for i in 0..8 {
        let id = format!("nested{i}");
        f.db.execute(
            "INSERT INTO threads(id,space_id,title)VALUES(?,'p','Child')",
            [&id],
        )
        .unwrap();
        f.db.execute(
            "INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt)VALUES(?1,?2,?1,'task')",
            [&id, &parent],
        )
        .unwrap();
        parent = id;
    }
    f.db.execute_batch("INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('ask','nested6','turn','turn','approval','Allow?','[]','{}')").unwrap();
    let snapshot = f.send("workspace_state", json!({})).await;
    let info = &snapshot["bots"][0]["taskInfo"];
    assert_eq!(info["nested6"]["parent"], "nested5");
    assert!(info["nested7"].is_null());
    let child = snapshot["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == "nested6")
        .unwrap();
    assert_eq!(child["botId"], "b");
    assert_eq!(child["approvals"][0]["id"], "ask");
}
#[tokio::test]
async fn c6_creation_card_from_shared_today() {
    let f = Phone::new();
    f.db.execute(
        "INSERT INTO bot_proposals(org,version,definition,state)VALUES('personal',0,?,'pending')",
        [
            json!({"name":"Planner","duty":"Plan","skills":[],"projects":[],"runner":null})
                .to_string(),
        ],
    )
    .unwrap();
    f.db.execute_batch("INSERT INTO bot_creation_requests VALUES('home','r',1)")
        .unwrap();
    let args = json!({"projectId":"today","operation":"get","input":{"id":"proposal-1"}});
    rpc(&f.router, &f.other, "bot_control", args.clone(), 403).await;
    assert_eq!(f.send("bot_control", args).await["name"], "Planner");
}
#[tokio::test]
async fn c7_ticket_review_scoped_and_one_time_decision() {
    let f = Phone::new();
    f.db.execute_batch("INSERT INTO tickets(ticket,thread_id,org,space_id,is_project,kind,payload,card,expires,created_at) VALUES('tick','work','personal','p',1,'fixture','{}','{}',unixepoch()+60,unixepoch())").unwrap();
    let a = json!({"ticket":"tick"});
    rpc(&f.router, &f.other, "ticket_review", a.clone(), 403).await;
    rpc(&f.router, &f.reader, "ticket_cancel", a.clone(), 403).await;
    assert_eq!(
        rpc(&f.router, &f.reader, "ticket_review", a.clone(), 200).await["state"],
        "pending"
    );
    assert_eq!(
        f.send("ticket_cancel", a.clone()).await["state"],
        "cancelled"
    );
    assert_eq!(f.send("ticket_commit", a).await["state"], "cancelled");
}
#[tokio::test]
async fn c8_suggestion_selection_uses_today_card() {
    let f = Phone::new();
    f.db.execute_batch("INSERT INTO today_proposals VALUES(5,'personal','Plan','pending')")
        .unwrap();
    let args = json!({"projectId":"today","sessionId":"home","prompt":"제안 보기 #5","clientMessageId":"q","provider":"codex"});
    assert_eq!(f.send("start_work", args).await, "home");
    assert_eq!(
        f.db.query_row(
            "SELECT proposal_id AS proposal FROM proposal_card WHERE thread_id='home'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        5
    );
}
#[tokio::test]
async fn c8_briefing_uses_dialogue() {
    let f = Phone::new();
    let args = json!({"projectId":"today","sessionId":"home","prompt":"오늘 브리핑","clientMessageId":"brief","provider":"codex"});
    assert_eq!(f.send("start_work", args).await, "home");
    f.finished("brief").await;
}
#[tokio::test]
async fn c16_council_acknowledges_before_reply() {
    let (release, wait) = std::sync::mpsc::channel::<()>();
    let wait = std::sync::Mutex::new(wait);
    let f = Phone::with_answer(move |_| {
        wait.lock()
            .unwrap()
            .recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        Ok("Reply".into())
    });
    let args = json!({"org":"all","sessionId":"home","prompt":"@Helper 회의","clientMessageId":"meeting","provider":"codex"});
    let receipt = f.send("today_council", args).await;
    assert_eq!(receipt["sessionId"], "home");
    assert_eq!(f.status("meeting"), "started");
    release.send(()).unwrap();
    f.finished("meeting").await;
}
#[tokio::test]
async fn c14_git_read_is_scoped_and_available_without_write() {
    let f = Phone::new();
    let args = json!({"ids":["work"],"pr":false});
    let data = rpc(&f.router, &f.reader, "session_git", args, 200).await;
    assert!(data.get("work").is_some());
    rpc(
        &f.router,
        &f.other,
        "session_git",
        json!({"ids":["work"]}),
        403,
    )
    .await;
}
#[tokio::test]
async fn c10_pdf_can_be_embedded_by_the_same_origin_only() {
    let f = Phone::new();
    std::fs::write(f.dir.path().join("report.pdf"), b"%PDF-1.7").unwrap();
    let card = f
        .send(
            "preview_create",
            json!({"projectId":"p","path":"report.pdf"}),
        )
        .await;
    let url = format!("/api/preview/{}", card["id"].as_str().unwrap());
    let r = send(&f.router, &url, &f.reader, Value::Null).await;
    assert_eq!(r.status(), 200);
    assert!(r.headers()["content-disposition"]
        .to_str()
        .unwrap()
        .starts_with("inline"));
    assert!(r.headers()["content-security-policy"]
        .to_str()
        .unwrap()
        .contains("frame-ancestors 'self'"));
    let download = send(
        &f.router,
        &format!("{url}?download=1"),
        &f.reader,
        Value::Null,
    )
    .await;
    assert!(download.headers()["content-disposition"]
        .to_str()
        .unwrap()
        .starts_with("attachment"));
}
#[tokio::test]
async fn c10_media_snapshots_check_bytes_and_mime() {
    let f = Phone::new();
    for (name, bytes, kind) in [
        ("x.webp", b"RIFF0000WEBP".as_slice(), "image"),
        ("x.gif", b"GIF89a", "image"),
        ("x.mp4", b"0000ftypisom", "video"),
        ("x.mp3", b"ID3", "audio"),
    ] {
        std::fs::write(f.dir.path().join(name), bytes).unwrap();
        let item = f
            .send("preview_create", json!({"projectId":"p","path":name}))
            .await;
        assert_eq!(item["kind"], kind);
        std::fs::write(f.dir.path().join(name), b"not media").unwrap();
        rpc(
            &f.router,
            &f.writer,
            "preview_create",
            json!({"projectId":"p","path":name}),
            400,
        )
        .await;
    }
}
#[tokio::test]
async fn c7_scoped_draft_reviews_and_storage() {
    let f = Phone::new();
    use crate::workspace::tools::{addon_drafts, connector_drafts};
    let root = f.dir.path();
    assert!(addon_drafts::review(root, "draft").is_err());
    assert!(connector_drafts::review(root, "draft").is_err());
    for kind in ["addon", "connector"] {
        let mut manifest = json!({"schemaVersion":1,"name":"Test","packageId":"demo","version":"1.0.0","kind":kind});
        if kind == "connector" {
            manifest["baseUrl"] = json!("https://demo.invalid");
            manifest["actions"] = json!([]);
        }
        f.db.execute(&format!("INSERT INTO {kind}_drafts(id,thread_id,org,project_id,bundle) VALUES('draft','work','personal','p',?)"),[json!({"manifest":manifest}).to_string()]).unwrap();
        let review = format!("{kind}_draft_review");
        let decide = format!("{kind}_draft_decide");
        let mut args = json!({"id":"draft","decision":"discard","context":{"organization":"other","project":"p"}});
        rpc(&f.router, &f.other, &review, args.clone(), 403).await;
        rpc(&f.router, &f.writer, &decide, args.clone(), 403).await;
        args["context"]["organization"] = json!("personal");
        let reviewed = rpc(&f.router, &f.reader, &review, args.clone(), 200).await;
        assert_eq!(reviewed["state"], "draft");
        assert_eq!(
            reviewed["context"],
            json!({"org":"personal","projectId":"p"})
        );
        rpc(&f.router, &f.reader, &decide, args.clone(), 403).await;
        let legacy = args.clone();
        args["context"] = reviewed["context"].clone();
        assert_eq!(f.send(&decide, args).await["state"], "discarded");
        assert_eq!(f.send(&decide, legacy).await["state"], "discarded");
    }
    std::fs::create_dir_all(root.join("managed/cache")).unwrap();
    std::fs::write(root.join("managed/cache/old.bin"), b"old").unwrap();
    let args = crate::storage::review(&f.db, root, "work", &["cache/old.bin".into()]).unwrap();
    rpc(&f.router, &f.other, "storage_review", args.clone(), 403).await;
    rpc(
        &f.router,
        &f.reader,
        "storage_clean_reviewed",
        args.clone(),
        403,
    )
    .await;
    rpc(&f.router, &f.reader, "storage_review", args.clone(), 200).await;
    f.send("storage_clean_reviewed", args.clone()).await;
    assert!(!root.join("managed/cache/old.bin").exists());
    rpc(&f.router, &f.writer, "storage_clean_reviewed", args, 400).await;
}

#[tokio::test]
async fn next_actions_wait_only_for_a_full_bot() {
    let f = Phone::new();
    use crate::workspace::model::delegation;
    let prior = delegation::create(&f.db, "bot", "p", "previous", "old").unwrap();
    delegation::cancel(&f.db, "bot", "old").unwrap();
    for i in 0..3 {
        delegation::create(&f.db, "bot", "p", "task", &format!("task{i}")).unwrap();
    }
    let args = json!({"operation":"run","input":{"id":"b","projectId":"p","prompt":"next","requestId":"four","waitForSlot":true}});
    rpc(&f.router, &f.reader, "bot_control", args.clone(), 403).await;
    rpc(&f.router, &f.other, "bot_control", args.clone(), 403).await;
    let waiting = json!({"waitingForSlot":true});
    assert_eq!(f.send("bot_control", args.clone()).await, waiting);
    let mut resume = args;
    resume["input"]["sessionId"] = prior["id"].clone();
    assert_eq!(f.send("bot_control", resume.clone()).await, waiting);
    delegation::cancel(&f.db, "bot", "task0").unwrap();
    let accepted = f.send("bot_control", resume.clone()).await;
    assert_eq!(accepted["sessionId"], prior["id"]);
    assert_eq!(accepted["started"], true);
    assert_eq!(f.send("bot_control", resume).await["started"], false);
}

#[tokio::test]
async fn today_drawer_only_returns_visible_work_to_devices_with_today_access() {
    let f = Phone::new();
    f.db.execute_batch(
        "INSERT INTO journal(kind,org,day,tag,title,body) VALUES
        ('todo','personal','2026-12-17','','Visible',''),
        ('todo','outside','2026-12-17','','Private','');
        INSERT INTO today_proposals VALUES(5,'personal','Plan','pending');",
    )
    .unwrap();
    rpc(&f.router, &f.other, "today_overview", json!({}), 403).await;
    let result = rpc(&f.router, &f.reader, "today_overview", json!({}), 200).await;
    assert_eq!(result["openThreads"].as_array().unwrap().len(), 1);
    assert_eq!(result["openThreads"][0]["title"], "Visible");
    assert!(!result.to_string().contains("Private"));
    assert_eq!(result["suggestions"].as_array().unwrap().len(), 1);
    assert_eq!(result.as_object().unwrap().len(), 2);
}

#[tokio::test]
async fn workflow_card_uses_the_paired_device_scope_and_write_permission() {
    let f = Phone::new();
    let id = uuid::Uuid::new_v4();
    crate::artifacts::handle(f.dir.path(), json!({"op":"create","requestId":id,"context":{"organization":"personal"},"bundle":{"manifest":{"schemaVersion":1,"kind":"workflow","packageId":id,"name":"Example","version":"1.0.0","steps":[{"id":"read","do":"sessions","input":{}}]}}})).unwrap();
    let start = json!({"thread":"work","request":{"action":"run","id":id,"test":true}});
    rpc(&f.router, &f.reader, "workflow_card", start.clone(), 403).await;
    let run = f.send("workflow_card", start).await["run"]["id"].clone();
    let status = json!({"thread":"work","request":{"action":"status","runId":run}});
    rpc(&f.router, &f.other, "workflow_card", status.clone(), 403).await;
    let card = rpc(&f.router, &f.reader, "workflow_card", status, 200).await;
    assert_eq!(card["state"], "running");
    assert_eq!(card["auto"], false);
    let toggle = json!({"thread":"work","request":{"action":"auto","runId":run,"enabled":true}});
    rpc(&f.router, &f.reader, "workflow_card", toggle.clone(), 403).await;
    assert_eq!(f.send("workflow_card", toggle).await["auto"], true);
}

#[test]
fn phone_today_commands_match_only_complete_phrases() {
    use crate::language::words;
    for label in ["open suggestion", "제안 보기"] {
        assert!(words("open_suggestion").contains(&label));
    }
    assert!(!words("open_suggestion").contains(&"open suggestions"));
    for prompt in ["daily briefing", "오늘 브리핑", "데일리 브리핑"] {
        assert!(words("daily_briefing").contains(&prompt));
    }
    assert!(!words("daily_briefing").contains(&"daily briefings"));
}

#[tokio::test]
async fn phone_routes_english_today_commands_and_leaves_near_misses_to_chat() {
    let f = Phone::new();
    f.db.execute_batch("INSERT INTO today_proposals VALUES(5,'personal','Plan','pending')")
        .unwrap();
    let args = |prompt: &str| json!({"projectId":"today","sessionId":"home","prompt":prompt,"clientMessageId":prompt,"provider":"codex"});
    for prompt in ["open suggestions #5", "daily briefings"] {
        let mut input = args(prompt);
        input["provider"] = Value::Null;
        rpc(&f.router, &f.writer, "start_work", input, 400).await;
    }
    assert_eq!(
        f.send("start_work", args("Open suggestion #5")).await,
        "home"
    );
    assert_eq!(
        f.db.query_row(
            "SELECT proposal_id FROM proposal_card WHERE thread_id='home'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        5
    );
    assert_eq!(f.send("start_work", args("Daily briefing")).await, "home");
    f.finished("Daily briefing").await;
}
