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
fn bridge() -> Value {
    json!({"manifest":{"schemaVersion":1,"packageId":"bridge-peer","name":"Bridge","names":{"en":"Bridge"},"version":"1.0.0","kind":"connector","baseUrl":"https://example.invalid","requiresAuth":true,"auth":"bearer","transport":{"driver":"mcp-bridge","tool":"ask","args":[],"trust":"external_untrusted","capabilities":{"canJoinMeeting":true,"supportsStreaming":true}},"actions":[{"id":"ask","title":"Ask peer","operation":"create","path":"/mcp"}]},"files":{}})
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
        let mut b = json!(template(id));
        b["manifest"]["requiresAuth"] = json!(true);
        handle(root, json!({"op":"preview","bundle":b})).unwrap();
        handle(root,json!({"op":"install","origin":format!("local:bundled/{id}"),"context":{"org":"a"},"bundle":b})).unwrap();
    }
    let list = |org: &str| handle(root, json!({"op":"listPeers","orgs":[org]})).unwrap();
    assert_eq!(list("a"), json!([]));
    let mut b = json!(template("openpickle-peer"));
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
            Some("token"),
            PeerCall {
                prompt: "hello",
                options: PeerCallOptions::default(),
                on_delta: &mut |s| deltas.push(s.to_owned()),
                on_permission: &mut |_| decision,
            },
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
    let mut b = bridge();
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
        let folder = tempfile::tempdir().unwrap();
        let mut child = Process::start(
            Path::new("node"),
            &["-e".into(), "process.stdin.resume()".into()],
            None,
            folder.path(),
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
                folder.path(),
                PeerCall {
                    prompt: "hello",
                    options: PeerCallOptions {
                        first_token_timeout: Duration::ZERO,
                        ..Default::default()
                    },
                    on_delta: &mut |_| panic!(),
                    on_permission: &mut |_| panic!(),
                },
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
            None,
            PeerCall {
                prompt: "hello",
                options: PeerCallOptions {
                    first_token_timeout: first,
                    total_timeout: total,
                },
                on_delta: &mut |_| panic!(),
                on_permission: &mut |_| panic!(),
            },
        )
        .err()
        .unwrap();
        assert_eq!(error.kind, PeerFailureKind::Late);
        assert_eq!(error.message(), "Peer deadline exceeded.");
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
    let item = install(root, serde_json::from_value(bridge()).unwrap());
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
    let b = bridge();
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

#[test]
fn the_shipped_peer_templates_start_a_local_command_and_need_no_account() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for (id, command, args) in [
        ("openpickle-peer", "openpickle-acp", json!([])),
        ("muse-peer", "mused", json!(["acp"])),
    ] {
        let b = template(id);
        b.validate().unwrap();
        let m = json!(b)["manifest"].clone();
        assert_eq!(m["baseUrl"], "stdio://local");
        assert_ne!(m["requiresAuth"], true);
        assert_eq!(m["transport"]["driver"], "acp-stdio");
        assert_eq!(m["transport"]["command"], command);
        assert_eq!(m["transport"]["args"], args);
        install(root, b);
    }
    let listed = handle(root, json!({"op":"listPeers","orgs":["a"]})).unwrap();
    assert_eq!(listed.as_array().unwrap().len(), 2);
}
#[test]
fn a_bare_peer_command_is_searched_for_and_a_written_path_is_used_as_written() {
    let found = program("tool", |name| Ok(Path::new("/found").join(name))).unwrap();
    assert_eq!(found, Path::new("/found/tool"));
    let written = program("/opt/tools/tool", |_| panic!()).unwrap();
    assert_eq!(written, Path::new("/opt/tools/tool"));
    let missing = program("tool", |_| Err("missing".into())).unwrap_err();
    assert_eq!(missing.kind, PeerFailureKind::NotInstalled);
}
fn fails(command: &str, args: &[String]) -> PeerFailure {
    stdio(
        command,
        args,
        None,
        None,
        PeerCall {
            prompt: "hello",
            options: PeerCallOptions::default(),
            on_delta: &mut |_| panic!(),
            on_permission: &mut |_| panic!(),
        },
    )
    .err()
    .unwrap()
}
#[test]
fn a_peer_command_that_is_not_installed_fails_as_not_installed() {
    for command in [
        "t2e-peer-command-that-is-not-installed",
        "/nonexistent/t2e-peer-command",
    ] {
        let failure = fails(command, &[]);
        assert_eq!(failure.kind, PeerFailureKind::NotInstalled);
        assert_eq!(failure.command, command);
        assert!(failure.message().contains(command));
    }
}
const FOLDER_STUB: &str = r#"
const fs=require('fs')
const send=o=>console.log(JSON.stringify({jsonrpc:'2.0',...o}))
require('readline').createInterface({input:process.stdin}).on('line',m=>{
 const {id,method,params}=JSON.parse(m)
 if(method==='initialize')send({id,result:{}})
 else if(method==='session/new'){global.cwd=params.cwd;send({id,result:{sessionId:'s'}})}
 else if(method==='session/prompt'){
 const text=JSON.stringify({cwd:global.cwd,entries:fs.readdirSync(global.cwd).length,same:fs.realpathSync(global.cwd)===fs.realpathSync(process.cwd())})
 send({method:'session/update',params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
 send({id,result:{stopReason:'end_turn'}})
 }
})
"#;
#[test]
fn a_local_peer_runs_in_an_empty_folder_made_for_the_call_and_removed_after_it() {
    let reply = stdio(
        "node",
        &["-e".into(), FOLDER_STUB.into()],
        None,
        None,
        PeerCall {
            prompt: "hello",
            options: PeerCallOptions::default(),
            on_delta: &mut |_| {},
            on_permission: &mut |_| panic!(),
        },
    )
    .unwrap();
    let seen: Value = serde_json::from_str(&reply.text).unwrap();
    let folder = Path::new(seen["cwd"].as_str().unwrap());
    assert_eq!(seen["entries"], 0);
    assert_eq!(seen["same"], true);
    assert!(folder.is_absolute() && !folder.exists());
    assert_ne!(folder, std::env::current_dir().unwrap());
}
const REFUSING_STUB: &str = r#"
const send=o=>console.log(JSON.stringify({jsonrpc:'2.0',...o}))
require('readline').createInterface({input:process.stdin}).on('line',m=>{
 const {id,method}=JSON.parse(m)
 if(method==='initialize')send({id,result:{}})
 else if(method==='session/new')send({id,error:{code:process.argv[1]==='auth'?-32000:-32603,message:'Adapter words.'}})
})
"#;
#[test]
fn an_acp_peer_that_asks_for_sign_in_fails_as_sign_in_required() {
    for (word, kind) in [
        ("auth", PeerFailureKind::SignInRequired),
        ("other", PeerFailureKind::Other),
    ] {
        let failure = fails("node", &["-e".into(), REFUSING_STUB.into(), word.into()]);
        assert_eq!(failure.kind, kind);
        assert_eq!(failure.command, "node");
        assert!(!failure.message().contains("Adapter words."));
    }
}
#[test]
fn a_peer_that_exits_before_its_answer_ends_fails_as_stopped() {
    let stub =
        "require('readline').createInterface({input:process.stdin}).on('line',()=>process.exit(0))";
    let failure = fails("node", &["-e".into(), stub.into()]);
    assert_eq!(failure.kind, PeerFailureKind::Stopped);
    assert_eq!(failure.message(), "Peer disconnected.");
}
