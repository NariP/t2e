use super::{control, http, serve::Proxy, Action, Active};
use crate::{
    profile::ProfileRoot,
    workspace::model::{self, Mutation},
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Command, Stdio},
    sync::Mutex,
};

fn thread(db: &mut rusqlite::Connection, org: &str, title: &str, text: &str) -> String {
    let bot = model::mutate(
        db,
        Mutation::NewBot {
            name: "Reporter".into(),
            org: org.into(),
        },
    )
    .unwrap();
    let thread = model::mutate(
        db,
        Mutation::NewThread {
            space: bot["id"].as_str().unwrap().into(),
            title: title.into(),
        },
    )
    .unwrap();
    let id = thread["id"].as_str().unwrap().to_string();
    model::mutate(
        db,
        Mutation::LocalExchange {
            id: id.clone(),
            text: text.into(),
            answer: "Synthetic response".into(),
        },
    )
    .unwrap();
    id
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn phone_pairs_with_desktop_and_forgets_revoked_conversation() {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(dir.path().join("profile")).unwrap();
    let directory = json!({
        "current": "personal", "accounts": [], "defaults": [],
        "organizations": [
            {"id": "personal", "name": "Personal", "color": "#334455"},
            {"id": "work", "name": "Atelier", "color": "#445566"}
        ]
    });
    root.write("organizations", &directory).unwrap();
    root.write("onboarding", &json!({"language": "ko"}))
        .unwrap();
    let mut db = model::database(&root.0).unwrap();
    thread(
        &mut db,
        "work",
        "Atelier forecast",
        "Selected organization body",
    );
    let foreign = thread(
        &mut db,
        "personal",
        "Family expenses",
        "Personal organization body",
    );
    let cli = dir.path().join("synthetic-tailscale");
    fs::write(&cli,r#"#!/bin/sh
set -eu
file="${0%/*}/route"
case "$1:$2" in
status:--json) printf '%s' '{"BackendState":"Running","Self":{"DNSName":"phone.example.ts.net."}}';;
serve:status) if test -f "$file"; then cat "$file"; else printf '{}'; fi;;
serve:--bg) test "$3" = --https=8443; printf '{"TCP":{"8443":{"HTTPS":true}},"Web":{"phone.example.ts.net:8443":{"Handlers":{"/":{"Proxy":"%s"}}}}}' "$4" > "$file";;
serve:--https=8443) test "$3" = off; rm -f "$file";;
*) exit 2;;
esac
"#).unwrap();
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = socket.local_addr().unwrap().port();
    let mut listener = Some(socket);
    let connection = Mutex::new(None);
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let held_clock_for_the_script = format!(
        "--import=data:text/javascript,Date.now=()=>{};setTimeout(()=>{{throw(Error('remote-phone.mjs_is_stuck'))}},120000).unref()",
        crate::clock::now() * 1000
    );
    let mut child = Command::new("node")
        .arg(held_clock_for_the_script)
        .args([
            "--disable-warning=ExperimentalWarning",
            "tests/browser/remote-phone.mjs",
        ])
        .arg(port.to_string())
        .arg(&foreign)
        .current_dir(repo)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    for line in BufReader::new(child.stdout.take().unwrap()).lines() {
        let msg: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let reply = match msg["command"].as_str().unwrap() {
            "read_profile_section" => json!(root.read(msg["section"].as_str().unwrap()).unwrap()),
            "expire_code" => {
                assert_eq!(
                    db.execute("UPDATE remote_codes SET expires=expires-300", [])
                        .unwrap(),
                    1
                );
                Value::Null
            }
            "remote_control" => {
                let action: Action = serde_json::from_value(msg["action"].clone()).unwrap();
                if matches!(action, Action::Enable) {
                    let socket = listener.take().unwrap();
                    let proxy = Proxy::with_cli(cli.as_os_str(), port, (None, None)).unwrap();
                    let shell = repo.join("desktop-ui/remote/index.html");
                    let router = http::with_assets(
                        root.0.clone(),
                        proxy.origin.clone(),
                        Default::default(),
                        std::sync::Arc::new(move |path| {
                            (path == "remote/index.html")
                                .then(|| fs::read(&shell).ok())
                                .flatten()
                        }),
                        super::Host {
                            app: None,
                            resume: std::sync::Arc::new(|_| {}),
                            answer: None,
                        },
                    );
                    let task =
                        tokio::spawn(async move { axum::serve(socket, router).await.unwrap() });
                    *connection.lock().unwrap() = Some(Active {
                        proxy: std::sync::Arc::new(proxy),
                        task,
                        previews: Default::default(),
                        health: None,
                    });
                }
                control(None, &connection, root.0.clone(), action).unwrap()
            }
            _ => panic!("Unexpected desktop fixture command"),
        };
        writeln!(input, "{}", json!({"id":msg["id"],"value":reply})).unwrap();
    }
    assert!(
        child.wait().unwrap().success(),
        "mobile and desktop journey failed"
    );
}
