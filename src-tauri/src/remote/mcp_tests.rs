use super::*;
use tempfile::TempDir;
fn fixture() -> (TempDir, Host, McpCaller) {
    let dir = tempfile::tempdir().unwrap();
    let db = database(dir.path()).unwrap();
    crate::inbox::model::setup(&db).unwrap();
    db.execute_batch(r#"INSERT INTO spaces(id,kind,name,org) VALUES('p','project','P','a'),('secret','project','secret','b'),('bot','bot','Bot','a'),('secretbot','bot','secret','b');
INSERT INTO threads(id,space_id,title) VALUES('t','p','Test'),('secret','secret','secret');
INSERT INTO journal(kind,org,day,tag,title,body) VALUES('todo','b','2026-12-09','','secret','');
INSERT INTO bot_renderer_settings(bot_id,meta,paused) VALUES('bot','{}',1);
INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('op','t','turn','turn','approval','Continue?','["approve","deny"]','{"runner":"codex","model":"default","effort":"medium"}')"#).unwrap();
    (
        dir,
        Host {
            app: None,
            answer: None,
            resume: std::sync::Arc::new(|_| {}),
        },
        McpCaller {
            device_id: "dev".into(),
            orgs: vec!["a".into()],
            writable: true,
            approval: None,
        },
    )
}
fn call(d: &TempDir, h: &Host, c: &McpCaller, n: &str, a: Value) -> McpOutcome {
    handle(
        d.path(),
        h,
        c,
        &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":n,"arguments":a}}),
    )
}
fn ok(o: McpOutcome) -> Value {
    let McpOutcome::Json(v) = o else {
        panic!("expected JSON")
    };
    assert_eq!(v["id"], 1);
    assert_eq!(v["jsonrpc"], "2.0");
    assert!(v["result"].is_object(), "{v}");
    v["result"].clone()
}
#[test]
fn protocol_and_surface() {
    let (d, h, c) = fixture();
    let rpc = |m: &str| {
        handle(
            d.path(),
            &h,
            &c,
            &json!({"jsonrpc":"2.0","id":1,"method":m}),
        )
    };
    assert_eq!(ok(rpc("initialize"))["protocolVersion"], "2025-03-26");
    assert_eq!(ok(rpc("ping")), json!({}));
    assert!(matches!(
        handle(
            d.path(),
            &h,
            &c,
            &json!({"jsonrpc":"2.0","method":"notifications/initialized"})
        ),
        McpOutcome::Accepted
    ));
    let list = ok(rpc("tools/list"));
    let tools = list["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 11);
    for (i,n) in "projects_list conversations_list conversation_read bots_list bot_log_read today_overview notices_list bot_send project_send todo_save approval_decide".split_whitespace().enumerate(){
let tool=tools.iter().find(|t|t["name"]==n).unwrap();
assert_eq!(tool["annotations"]["readOnlyHint"],i<7);
assert_eq!(tool["inputSchema"]["additionalProperties"],false);
}
}
#[test]
fn scoped_reads_and_read_only() {
    let (d, h, mut c) = fixture();
    c.writable = false;
    for (n, a) in [
        ("projects_list", json!({})),
        ("conversations_list", json!({})),
        ("conversation_read", json!({"sessionId":"t"})),
        ("bots_list", json!({})),
        ("bot_log_read", json!({"spaceId":"bot"})),
        ("today_overview", json!({})),
        ("notices_list", json!({"org":"a"})),
    ] {
        assert!(!ok(call(&d, &h, &c, n, a)).to_string().contains("secret"));
    }
    for (n, a) in [
        ("conversations_list", json!({"projectId":"secret"})),
        ("conversation_read", json!({"sessionId":"secret"})),
        ("bot_log_read", json!({"spaceId":"secretbot"})),
        ("notices_list", json!({"org":"b"})),
    ] {
        assert!(matches!(call(&d, &h, &c, n, a), McpOutcome::Forbidden(_)))
    }
    for n in ["bot_send", "project_send", "todo_save", "approval_decide"] {
        assert!(
            matches!(call(&d,&h,&c,n,json!({})),McpOutcome::Forbidden(s) if s=="Read-only device")
        )
    }
    c.orgs.push("b".into());
    crate::profile::ProfileRoot(d.path().into())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["b"]}}),
        )
        .unwrap();
    assert!(matches!(
        call(
            &d,
            &h,
            &c,
            "conversation_read",
            json!({"sessionId":"secret"})
        ),
        McpOutcome::Forbidden(_)
    ));
}
#[test]
fn project_policy() {
    let (d, h, c) = fixture();
    let db = database(d.path()).unwrap();
    let send = |a| call(&d, &h, &c, "project_send", a);
    let mut args = json!({"projectId":"p","prompt":"hello","requestId":"one"});
    for key in ["mode", "permissionMode", "allow", "bypass"] {
        args[key] = json!("bypass");
        assert!(ok_error(send(args.clone())));
        args.as_object_mut().unwrap().remove(key);
    }
    let id = ok(send(args.clone()))["structuredContent"]["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();
    let mode = |id: &str| {
        db.query_row(
            "SELECT mode FROM permissions WHERE thread_id=?",
            [id],
            |r| r.get::<_, String>(0),
        )
        .unwrap()
    };
    assert_eq!(mode(&id), "risky");
    for m in ["ask", "allow"] {
        db.execute(
            "INSERT OR REPLACE INTO permissions(thread_id,mode) VALUES('t',?)",
            [m],
        )
        .unwrap();
        args["sessionId"] = json!("t");
        args["requestId"] = json!(m);
        ok(send(args.clone()));
        assert_eq!(mode("t"), m);
    }
}
fn ok_error(o: McpOutcome) -> bool {
    matches!(o,McpOutcome::Json(v) if v["error"]["code"]==-32602)
}
#[test]
fn bot_policy() {
    let (d, h, c) = fixture();
    for bot in ["bot", "secretbot"] {
        assert!(matches!(
            call(
                &d,
                &h,
                &c,
                "bot_send",
                json!({"spaceId":bot,"prompt":"go","requestId":"req"})
            ),
            McpOutcome::Forbidden(_)
        ))
    }
    let db = database(d.path()).unwrap();
    db.execute_batch("UPDATE bot_renderer_settings SET paused=0; INSERT INTO bot_ask(bot_id,kind) VALUES('bot','write')").unwrap();
    assert!(ok_error(call(
        &d,
        &h,
        &c,
        "bot_send",
        json!({"spaceId":"bot","prompt":"go","requestId":"req","proactivity":"auto"})
    )));
    db.execute(
        "INSERT INTO bot_config(bot_id,autonomous) VALUES('bot',1)",
        [],
    )
    .unwrap();
    let bots = ok(call(&d, &h, &c, "bots_list", json!({})));
    assert_eq!(bots["structuredContent"]["bots"][0]["proactivity"], "auto");
    let _ = call(
        &d,
        &h,
        &c,
        "bot_send",
        json!({"spaceId":"bot","prompt":"go","requestId":"active"}),
    );
    assert_eq!(
        db.query_row(
            "SELECT autonomous FROM bot_config WHERE bot_id='bot'",
            [],
            |r| r.get::<_, bool>(0)
        )
        .unwrap(),
        true
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM bot_ask WHERE bot_id='bot'", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}
#[test]
fn receipt_bound_once() {
    let (d, mut h, mut c) = fixture();
    let (tx, rx) = std::sync::mpsc::channel();
    h.resume = std::sync::Arc::new(move |s| tx.send(s).unwrap());
    let read = ok(call(
        &d,
        &h,
        &c,
        "conversation_read",
        json!({"sessionId":"t"}),
    ));
    let pending = &read["structuredContent"]["pendingApprovals"][0];
    assert_eq!(pending["operationId"], "op");
    let rev = pending["revision"].as_str().unwrap();
    let decide = |c: &McpCaller| {
        call(
            &d,
            &h,
            c,
            "approval_decide",
            json!({"sessionId":"t","operationId":"op","allow":true}),
        )
    };
    for (who, id, r) in [
        ("", "", ""),
        ("agent", "op", rev),
        ("user", "other", rev),
        ("user", "op", "old"),
    ] {
        if !who.is_empty() {
            c.approval = Some(ApprovalReceipt {
                operation_id: id.into(),
                revision: r.into(),
                approver: who.into(),
                approved_at: 1000,
                input_type: "tap".into(),
                reference: None,
            })
        }
        assert!(
            matches!(decide(&c),McpOutcome::ApprovalRequired{operation_id,revision,..} if operation_id=="op"&&revision==rev)
        );
        assert!(rx.try_recv().is_err());
    }
    c.approval = Some(ApprovalReceipt {
        operation_id: "op".into(),
        revision: rev.into(),
        approver: "user".into(),
        approved_at: 1000,
        input_type: "tap".into(),
        reference: None,
    });
    ok(decide(&c));
    assert_eq!(rx.try_recv().unwrap(), "t");
    assert!(matches!(decide(&c), McpOutcome::Forbidden(_)));
    assert!(rx.try_recv().is_err());
}
#[test]
fn todo_scope_and_completion() {
    let (d, h, c) = fixture();
    let save = |a| call(&d, &h, &c, "todo_save", a);
    assert!(matches!(
        save(json!({"org":"a","title":"other","id":1})),
        McpOutcome::Forbidden(_)
    ));
    let id = ok(save(json!({"org":"a","title":"local","projectId":"p"})))["structuredContent"]
        ["id"]
        .clone();
    assert!(id.is_number());
    ok(save(
        json!({"org":"a","title":"edited","id":id,"done":true}),
    ));
    let view = ok(call(&d, &h, &c, "today_overview", json!({})));
    assert!(view.to_string().contains("edited"));
    assert!(!view.to_string().contains("secret"));
}
