use super::*;
use crate::artifacts::{handle, templates};
use serde_json::json;

fn template(id: &str) -> Bundle {
    templates::bundle(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../connectors/templates"),
        id,
        None,
    )
    .unwrap()
}
fn install(root: &Path, b: Bundle) -> Value {
    handle(
        root,
        json!({"op":"create","requestId":Uuid::new_v4(),"context":{"org":"a"},"bundle":b}),
    )
    .unwrap()
}
#[test]
fn peer_validation() {
    let mut b = json!(template("openpickle-peer"));
    let valid = |v: Value| serde_json::from_value::<Bundle>(v).is_ok_and(|b| b.validate().is_ok());
    assert!(valid(b.clone()));
    let m = &mut b["manifest"];
    for (key, val) in [
        ("trust", "trusted"),
        ("command", "../bin"),
        ("command", "abc;bad"),
        ("command", "/bin/bash"),
    ] {
        let mut bad = m.clone();
        bad["transport"][key] = json!(val);
        assert!(!valid(json!({"manifest":bad,"files":{}})));
    }
    for (key, val) in [
        ("provider", json!("generation")),
        ("service", json!("x")),
        ("actions", json!([])),
    ] {
        let mut bad = m.clone();
        bad[key] = val;
        assert!(!valid(json!({"manifest":bad,"files":{}})));
    }
    m.as_object_mut().unwrap().remove("transport");
    m.as_object_mut().unwrap().remove("names");
    assert!(!valid(b.clone()));
    b["manifest"]["baseUrl"] = json!("https://example.invalid");
    assert!(valid(b));
}
#[test]
fn peer_list() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let profile = ProfileRoot(root.into());
    profile
        .write("onboarding", &json!({"language":"en"}))
        .unwrap();
    for id in ["openpickle-peer", "muse-peer"] {
        let b = template(id);
        handle(root, json!({"op":"preview","bundle":b})).unwrap();
        handle(root,json!({"op":"install","origin":format!("local:bundled/{id}"),"context":{"org":"a"},"bundle":b})).unwrap();
    }
    let list = |org: &str| handle(root, json!({"op":"listPeers","orgs":[org]})).unwrap();
    assert_eq!(list("a"), json!([]));
    let mut b = json!(template("openpickle-peer"));
    b["manifest"]["requiresAuth"] = json!(false);
    let item = install(root, serde_json::from_value(b.clone()).unwrap());
    assert_eq!(list("a")[0]["displayName"], "Pickle");
    profile
        .write("onboarding", &json!({"language":"ko"}))
        .unwrap();
    assert_eq!(list("a")[0]["displayName"], b["manifest"]["names"]["ko"]);
    assert_eq!(list("b"), json!([]));
    handle(root,json!({"op":"share","id":item["id"],"revision":item["revision"],"context":{"org":"a"},"grants":[{"org":"b"}]})).unwrap();
    assert_eq!(list("b").as_array().unwrap().len(), 1);
    assert_eq!(list("b")[0]["grants"], json!(["b"]));
    let both = handle(root, json!({"op":"listPeers","orgs":["a","b"]})).unwrap();
    assert_eq!(both.as_array().unwrap().len(), 1);
    assert_eq!(both[0]["org"], "a");
    assert_eq!(both[0]["grants"], json!(["b"]));
    b["manifest"].as_object_mut().unwrap().remove("transport");
    b["manifest"].as_object_mut().unwrap().remove("names");
    b["manifest"]["baseUrl"] = json!("https://example.invalid");
    install(root, serde_json::from_value(b).unwrap());
    assert_eq!(list("a").as_array().unwrap().len(), 1);
}
const STUB: &str = r#"
const send=o=>console.log(JSON.stringify({jsonrpc:'2.0',...o}))
require('readline').createInterface({input:process.stdin}).on('line',m=>{
 const {id,method,params,result}=JSON.parse(m)
 if(method==='initialize')send({id,result:{}})
 else if(method==='session/new')send({id,result:{sessionId:'s'}})
 else if(method==='session/prompt'){
 if(!params.prompt[0].text.startsWith('Peer conversation input')||process.env.T2E_CONNECTOR_SECRET!=='token'||process.argv.includes('token'))process.exit(2)
 send({id:9,method:'session/request_permission',params:{options:[{kind:'allow_once',optionId:'yes'},{kind:'reject_once',optionId:'no'}]}})
 }else if(id===9&&result.outcome.optionId===process.argv[1]){
 for(const text of ['one','two','a'.repeat(16377)+'\u20ac'])send({method:'session/update',params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
 send({id:3,result:{stopReason:'end_turn'}})
 }else if(method==='notifications/initialized')global.ready=true
 else if(method==='tools/call'&&global.ready&&params.arguments.prompt.endsWith('hello'))send({id,result:{content:[{type:'text',text:'ok'}]}})
 else process.exit(3)
})
"#;
#[test]
fn peer_acp() {
    for (decision, arg) in [
        (PeerPermissionDecision::Allow, "yes"),
        (PeerPermissionDecision::Deny, "no"),
    ] {
        let mut deltas = vec![];
        let reply = stdio(
            "node",
            &["-e".into(), STUB.into(), arg.into()],
            None,
            "hello",
            Some("token"),
            PeerCallOptions::default(),
            &mut |s| deltas.push(s.to_owned()),
            &mut |_| decision,
        )
        .unwrap();
        assert!(reply.untrusted && reply.truncated);
        assert_eq!(reply.text.len(), 16383);
        assert_eq!(&deltas[..2], ["one", "two"]);
    }
}
#[test]
fn peer_mcp() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::write(root.join("stub.cjs"), STUB).unwrap();
    let mut b = json!(template("muse-peer"));
    let m = &mut b["manifest"];
    m["requiresAuth"] = json!(false);
    m["transport"]["command"] = json!("node");
    m["transport"]["args"] = json!([root.join("stub.cjs")]);
    let item = install(root, serde_json::from_value(b).unwrap());
    let call=serde_json::from_value(json!({"id":item["id"],"revision":item["revision"],"action":"ask","requestId":Uuid::new_v4(),"mode":"allow","context":{"org":"a"},"confirmed":true,"body":{"prompt":"hello"}})).unwrap();
    let r = execution::execute(root, call, |_| panic!()).unwrap();
    assert_eq!(r["text"], "ok");
    assert_eq!(r["untrusted"], true);
}
#[test]
fn peer_http() {
    let r = http(
        "https://example.invalid/mcp",
        "ask",
        "hello",
        Some("token"),
        PeerCallOptions::default(),
        &mut |_| {},
        |a, s| {
            assert_eq!(s, Some("token"));
            assert!(a.body.as_ref().unwrap()["params"]["arguments"]["prompt"]
                .as_str()
                .unwrap()
                .starts_with(UNTRUSTED_GUARD));
            Ok(json!({"result":{"content":[{"text":"ok"}]}}))
        },
    )
    .unwrap();
    assert!(r.untrusted);
    assert_eq!(r.text, "ok");
}
#[test]
fn peer_cleanup() {
    for malformed in [true, false] {
        let mut child = Process::start(
            "node",
            &["-e".into(), "process.stdin.resume()".into()],
            None,
        )
        .unwrap();
        let id = child.0.id();
        let result = child.exchange(|tx, rx| {
            if malformed {
                return Err("error".into());
            }
            run_protocol(
                tx,
                rx,
                Instant::now(),
                None,
                "hello",
                PeerCallOptions {
                    first_token_timeout: Duration::ZERO,
                    ..Default::default()
                },
                &mut |_| panic!(),
                &mut |_| panic!(),
            )
        });
        assert!(result.is_err());
        drop(child);
        assert!(!std::process::Command::new("/bin/kill")
            .args(["-0", &id.to_string()])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap()
            .success());
    }
}

#[test]
fn peer_deadlines() {
    for (first, total) in [
        (Duration::ZERO, DEFAULT_TOTAL_TIMEOUT),
        (DEFAULT_FIRST_TOKEN_TIMEOUT, Duration::ZERO),
    ] {
        let error = stdio(
            "node",
            &["-e".into(), "process.stdin.resume()".into()],
            None,
            "hello",
            None,
            PeerCallOptions {
                first_token_timeout: first,
                total_timeout: total,
            },
            &mut |_| panic!(),
            &mut |_| panic!(),
        )
        .err()
        .unwrap();
        assert_eq!(error, "Peer deadline exceeded.");
    }
}
#[test]
fn peer_events() {
    let mut chunks = Vec::new();
    let events = format!(
        "data: {}\n\ndata: {}\n\n",
        json!({"delta":"one"}),
        json!({"result":{"content":[{"text":"two"}]}})
    );
    let reply = http(
        "https://example.invalid/mcp",
        "ask",
        "hello",
        None,
        PeerCallOptions::default(),
        &mut |s| chunks.push(s.to_owned()),
        move |_, _| Ok(Value::String(events)),
    )
    .unwrap();
    assert_eq!(chunks, ["one", "two"]);
    assert_eq!(reply.text, "onetwo");
}
#[test]
fn peer_account_scope() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let item = install(root, template("muse-peer"));
    let mut settings = json!({"organizations":[{"id":"a"}],"accounts":[{"id":"key","service":"peer","scope":["a"]}],"connectorBindings":[{"org":"a","origin":"https://example.invalid","connectorId":item["id"],"service":"peer","keyId":"key"}]});
    let profile = ProfileRoot(root.into());
    profile.write("organizations", &settings).unwrap();
    let list = || handle(root, json!({"op":"listPeers","orgs":["a","a"]})).unwrap();
    assert_eq!(list().as_array().unwrap().len(), 1);
    let response: crate::artifacts::ArtifactLibraryReply = serde_json::from_value(list()).unwrap();
    assert!(matches!(
        response,
        crate::artifacts::ArtifactLibraryReply::Peers(_)
    ));
    settings["accounts"][0]["needsReconnect"] = json!(true);
    profile.write("organizations", &settings).unwrap();
    assert_eq!(list(), json!([]));
}
#[test]
fn peer_invalid_options() {
    let b = json!(template("muse-peer"));
    for (key, val) in [
        ("unknown", json!(false)),
        ("tool", json!("bad tool")),
        ("args", json!(vec!["arg"; 33])),
        ("args", json!(["bad\narg"])),
        ("command", json!("cmd.exe")),
    ] {
        let mut bad = b.clone();
        bad["manifest"]["transport"][key] = val;
        assert!(
            !serde_json::from_value::<Bundle>(bad).is_ok_and(|b| b.validate().is_ok()),
            "{key}"
        );
    }
    let mut local = b.clone();
    local["manifest"]["baseUrl"] = json!("stdio://local");
    assert!(serde_json::from_value::<Bundle>(local.clone())
        .unwrap()
        .validate()
        .is_err());
    local["manifest"]["transport"]["command"] = json!("test-cli");
    serde_json::from_value::<Bundle>(local)
        .unwrap()
        .validate()
        .unwrap();
}
