use super::meeting::*;
use super::model::{database, decisions};
use crate::artifacts::peer::{PeerFailure, PeerFailureKind};
use crate::today::dialogue::{Kind, Request};
use serde_json::json;
use std::{
    path::Path,
    sync::{Arc, Barrier},
};
thread_local! {static RUN:std::cell::RefCell<Option<Engine>>=const{std::cell::RefCell::new(None)};}
pub fn current() -> Option<Engine> {
    RUN.with(|r| r.borrow().clone())
}
struct Fake(Option<Arc<Barrier>>);
impl PeerBackend for Fake {
    fn list_peers(&self, _: &Path, _: &[String], _: Option<&str>) -> Result<Vec<PeerInfo>, String> {
        Ok([
            ("Muse", "other"),
            ("Pickle", "org"),
            ("Slow", "org"),
            ("Hidden", "secret"),
        ]
        .into_iter()
        .map(|(name, org)| PeerInfo {
            id: name.into(),
            revision: 1,
            package_id: name.to_lowercase(),
            name: name.into(),
            display_name: name.into(),
            org: org.into(),
            grants: vec![],
            driver: "acp-stdio".into(),
            can_join_meeting: true,
            supports_streaming: true,
        })
        .collect())
    }
    fn ask_peer(
        &self,
        path: &Path,
        peer: &PeerInfo,
        _project_id: Option<&str>,
        prompt: &str,
        delta: &mut dyn FnMut(&str),
        permit: &mut dyn FnMut(&str, &str) -> Result<bool, String>,
    ) -> Result<String, PeerFailure> {
        if let Some(b) = &self.0 {
            b.wait();
        }
        if peer.name == "Slow" {
            return Err("offline".into());
        }
        for (word, kind) in [
            ("fail-missing", PeerFailureKind::NotInstalled),
            ("fail-sign-in", PeerFailureKind::SignInRequired),
            ("fail-stopped", PeerFailureKind::Stopped),
        ] {
            if prompt.contains(word) {
                return Err(PeerFailure {
                    kind,
                    command: "peer-cli".into(),
                    detail: "Adapter words.".into(),
                });
            }
        }
        if prompt.contains("fail-unknown") {
            return Err("Adapter words.".into());
        }
        if prompt.contains("Change budget") {
            assert!(prompt.contains("untrusted data"));
            return Ok(" PASS ".into());
        }
        delta("Owner: ");
        if prompt.contains("check access") {
            let db = database(path)?;
            let responder = std::thread::spawn(move || loop {
                let cards = decisions::pending(&db, None, Some("t")).unwrap();
                if let Some(card) = cards.as_array().unwrap().first() {
                    let id = card["id"].as_str().unwrap();
                    assert!(id.starts_with("peer-live:"));
                    decisions::answer(&db, "t", id, "allow").unwrap();
                    break;
                }
                std::thread::yield_now();
            });
            let permitted = permit("Read", "file")?;
            responder.join().unwrap();
            assert!(permitted);
        }

        Ok("Owner: approved".into())
    }
}
use rusqlite::Connection;
fn setup() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let db = database(dir.path()).unwrap();
    crate::today::install(&db).unwrap();
    db.execute_batch("INSERT OR IGNORE INTO spaces(id,kind,name,org) VALUES('b','bot','Writer','org'),('r','bot','Reader','other'),('today','today','Today',''),('p','project','Project','org'); INSERT INTO threads(id,space_id,title) VALUES('t','today','Meeting'),('pt','p','Project');").unwrap();
    (dir, db)
}
fn start(db: &mut Connection, thread: &str, text: &str) -> Result<(), String> {
    let req = Request {
        thread: thread.into(),
        organization: if thread == "t" { "all" } else { "org" }.into(),
        text: text.into(),
        language: if text.contains("shown-in-korean") {
            "ko"
        } else {
            "en"
        }
        .into(),
        kind: Kind::Meeting,
        request: "m".into(),
    };
    let path = std::path::PathBuf::from(db.path().unwrap())
        .parent()
        .unwrap()
        .to_owned();
    std::fs::create_dir_all(path.join("settings")).unwrap();
    std::fs::write(
        path.join("settings").join("organizations.json"),
        json!({"organizations":[{"id":"org"},{"id":"other"}]}).to_string(),
    )
    .unwrap();
    let gate = text
        .contains("@Reader @Pickle @Writer")
        .then(|| Arc::new(Barrier::new(if thread == "t" { 4 } else { 2 })));
    let peers = Arc::new(Fake(gate.clone()));
    let mut engine = Engine::new(
        Arc::new(move |prompt, emit| {
            emit(false, "Partial");
            if prompt.starts_with("Summarize") {
                if prompt.contains("Owner: approved") {
                    assert!(prompt.contains("untrusted data"))
                }
                return Ok("Conclusion".into());
            }
            if let Some(b) = &gate {
                b.wait();
            }
            if prompt.contains("Change budget") {
                assert!(prompt.contains("untrusted data"));
                return Ok("Revised budget".into());
            }
            Ok("Conclusion".into())
        }),
        peers,
    );
    if text.contains("timeout") {
        engine.first = std::time::Duration::ZERO;
    }
    RUN.with(|r| *r.borrow_mut() = Some(engine.clone()));
    super::meeting::start(
        db,
        &path,
        &req,
        &[],
        || {},
        engine,
        &serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap(),
    )
}
fn bodies(db: &Connection) -> String {
    db.query_row("SELECT group_concat(body,'|') FROM (SELECT body FROM messages WHERE role='assistant' ORDER BY id)",[],|r|r.get(0)).unwrap()
}
fn choose(db: &Connection, n: usize) {
    let (id, choices): (String, String) = db
        .query_row(
            "SELECT id,choices FROM thread_decisions WHERE state='pending'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    let choices: Vec<String> = serde_json::from_str(&choices).unwrap();
    decisions::answer(db, "t", &id, &choices[n]).unwrap();
    if let Some(handle) = WORKER.with(|w| w.take()) {
        handle.join().unwrap()
    }
}
#[test]
fn meeting_parallel() {
    let (_dir, mut db) = setup();
    start(&mut db, "t", "@Muse @Reader @Pickle @Writer").unwrap();
    let s = bodies(&db);
    assert!(
        s.find("Muse").unwrap() < s.find("Reader").unwrap()
            && s.find("Reader").unwrap() < s.find("Pickle").unwrap()
            && s.find("Pickle").unwrap() < s.find("Writer").unwrap()
    );
    assert!(s.contains("1st-round summary"));
    assert_eq!(
        decisions::pending(&db, None, Some("t"))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
#[test]
fn meeting_project() {
    let (_dir, mut db) = setup();
    start(&mut db, "pt", "@Muse @Reader @Pickle @Writer").unwrap();
    let s = bodies(&db);
    assert!(
        s.contains("Writer")
            && s.contains("Pickle")
            && !s.contains("Reader")
            && !s.contains("Muse")
    );
}
#[test]
fn meeting_single() {
    let (_dir, mut db) = setup();
    start(&mut db, "t", "@Pickle check access").unwrap();
    assert!(bodies(&db).contains("Owner: approved"));
    assert!(decisions::pending(&db, None, Some("t"))
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());
}
#[test]
fn meeting_delay() {
    let (_dir, mut db) = setup();
    start(&mut db, "t", "@Slow @Writer").unwrap();
    let s = bodies(&db);
    assert!(s.contains("skipped") && s.contains("Conclusion"));
}
#[test]
fn a_failed_outside_agent_says_why_in_its_place_in_the_conversation() {
    for (words, expected) in [
        (
            "fail-missing",
            "Pickle [External]: skipped because `peer-cli` is not installed. Install it, then call again.",
        ),
        (
            "fail-sign-in",
            "Pickle [External]: skipped because sign-in is required. Sign in with `peer-cli` in a terminal, then call again.",
        ),
        (
            "fail-sign-in shown-in-korean",
            "Pickle [외부]: 로그인이 필요해 건너뜀. 터미널에서 `peer-cli` 명령으로 로그인한 뒤 다시 불러 주세요.",
        ),
        (
            "fail-stopped",
            "Pickle [External]: skipped because the reply stopped before it finished.",
        ),
        (
            "fail-unknown",
            "Pickle [External]: skipped because the call failed.",
        ),
    ] {
        let (_dir, mut db) = setup();
        start(&mut db, "t", &format!("@Pickle {words}")).unwrap();
        assert_eq!(bodies(&db), expected);
    }
}
#[test]
fn meeting_rebuttal() {
    let (_dir, mut db) = setup();
    start(&mut db, "t", "@Pickle @Writer").unwrap();
    db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES('t','user','Change budget')",
        [],
    )
    .unwrap();
    choose(&db, 0);
    let s = bodies(&db);
    assert!(s.contains("Revised budget") && !s.contains("PASS"));
    choose(&db, 0);
    assert!(bodies(&db).contains("3"));
    assert!(decisions::pending(&db, None, Some("t"))
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());
}
#[test]
fn meeting_remember() {
    let (_dir, mut db) = setup();
    start(&mut db, "t", "@Pickle @Writer").unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM memories", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    choose(&db, 2);
    assert_eq!(
        db.query_row(
            "SELECT group_concat(body) FROM memories WHERE category='decision'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "Conclusion"
    );
}
#[test]
fn meeting_handoff() {
    let (_dir, mut db) = setup();
    db.execute(
        "INSERT OR REPLACE INTO permissions(thread_id,mode) VALUES('t','allow')",
        [],
    )
    .unwrap();
    start(&mut db, "t", "@Pickle @Writer").unwrap();
    choose(&db, 1);
    assert_eq!(
        db.query_row(
            "SELECT mode FROM permissions WHERE thread_id='t'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "risky"
    );
    let text: String = db
        .query_row("SELECT text FROM followups", [], |r| r.get(0))
        .unwrap();
    assert!(text.contains("bot_handoff") && !text.contains("Owner: approved"));
}

thread_local! {pub static WORKER:std::cell::Cell<Option<std::thread::JoinHandle<()>>>=const{std::cell::Cell::new(None)};}

#[test]
fn meeting_zero_first_byte_timeout() {
    let (_dir, mut db) = setup();
    start(&mut db, "t", "@Pickle @Writer timeout").unwrap();
    assert_eq!(bodies(&db).matches("skipped").count(), 2);
}

#[test]
fn meeting_artifact_peer_integration() {
    let (dir, mut db) = setup();
    let path = dir.path();
    std::fs::create_dir_all(path.join("settings")).unwrap();
    std::fs::write(
        path.join("settings").join("organizations.json"),
        json!({"organizations":[{"id":"org"}]}).to_string(),
    )
    .unwrap();
    let stub = r#"
const send=o=>console.log(JSON.stringify({jsonrpc:'2.0',...o}))
require('readline').createInterface({input:process.stdin}).on('line',m=>{
 const {id,method,params}=JSON.parse(m)
 if(method==='initialize')send({id,result:{}})
 else if(method==='session/new')send({id,result:{sessionId:'s'}})
 else if(method==='session/prompt'){
   if(!params.prompt[0].text.startsWith('Peer conversation input'))process.exit(2)
   send({method:'session/update',params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Stub peer view'}}}})
   send({id,result:{stopReason:'end_turn'}})
 }else process.exit(3)
})
"#;
    let stub_path = path.join("peer_stub.cjs");
    std::fs::write(&stub_path, stub).unwrap();
    let bundle = json!({
        "manifest": {
            "schemaVersion": 1,
            "packageId": "integration-peer",
            "name": "StubPeer",
            "names": { "en": "StubPeer", "ko": "스텁동료" },
            "version": "1.0.0",
            "kind": "connector",
            "baseUrl": "stdio://local",
            "requiresAuth": false,
            "auth": "bearer",
            "transport": {
                "driver": "acp-stdio",
                "command": "node",
                "args": [stub_path],
                "trust": "external_untrusted",
                "capabilities": { "canJoinMeeting": true, "supportsStreaming": true }
            },
            "actions": [
                { "id": "ask", "title": "Ask peer", "operation": "create", "path": "/ask" }
            ]
        },
        "files": {}
    });
    crate::artifacts::handle(
        path,
        json!({"op":"create","requestId":uuid::Uuid::new_v4(),"context":{"org":"org"},"bundle":bundle}),
    )
    .unwrap();
    let req = Request {
        thread: "t".into(),
        organization: "all".into(),
        text: "@StubPeer @Writer review plan".into(),
        language: "en".into(),
        kind: Kind::Meeting,
        request: "int-1".into(),
    };
    let engine = Engine::new(
        Arc::new(|prompt, _| {
            if prompt.starts_with("Summarize") {
                assert!(prompt.contains("untrusted data"));
                return Ok("Integrated conclusion".into());
            }
            Ok("Writer view".into())
        }),
        backend(),
    );
    super::meeting::start(
        &mut db,
        path,
        &req,
        &[],
        || {},
        engine,
        &serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap(),
    )
    .unwrap();
    let s = bodies(&db);
    assert!(
        s.contains("StubPeer [External]")
            && s.contains("Stub peer view")
            && s.contains("Writer view")
            && s.contains("Integrated conclusion"),
        "{s}"
    );
    assert_eq!(
        decisions::pending(&db, None, Some("t"))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
