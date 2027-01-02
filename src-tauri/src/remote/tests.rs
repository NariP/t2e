use super::store::*;
use crate::workspace::model::{self, Mutation};
use serde_json::json;
use tempfile::tempdir;

#[test]
fn phone_codes_scope_a_rolling_revocable_device_session() {
    let profile = tempdir().unwrap();
    let mut db = model::database(profile.path()).unwrap();
    let mut make_thread = |org: &str| {
        let id = model::mutate(
            &mut db,
            Mutation::NewBot {
                name: "Bot".into(),
                org: org.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        model::mutate(
            &mut db,
            Mutation::NewThread {
                space: id,
                title: org.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let a = make_thread("a");
    let b = make_thread("b");
    model::mutate(
        &mut db,
        Mutation::LocalExchange {
            id: a.clone(),
            text: "report".into(),
            answer: "ready".into(),
        },
    )
    .unwrap();
    let (code, expires) = issue(&mut db, "a", false, 100).unwrap();
    assert_eq!(expires, 400);
    assert!(pair(&mut db, &code, "Expired", 400).is_err());
    let (code, _) = issue(&mut db, "a", false, 500).unwrap();
    let token = pair(&mut db, &code, "Phone", 505).unwrap();
    assert!(pair(&mut db, &code, "Other", 506).is_err());
    let threads = access(&mut db, &token, Command::Threads, 510).unwrap();
    assert_eq!(threads["threads"].as_array().unwrap().len(), 1);
    assert_eq!(threads["threads"][0]["id"], a);
    assert_eq!(
        access(
            &mut db,
            &token,
            Command::Read {
                thread_id: a.clone()
            },
            511
        )
        .unwrap()["messages"][1]["text"],
        "ready"
    );
    assert!(access(
        &mut db,
        &token,
        Command::Read {
            thread_id: b.clone()
        },
        512
    )
    .is_err());
    assert!(access(
        &mut db,
        &token,
        Command::Draft {
            thread_id: a.clone(),
            text: "no".into()
        },
        513
    )
    .is_err());
    access(&mut db, &token, Command::Threads, 505 + TTL - 1).unwrap();
    access(&mut db, &token, Command::Threads, 505 + TTL + 1).unwrap();
    let id = devices(&db).unwrap()[0]["id"].as_str().unwrap().to_owned();
    revoke(&mut db, &id).unwrap();
    assert!(access(&mut db, &token, Command::Threads, 505 + TTL + 2).is_err());
    let (code, _) = issue(&mut db, "b", true, 600).unwrap();
    let writer = pair(&mut db, &code, "Writer", 601).unwrap();
    assert!(access(
        &mut db,
        &writer,
        Command::Draft {
            thread_id: a,
            text: "cross-scope".into()
        },
        602
    )
    .is_err());
    assert_eq!(
        access(
            &mut db,
            &writer,
            Command::Draft {
                thread_id: b,
                text: "draft".into()
            },
            603
        )
        .unwrap(),
        json!({"saved":true})
    );
    assert!(access(&mut db, &writer, Command::Threads, 603 + TTL).is_err());
}

#[tokio::test]
async fn same_origin_phone_api_rejects_cross_site_and_returns_http_only_cookie() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;
    let dir = tempdir().unwrap();
    let mut db = model::database(dir.path()).unwrap();
    let (code, _) = issue(&mut db, "a", false, super::store::unix_now()).unwrap();
    let origin = "https://device.example.test:8443";
    let router = super::http::router(dir.path().to_owned(), origin.into());
    let request = |url: &str, host: &str, source: &str, body: String, cookie: &str| {
        Request::builder()
            .method("POST")
            .uri(url)
            .header("host", host)
            .header("origin", source)
            .header("content-type", "application/json")
            .header("cookie", cookie)
            .body(Body::from(body))
            .unwrap()
    };
    let payload = json!({"code":code,"name":"Phone"}).to_string();
    let host = "device.example.test:8443";
    let res = router
        .clone()
        .oneshot(request(
            "/api/pair",
            host,
            "https://elsewhere.invalid",
            payload.clone(),
            "",
        ))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    let res = router
        .clone()
        .oneshot(request("/api/pair", host, origin, payload.clone(), ""))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let cookie = res.headers()["set-cookie"].to_str().unwrap().to_string();
    for flag in ["HttpOnly", "Secure", "SameSite=Strict", "Path=/api"] {
        assert!(cookie.contains(flag));
    }
    let auth = cookie.split(';').next().unwrap();
    assert_eq!(
        router
            .clone()
            .oneshot(request("/api/pair", host, origin, payload, ""))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let res = router
        .clone()
        .oneshot(request(
            "/api/command",
            host,
            origin,
            json!({"kind":"threads"}).to_string(),
            auth,
        ))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers()["cache-control"], "no-store");
    assert!(res.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .contains("Max-Age=2592000"));
    let body = to_bytes(res.into_body(), 4096).await.unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap()["threads"],
        json!([])
    );
    let wrong = router
        .clone()
        .oneshot(request(
            "/api/command",
            "elsewhere.invalid",
            origin,
            json!({"kind":"threads"}).to_string(),
            auth,
        ))
        .await
        .unwrap();
    assert_eq!(wrong.status(), StatusCode::FORBIDDEN);
    let id = devices(&db).unwrap()[0]["id"].as_str().unwrap().to_owned();
    revoke(&mut db, &id).unwrap();
    assert_eq!(
        router
            .oneshot(request(
                "/api/command",
                host,
                origin,
                json!({"kind":"threads"}).to_string(),
                auth
            ))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
}

#[test]
fn tailscale_plan_rejects_public_exposure_and_occupied_routes() {
    use super::serve::{choose_port, private_route};
    let dns = "phone.sample.ts.net";
    let cfg = json!({"TCP":{"8443":{"HTTPS":true}},"Web":{"phone.sample.ts.net:8443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:111"}}}},"AllowFunnel":{"phone.sample.ts.net:8444":true}});
    assert_eq!(choose_port(&cfg, dns, None, &[]).unwrap(), 8445);
    let target = "http://127.0.0.1:32221";
    let key = format!("{dns}:8445");
    let good =
        json!({"Foreground":{"id":{"Web":{key.clone():{"Handlers":{"/":{"Proxy":target}}}}}}});
    assert!(private_route(&good, &key, target));
    let mut public = good.clone();
    public["AllowFunnel"][&key] = json!(true);
    assert!(!private_route(&public, &key, target));
    assert!(!private_route(&good, &key, "http://127.0.0.1:1"));
    assert!(choose_port(&json!(["bad config"]), dns, None, &[]).is_err());
}

#[test]
fn saved_tailscale_port_is_reused_only_when_free_or_still_ours_and_never_public() {
    use super::serve::choose_port;
    let dns = "phone.sample.ts.net";
    let ours = "http://127.0.0.1:4100";
    let old = "http://127.0.0.1:4000";
    let route = |port: u16, target: &str| json!({"TCP":{port.to_string():{"HTTPS":true}},"Web":{format!("{dns}:{port}"):{"Handlers":{"/":{"Proxy":target}}}}});
    assert_eq!(
        choose_port(&json!({}), dns, Some(8450), &[ours]).unwrap(),
        8450
    );
    assert_eq!(
        choose_port(&route(8443, ours), dns, Some(8443), &[ours]).unwrap(),
        8443
    );
    assert_eq!(
        choose_port(&route(8443, old), dns, Some(8443), &[ours, old]).unwrap(),
        8443
    );
    let other = route(8443, "http://127.0.0.1:1");
    assert_eq!(choose_port(&other, dns, Some(8443), &[ours]).unwrap(), 8444);
    let mut public = route(8443, ours);
    public["AllowFunnel"][format!("{dns}:8443")] = json!(true);
    assert_eq!(
        choose_port(&public, dns, Some(8443), &[ours]).unwrap(),
        8444
    );
    assert_eq!(
        choose_port(&json!({}), dns, Some(9000), &[ours]).unwrap(),
        8443
    );
}

#[cfg(unix)]
fn fake_tailscale(dir: &std::path::Path) -> std::path::PathBuf {
    use std::{fs, os::unix::fs::PermissionsExt};
    let fixture = dir.join("private-serve");
    fs::write(&fixture, r#"#!/bin/sh
set -eu
folder=${0%/*}
if [ "$1" = status ]; then
  if [ -e "$folder/down" ]; then state=Starting; else state=Running; fi
  printf '{"BackendState":"%s","Self":{"DNSName":"local.example.ts.net."}}' "$state"
elif [ "$1" = serve ] && [ "$2" = status ]; then
  if [ -e "$folder/route" ]; then cat "$folder/route"; else printf '{}'; fi
elif [ "$1" = funnel ] && [ "$2" = --bg ]; then
  echo "$*" >> "$folder/log"
  printf '{"TCP":{"443":{"HTTPS":true}},"Web":{"local.example.ts.net:443":{"Handlers":{"/":{"Proxy":"%s"}}}},"AllowFunnel":{"local.example.ts.net:443":true}}' "$4" > "$folder/route"
elif [ "$1" = funnel ] && [ "$3" = off ]; then
  echo "$*" >> "$folder/log"
  rm -f "$folder/route"
elif [ "$1" = serve ] && [ "$2" = --bg ]; then
  echo "$*" >> "$folder/log"
  port=${3#--https=}
  printf '{"TCP":{"%s":{"HTTPS":true}},"Web":{"local.example.ts.net:%s":{"Handlers":{"/":{"Proxy":"%s"}}}}}' "$port" "$port" "$4" > "$folder/route"
elif [ "$1" = serve ] && [ "$3" = off ]; then
  echo "$*" >> "$folder/log"
  rm -f "$folder/route"
else
  exit 2
fi
"#).unwrap();
    fs::set_permissions(&fixture, fs::Permissions::from_mode(0o700)).unwrap();
    fixture
}
#[cfg(unix)]
fn serve_log(dir: &std::path::Path) -> Vec<String> {
    std::fs::read_to_string(dir.join("log"))
        .unwrap_or_default()
        .lines()
        .map(str::to_owned)
        .collect()
}

#[cfg(unix)]
#[test]
fn private_serve_registers_a_background_route_that_outlives_the_session() {
    use super::serve::Proxy;
    let dir = tempdir().unwrap();
    let cli = fake_tailscale(dir.path());
    let proxy = Proxy::with_cli(cli.as_os_str(), 4567, (None, None)).unwrap();
    assert_eq!(proxy.origin, "https://local.example.ts.net:8443");
    assert_eq!(proxy.external, Some(8443));
    assert_eq!(
        serve_log(dir.path()),
        ["serve --bg --https=8443 http://127.0.0.1:4567"]
    );
    drop(proxy);
    assert!(dir.path().join("route").exists());
    let again = Proxy::with_cli(cli.as_os_str(), 4567, (Some(4567), Some(8443))).unwrap();
    assert_eq!(again.origin, "https://local.example.ts.net:8443");
    assert_eq!(serve_log(dir.path()).len(), 1);
    let moved = Proxy::with_cli(cli.as_os_str(), 4600, (Some(4567), Some(8443))).unwrap();
    assert_eq!(moved.origin, "https://local.example.ts.net:8443");
    assert_eq!(
        serve_log(dir.path())[1],
        "serve --bg --https=8443 http://127.0.0.1:4600"
    );
}

#[cfg(unix)]
#[test]
fn lost_route_is_re_registered_on_the_same_port_and_close_turns_off_only_ours() {
    use super::serve::Proxy;
    let dir = tempdir().unwrap();
    let cli = fake_tailscale(dir.path());
    let proxy = Proxy::with_cli(cli.as_os_str(), 4567, (None, Some(8447))).unwrap();
    assert_eq!(proxy.origin, "https://local.example.ts.net:8447");
    assert!(!proxy.ensure().unwrap(), "healthy route needs no repair");

    std::fs::remove_file(dir.path().join("route")).unwrap();
    assert!(proxy.ensure().unwrap());
    assert_eq!(proxy.fault(), None);
    assert_eq!(
        serve_log(dir.path()).last().unwrap(),
        "serve --bg --https=8447 http://127.0.0.1:4567"
    );

    std::fs::remove_file(dir.path().join("route")).unwrap();
    std::fs::write(dir.path().join("down"), "").unwrap();
    assert!(proxy.ensure().is_err());
    assert!(proxy.fault().is_some());
    std::fs::remove_file(dir.path().join("down")).unwrap();
    assert!(proxy.ensure().unwrap());
    assert_eq!(proxy.fault(), None);

    let foreign = r#"{"Web":{"local.example.ts.net:8447":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:1"}}}}}"#;
    std::fs::write(dir.path().join("route"), foreign).unwrap();
    let before = serve_log(dir.path()).len();
    assert!(proxy.ensure().is_err());
    proxy.close().unwrap();
    assert_eq!(serve_log(dir.path()).len(), before);
    assert_eq!(
        std::fs::read_to_string(dir.path().join("route")).unwrap(),
        foreign
    );

    std::fs::remove_file(dir.path().join("route")).unwrap();
    let ours = Proxy::with_cli(cli.as_os_str(), 4567, (None, Some(8447))).unwrap();
    ours.close().unwrap();
    assert_eq!(
        serve_log(dir.path()).last().unwrap(),
        "serve --https=8447 off"
    );
    assert!(!dir.path().join("route").exists());
    assert!(!ours.ensure().unwrap());
    assert!(!dir.path().join("route").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn enabling_remote_saves_restore_and_ports_and_disable_turns_off_only_our_route() {
    let dir = tempdir().unwrap();
    let profile = dir.path().join("profile");
    std::fs::create_dir(&profile).unwrap();
    let _ = model::database(&profile).unwrap();
    let cli = fake_tailscale(dir.path());
    let lock = std::sync::Mutex::default();
    let control = |action| {
        super::control_with(
            Some(super::Host {
                answer: None,
                resume: std::sync::Arc::new(|_| {}),
                app: None,
            }),
            &lock,
            profile.clone(),
            action,
            Some(cli.as_os_str()),
        )
    };

    let on = control(super::Action::Enable).unwrap();
    assert_eq!(on["url"], "https://local.example.ts.net:8443");
    assert_eq!(on["restoreOnLaunch"], true);
    let db = model::database(&profile).unwrap();
    let (local, external) = super::preference::ports(&db).unwrap();
    assert_eq!(external, Some(8443));
    let local = local.unwrap();
    assert!(serve_log(dir.path())[0].starts_with("serve --bg --https=8443 "));

    let off = control(super::Action::Disable).unwrap();
    assert_eq!(off["url"], serde_json::Value::Null);
    assert_eq!(off["restoreOnLaunch"], false);
    assert_eq!(
        serve_log(dir.path()).last().unwrap(),
        "serve --https=8443 off"
    );

    let again = control(super::Action::Enable).unwrap();
    assert_eq!(again["url"], "https://local.example.ts.net:8443");
    assert_eq!(
        super::preference::ports(&db).unwrap(),
        (Some(local), Some(8443))
    );
    assert_eq!(
        serve_log(dir.path()).last().unwrap(),
        &format!("serve --bg --https=8443 http://127.0.0.1:{local}")
    );
    let kept = control(super::Action::RestoreOnLaunch { enabled: false }).unwrap();
    assert_eq!(kept["restoreOnLaunch"], false);
    assert_eq!(kept["url"], "https://local.example.ts.net:8443");
    control(super::Action::Disable).unwrap();
}

#[test]
fn saved_loopback_port_is_reused_and_replaced_only_when_busy() {
    let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = free.local_addr().unwrap().port();
    drop(free);
    let socket = super::bind_local(Some(port)).unwrap();
    assert_eq!(socket.local_addr().unwrap().port(), port);
    let other = super::bind_local(Some(port)).unwrap();
    assert_ne!(other.local_addr().unwrap().port(), port);
}

#[test]
fn boot_restore_backs_off_two_five_fifteen_thirty_seconds_for_five_attempts() {
    use std::time::Duration;
    let mut waits = Vec::new();
    let mut tries = 0;
    let attempts = super::retry_restore(
        &super::RESTORE_BACKOFF,
        |d| waits.push(d),
        || {
            tries += 1;
            Ok(false)
        },
    )
    .unwrap();
    assert_eq!(attempts, 5);
    assert_eq!(tries, 5);
    assert_eq!(waits, [2, 5, 15, 30].map(Duration::from_secs).to_vec());

    let mut waits = Vec::new();
    let mut tries = 0;
    let attempts = super::retry_restore(
        &super::RESTORE_BACKOFF,
        |d| waits.push(d),
        || {
            tries += 1;
            Ok(tries == 3)
        },
    )
    .unwrap();
    assert_eq!(attempts, 3);
    assert_eq!(waits.len(), 2);
}

#[test]
fn remote_preference_migrates_old_tables_and_keeps_ports_across_reopen() {
    let root = tempdir().unwrap();
    let db = crate::test_support::legacy_database(root.path());
    db.execute_batch("DROP TABLE IF EXISTS remote_preference;CREATE TABLE remote_preference(id INTEGER PRIMARY KEY CHECK(id=1),restore INTEGER NOT NULL,error TEXT);INSERT INTO remote_preference VALUES(1,1,'old')").unwrap();
    drop(db);
    let db = model::database(root.path()).unwrap();
    assert_eq!(
        super::preference::read(&db).unwrap(),
        (true, Some("old".into()))
    );
    assert_eq!(super::preference::ports(&db).unwrap(), (None, None));
    super::preference::save_ports(&db, 41000, Some(8450)).unwrap();
    super::preference::save_ports(&db, 41001, None).unwrap();
    drop(db);
    let reopened = model::database(root.path()).unwrap();
    assert_eq!(
        super::preference::ports(&reopened).unwrap(),
        (Some(41001), Some(8450))
    );
}

#[tokio::test]
async fn paired_mobile_views_read_the_selected_workspaces_through_http() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;
    let root = tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let origin = "https://demo.example.test:8445";
    let host = "demo.example.test:8445";
    let router = super::http::router(root.path().to_owned(), origin.into());
    let create = |db: &mut rusqlite::Connection, org: &str| {
        let bot = model::mutate(
            db,
            Mutation::NewBot {
                name: "Daily report".into(),
                org: org.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let id = model::mutate(
            db,
            Mutation::NewThread {
                space: bot,
                title: "Report".into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        model::mutate(
            db,
            Mutation::LocalExchange {
                id: id.clone(),
                text: "hello".into(),
                answer: format!("response for {org}"),
            },
        )
        .unwrap();
        id
    };
    let allowed = create(&mut db, "mint");
    let blocked = create(&mut db, "rose");
    let now = unix_now();
    let (expired, _) = issue(&mut db, "mint", false, now - 300).unwrap();
    let post = |uri, body: serde_json::Value, cookie: &str| {
        Request::builder()
            .method("POST")
            .uri(uri)
            .header("host", host)
            .header("origin", origin)
            .header("content-type", "application/json")
            .header("cookie", cookie)
            .body(Body::from(body.to_string()))
            .unwrap()
    };
    let pair_url = "/api/pair";
    let res = router
        .clone()
        .oneshot(post(pair_url, json!({"code":expired,"name":"Fixture"}), ""))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    let (code, _) = issue(&mut db, "mint", false, now).unwrap();
    let res = router
        .clone()
        .oneshot(post(pair_url, json!({"code":code,"name":"Fixture"}), ""))
        .await
        .unwrap();
    let cookie = res.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    let grant = router
        .clone()
        .oneshot(post(
            "/api/command",
            json!({"kind":"read","id":allowed}),
            &cookie,
        ))
        .await
        .unwrap();
    assert_eq!(grant.status(), StatusCode::OK);
    let transcript =
        String::from_utf8(to_bytes(grant.into_body(), 4096).await.unwrap().to_vec()).unwrap();
    assert!(transcript.contains("response for mint"));
    assert!(!transcript.contains("response for rose"));
    let denied = router
        .clone()
        .oneshot(post(
            "/api/command",
            json!({"kind":"read","id":blocked}),
            &cookie,
        ))
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        router
            .clone()
            .oneshot(post(
                "/api/command",
                json!({"kind":"draft","id":allowed,"text":"forbidden"}),
                &cookie
            ))
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    revoke(
        &mut db,
        devices(&model::database(root.path()).unwrap()).unwrap()[0]["id"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let denied = router
        .clone()
        .oneshot(post(
            "/api/command",
            json!({"kind":"read","id":allowed}),
            &cookie,
        ))
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
}

#[test]
fn phone_board_today_and_notifications_enforce_scope_at_read_and_write() {
    let root = tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    crate::inbox::model::setup(&db).unwrap();
    for (org, id) in [("alpha", 1), ("beta", 2)] {
        db.execute(
            "INSERT INTO spaces(id,kind,name,org) VALUES(?1,'project',?1,?1)",
            [org],
        )
        .unwrap();
        for term in ["parent", "child"] {
            let thread = format!("{org}-{term}");
            db.execute(
                "INSERT INTO threads(id,space_id,title) VALUES(?1,?2,?1)",
                rusqlite::params![thread, org],
            )
            .unwrap();
        }
        db.execute(
            "INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES(?1,?2,?3,?1)",
            rusqlite::params![org, format!("{org}-parent"), format!("{org}-child")],
        )
        .unwrap();
        db.execute("INSERT INTO journal(kind,org,day,tag,title,body) VALUES('todo',?1,'2026-12-09','',?1,'')",[org]).unwrap();
        let source=crate::inbox::model::dispatch(&mut db,serde_json::from_value(json!({"kind":"saveSource","organization":org,"name":org,"service":"generic","connector":uuid::Uuid::new_v4(),"revision":1,"readAction":"list","target":"","place":""})).unwrap()).unwrap()["id"].clone();
        db.execute("INSERT INTO notices(id,inbox_source_id,external,sender,title,body,place,reply_target,attention,important) VALUES(?1,?2,'a','sender',?3,'','','',0,0)",rusqlite::params![id,source.as_str(),org]).unwrap();
    }
    let phone = |db: &mut rusqlite::Connection, write| {
        let (code, _) = issue(db, "alpha", write, 100).unwrap();
        pair(db, &code, "fixture", 101).unwrap()
    };
    let reader = phone(&mut db, false);
    let writer = phone(&mut db, true);
    let cmd = |kind: &str| serde_json::from_value(json!({"kind":kind})).unwrap();
    for (kind, title) in [("board", "prompt"), ("notices", "title")] {
        let rows = access(&mut db, &reader, cmd(kind), 105).unwrap();
        assert_eq!(rows["items"].as_array().unwrap().len(), 1);
        assert_eq!(rows["items"][0][title], "alpha");
    }
    let today = access(
        &mut db,
        &reader,
        serde_json::from_value(json!({"kind":"today","day":"2026-12-09"})).unwrap(),
        105,
    )
    .unwrap();
    assert_eq!(today["items"].as_array().unwrap().len(), 1);
    assert_eq!(today["items"][0]["title"], "alpha");
    let mark = |id| serde_json::from_value(json!({"kind":"markRead","id":id})).unwrap();
    assert!(access(&mut db, &reader, mark(1), 105).is_err());
    assert!(access(&mut db, &writer, mark(2), 105).is_err());
    assert_eq!(
        access(&mut db, &writer, mark(1), 105).unwrap()["read"],
        true
    );
    let rows = access(&mut db, &reader, cmd("notices"), 106).unwrap();
    assert_eq!(rows["items"][0]["unread"], false);
}

#[test]
fn mobile_answers_need_writable_pairing_in_the_decisions_organization() {
    let root = tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    for org in ["work", "other"] {
        db.execute(
            "INSERT INTO spaces(id,kind,name,org) VALUES(?1,'bot',?1,?1)",
            [org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?1,?1,?1)",
            [org],
        )
        .unwrap();
        db.execute("INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?1,?1,?1,?1,'approval','Continue?','[\"approve\",\"deny\"]',?2)",rusqlite::params![org,json!({"runner":"codex","model":"default","effort":"medium"}).to_string()]).unwrap();
    }
    let phone = |db: &mut rusqlite::Connection, write| {
        let (code, _) = issue(db, "work", write, 1).unwrap();
        pair(db, &code, "phone", 2).unwrap()
    };
    let reader = phone(&mut db, false);
    let writer = phone(&mut db, true);
    let list = serde_json::from_value(json!({"kind":"decisions"})).unwrap();
    let cards = access(&mut db, &reader, list, 3).unwrap();
    assert_eq!(cards["items"].as_array().unwrap().len(), 1);
    assert_eq!(cards["items"][0]["thread"], "work");
    let answer = |id| {
        serde_json::from_value(json!({"kind":"answer","thread":id,"id":id,"answer":"deny"}))
            .unwrap()
    };
    assert!(access(&mut db, &reader, answer("work"), 4).is_err());
    assert!(access(&mut db, &writer, answer("other"), 4).is_err());
    assert_eq!(
        access(&mut db, &writer, answer("work"), 4).unwrap()["state"],
        "denied"
    );
    assert_eq!(
        access(&mut db, &writer, answer("work"), 5).unwrap()["state"],
        "denied"
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM messages", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn preview_links_serve_a_frozen_file_only_to_the_matching_org_until_expiry() {
    use super::previews::{Bank, Payload};
    let dir = tempdir().unwrap();
    let file = dir.path().join("report.md");
    std::fs::write(&file, "first version").unwrap();
    let mut bank = Bank::default();
    let id = bank
        .publish("alpha", Payload::file(&file).unwrap(), 5, 100)
        .unwrap();
    std::fs::write(&file, "changed after share").unwrap();
    assert_eq!(
        &*bank.get(&id, "alpha", 399).unwrap().bytes,
        b"first version"
    );
    assert!(bank.get(&id, "beta", 399).is_err());
    assert!(bank.get(&id, "alpha", 400).is_err());
    assert!(bank
        .publish("alpha", Payload::file(&file).unwrap(), 0, 400)
        .is_err());
    #[cfg(unix)]
    {
        let link = dir.path().join("link.txt");
        std::os::unix::fs::symlink(&file, &link).unwrap();
        assert!(Payload::file(&link).is_err());
    }
}

#[tokio::test]
async fn snapshot_http_route_uses_pairing_and_never_serves_active_html() {
    use super::previews::{Payload, Shared};
    use axum::{
        body::{to_bytes, Body},
        http::{header, Request, StatusCode},
    };
    use tower::ServiceExt;
    let root = tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let now = unix_now();
    let device = |db: &mut rusqlite::Connection, org| {
        let (code, _) = issue(db, org, false, now).unwrap();
        pair(db, &code, "fixture", now).unwrap()
    };
    let allowed = device(&mut db, "alpha");
    let wrong = device(&mut db, "beta");
    let file = root.path().join("site.html");
    std::fs::write(&file, "<script>alert(1)</script>").unwrap();
    let snapshots = Shared::default();
    let id = snapshots
        .lock()
        .unwrap()
        .publish("alpha", Payload::file(&file).unwrap(), 3, now)
        .unwrap();
    let app = super::http::with_assets(
        root.path().into(),
        "https://fixture.ts.net".into(),
        snapshots.clone(),
        std::sync::Arc::new(|_| None),
        super::Host {
            app: None,
            resume: std::sync::Arc::new(|_| {}),
            answer: None,
        },
    );
    let get = |token: &str| {
        Request::builder()
            .method("GET")
            .uri(format!("/api/preview/{id}"))
            .header(header::HOST, "fixture.ts.net")
            .header(header::COOKIE, format!("t2e_phone={token}"))
            .body(Body::empty())
            .unwrap()
    };
    assert_eq!(
        app.clone().oneshot(get("")).await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.clone().oneshot(get(&wrong)).await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
    let response = app.clone().oneshot(get(&allowed)).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "text/plain; charset=utf-8"
    );
    assert!(response.headers()[header::CONTENT_SECURITY_POLICY]
        .to_str()
        .unwrap()
        .contains("sandbox"));
    assert_eq!(
        &*to_bytes(response.into_body(), 1024).await.unwrap(),
        b"<script>alert(1)</script>"
    );
    snapshots.lock().unwrap().revoke(&id);
    assert_eq!(
        app.oneshot(get(&allowed)).await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn a_page_address_serves_live_html_in_an_originless_sandbox_by_its_address_alone() {
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use tower::ServiceExt;
    let root = tempdir().unwrap();
    let files = tempdir().unwrap();
    std::fs::create_dir_all(files.path().join("docs")).unwrap();
    std::fs::write(
        files.path().join("docs/index.html"),
        "<script src=app.js></script>",
    )
    .unwrap();
    std::fs::write(files.path().join("docs/app.js"), "window.ran = 1").unwrap();
    let token = crate::organizations::pages::SITES.open(files.path(), &files.path().join("docs"));
    let app = super::http::router(root.path().into(), "https://fixture.ts.net".into());
    let get = |path: String, range: Option<&str>| {
        let mut request = Request::builder()
            .method("GET")
            .uri(path)
            .header(header::HOST, "fixture.ts.net");
        if let Some(range) = range {
            request = request.header(header::RANGE, range);
        }
        request.body(Body::empty()).unwrap()
    };
    let page = app
        .clone()
        .oneshot(get(format!("/api/page/{token}/docs/index.html"), None))
        .await
        .unwrap();
    assert_eq!(page.status(), StatusCode::OK);
    assert_eq!(
        page.headers()[header::CONTENT_TYPE],
        "text/html; charset=utf-8"
    );
    assert_eq!(
        page.headers()[header::CONTENT_SECURITY_POLICY],
        "sandbox allow-scripts allow-forms allow-modals; frame-ancestors 'self'",
        "the page runs, but as no origin, so it cannot act as the phone app"
    );
    assert_eq!(page.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
    let part = app
        .clone()
        .oneshot(get(
            format!("/api/page/{token}/docs/app.js"),
            Some("bytes=0-5"),
        ))
        .await
        .unwrap();
    assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        part.headers()[header::CONTENT_TYPE],
        "text/javascript; charset=utf-8"
    );
    assert_eq!(part.headers()[header::CONTENT_RANGE], "bytes 0-5/14");
    let unknown = format!("/api/page/{}/docs/index.html", "0".repeat(32));
    assert_eq!(
        app.oneshot(get(unknown, None)).await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
}

#[test]
fn remote_autostart_needs_an_existing_explicit_connection_and_is_never_restored_in_isolation() {
    let root = tempdir().unwrap();
    let db = model::database(root.path()).unwrap();
    assert!(!super::preference::read(&db).unwrap().0);
    assert!(super::preference::set(&db, true, false).is_err());
    super::preference::set(&db, true, true).unwrap();
    drop(db);
    let reopened = model::database(root.path()).unwrap();
    assert!(!super::preference::should_restore(&reopened, true).unwrap());
    assert!(super::preference::should_restore(&reopened, false).unwrap());
    super::preference::failed(&reopened, "Private route is unavailable").unwrap();
    assert_eq!(
        super::preference::read(&reopened).unwrap().1.as_deref(),
        Some("Private route is unavailable")
    );
    super::preference::set(&reopened, false, false).unwrap();
    assert_eq!(super::preference::read(&reopened).unwrap(), (false, None));
}

#[tokio::test]
async fn phone_answers_schedule_the_scoped_followup_without_an_open_conversation() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use std::sync::{Arc, Mutex};
    use tower::ServiceExt;
    let root = tempdir().unwrap();
    let mut db = model::database(root.path()).unwrap();
    let thread = model::mutate(
        &mut db,
        Mutation::NewThread {
            space: "today:work".into(),
            title: "Phone followup".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let opts =
        serde_json::from_value(json!({"runner":"codex","model":"fixture","effort":"low"})).unwrap();
    let reply = [
        "```t2e-decision",
        "{\"kind\":\"question\",\"prompt\":\"Which color?\"}",
        "```",
    ]
    .join("\n");
    model::decisions::from_reply(&db, &thread, "request", "request", &reply, &opts).unwrap();
    let id = model::decisions::pending(&db, None, Some(&thread)).unwrap()[0]["id"].clone();
    let now = unix_now();
    let (code, _) = issue(&mut db, "work", true, now).unwrap();
    let token = pair(&mut db, &code, "Phone", now).unwrap();
    let posted = Arc::new(Mutex::new(Vec::new()));
    let capture = posted.clone();
    let router = super::http::with_assets(
        root.path().into(),
        "https://phone.example.test".into(),
        Default::default(),
        Arc::new(|_| None),
        super::Host {
            app: None,
            resume: Arc::new(move |t| capture.lock().unwrap().push(t)),
            answer: None,
        },
    );
    let body = json!({"kind":"answer","thread":thread,"id":id,"answer":"green"}).to_string();
    let call = |cookie: &str| {
        Request::builder()
            .method("POST")
            .uri("/api/command")
            .header("host", "phone.example.test")
            .header("origin", "https://phone.example.test")
            .header("content-type", "application/json")
            .header("cookie", format!("t2e_phone={cookie}"))
            .body(Body::from(body.clone()))
            .unwrap()
    };
    assert_eq!(
        router
            .clone()
            .oneshot(call("unknown"))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert!(posted.lock().unwrap().is_empty());
    assert_eq!(
        router.clone().oneshot(call(&token)).await.unwrap().status(),
        StatusCode::OK
    );
    assert_eq!(*posted.lock().unwrap(), vec![thread.clone()]);
    let claim = model::followups::claim(&mut db, &thread).unwrap().unwrap();
    assert!(claim.text.contains("green"));
    model::followups::finish(&db, &claim, Ok(())).unwrap();
    assert_eq!(
        router.oneshot(call(&token)).await.unwrap().status(),
        StatusCode::OK
    );
    assert_eq!(posted.lock().unwrap().len(), 1);
}

#[test]
fn phone_conversation_reads_carry_request_ids_and_only_the_scoped_queue() {
    let profile = tempdir().unwrap();
    let mut db = model::database(profile.path()).unwrap();
    let make_thread = |db: &mut rusqlite::Connection, org: &str| {
        let space = model::mutate(
            db,
            Mutation::NewBot {
                name: "Bot".into(),
                org: org.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let thread = model::mutate(
            db,
            Mutation::NewThread {
                space,
                title: org.into(),
            },
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let sent = model::Turn {
            id: thread.clone(),
            request: format!("{org}-direct"),
            text: "Begin".into(),
        };
        model::turn(db, &sent, |_| Ok("Begun".into())).unwrap();
        thread
    };
    let mine = make_thread(&mut db, "a");
    let other = make_thread(&mut db, "b");
    let submitted = "7d1e2f30-4a5b-4c6d-8e9f-0a1b2c3d4e5f";
    for (thread, request) in [
        (&mine, submitted),
        (&other, "8e2f3a41-5b6c-4d7e-9f0a-1b2c3d4e5f60"),
    ] {
        model::mutate(
            &mut db,
            serde_json::from_value(json!({"kind":"queueSubmission","thread":thread,"request":request,"text":"Next","first":false,"attachments":[]})).unwrap(),
        )
        .unwrap();
    }
    let (code, _) = issue(&mut db, "a", false, 100).unwrap();
    let token = pair(&mut db, &code, "Phone", 101).unwrap();
    let read = access(
        &mut db,
        &token,
        Command::Read {
            thread_id: mine.clone(),
        },
        102,
    )
    .unwrap();
    assert_eq!(read["messages"][0]["request"], "a-direct");
    assert_eq!(read["messages"][1]["request"], serde_json::Value::Null);
    assert_eq!(
        read["followUps"],
        model::followups::list(&db, &mine).unwrap()
    );
    assert_eq!(read["followUps"][0]["request"], submitted);
    assert!(access(&mut db, &token, Command::Read { thread_id: other }, 103).is_err());
}

#[test]
fn answering_an_expired_live_decision_from_phone_clears_it_and_reports_expiry() {
    let profile = tempdir().unwrap();
    let mut db = model::database(profile.path()).unwrap();
    let space = model::mutate(
        &mut db,
        Mutation::NewBot {
            name: "Bot".into(),
            org: "work".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let thread = model::mutate(
        &mut db,
        Mutation::NewThread {
            space,
            title: "Build".into(),
        },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let id = "66666666-6666-4666-8666-666666666666".to_owned();
    db.execute(
        "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?,?,?,?,'approval','Deploy\nprod','[\"approve\",\"deny\"]','{}')",
        rusqlite::params![id, thread, format!("live:{id}"), id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO live_decisions(decision_id,questions) VALUES(?,'[]')",
        [&id],
    )
    .unwrap();
    let now = unix_now();
    let (code, _) = issue(&mut db, "work", true, now).unwrap();
    let token = pair(&mut db, &code, "Phone", now).unwrap();
    let err = access(
        &mut db,
        &token,
        Command::Answer {
            thread_id: thread.clone(),
            decision_id: id,
            answer: "approve".into(),
        },
        now,
    )
    .unwrap_err();
    assert!(err.contains("expired"), "{err}");
    let listed = access(&mut db, &token, Command::Decisions, now).unwrap();
    assert_eq!(listed["items"], json!([]));
}

#[tokio::test]
async fn isolated_remote_enable_serves_on_loopback_without_tailscale_and_disable_stops_it() {
    let dir = tempdir().unwrap();
    let _ = model::database(dir.path()).unwrap();
    let lock = std::sync::Mutex::default();
    let resume = super::Host {
        answer: None,
        resume: std::sync::Arc::new(|_| {}),
        app: None,
    };

    let enabled = super::control_with(
        Some(resume.clone()),
        &lock,
        dir.path().to_path_buf(),
        super::Action::Enable,
        None,
    )
    .unwrap();
    let url = enabled["url"].as_str().unwrap().to_owned();
    assert!(url.starts_with("http://127.0.0.1:"), "{enabled}");

    let status = super::control_with(
        Some(resume.clone()),
        &lock,
        dir.path().to_path_buf(),
        super::Action::Status,
        None,
    )
    .unwrap();
    assert_eq!(status["url"], json!(url));

    let disabled = super::control_with(
        Some(resume),
        &lock,
        dir.path().to_path_buf(),
        super::Action::Disable,
        None,
    )
    .unwrap();
    assert_eq!(disabled["url"], serde_json::Value::Null);
}

fn remote_issue(root: &std::path::Path, request: serde_json::Value) -> Result<String, String> {
    let lock = std::sync::Mutex::default();
    let control = |action| {
        super::control_with(
            Some(super::Host {
                answer: None,
                resume: std::sync::Arc::new(|_| {}),
                app: None,
            }),
            &lock,
            root.into(),
            action,
            None,
        )
    };
    control(super::Action::Enable)?;
    let result = control(serde_json::from_value(request).map_err(|e| e.to_string())?)?;
    Ok(result["code"].as_str().unwrap().into())
}

pub(super) fn multi_phone(root: &std::path::Path, db: &mut rusqlite::Connection) -> String {
    crate::profile::ProfileRoot(root.into())
        .write(
            "organizations",
            &json!({"organizations":[{"id":"a"},{"id":"b"},{"id":"c"}]}),
        )
        .unwrap();
    let code = remote_issue(
        root,
        json!({"kind":"issue","organizations":[" a ","b","a"," "],"writable":true}),
    )
    .unwrap();
    let token = pair(db, &code, "phone", unix_now()).unwrap();
    assert!(pair(db, &code, "again", unix_now()).is_err());
    token
}

#[test]
fn multi_org_issue_checks_every_selection_and_preserves_legacy_requests() {
    let dir = tempdir().unwrap();
    let root = crate::profile::ProfileRoot(dir.path().into());
    let mut db = model::database(&root.0).unwrap();
    let code = remote_issue(
        &root.0,
        json!({"kind":"issue","organization":"personal","writable":false}),
    )
    .unwrap();
    let token = pair(&mut db, &code, "legacy", unix_now()).unwrap();
    assert_eq!(
        access(&mut db, &token, Command::Identity, unix_now()).unwrap()["organization"],
        "personal"
    );
    root.write(
        "organizations",
        &json!({"organizations":[{"id":"a"},{"id":"b"}]}),
    )
    .unwrap();
    root.write(
        "preferences",
        &json!({"privacy":{"enabled":true,"organizations":["b"]}}),
    )
    .unwrap();
    for orgs in [
        json!([]),
        json!([" "]),
        json!(["a", "missing"]),
        json!(["a", "b"]),
    ] {
        assert!(remote_issue(
            &root.0,
            json!({"kind":"issue","organizations":orgs,"writable":true})
        )
        .is_err());
        assert!(pending_code(&db, unix_now()).unwrap().is_none());
    }
    assert!(remote_issue(
        &root.0,
        json!({"kind":"issue","organizations":["a"],"organization":"b","writable":true})
    )
    .is_err());
    assert!(remote_issue(
        &root.0,
        json!({"kind":"issue","organizations":["a"],"writable":true})
    )
    .is_ok());
}

#[test]
fn multi_org_legacy_code_and_device_rows_keep_their_single_scope() {
    use crate::workspace::migrations;
    let dir = tempdir().unwrap();
    let mut db = rusqlite::Connection::open(dir.path().join("workspace.sqlite3")).unwrap();
    let pending = migrations::fixture_steps();
    let before_strict_remote = pending.partition_point(|migration| migration.version < 21);
    migrations::apply_fixture(&mut db, dir.path(), &pending[..before_strict_remote]).unwrap();
    let code = "01234567";
    let old_token = "a".repeat(64);
    db.execute(
        "INSERT INTO remote_devices(id,digest,name,org,writable,expires) VALUES('device',?,'Old device','a',0,300)",
        [hash(&old_token)],
    )
    .unwrap();
    db.execute(
        "INSERT INTO remote_codes(digest,org,writable,expires) VALUES(?,'a',0,300)",
        [hash(code)],
    )
    .unwrap();

    migrations::apply_fixture(&mut db, dir.path(), &pending).unwrap();

    let token = pair(&mut db, code, "old code", 10).unwrap();
    for token in [&old_token, &token] {
        let identity = access(&mut db, token, Command::Identity, 11).unwrap();
        assert_eq!(identity["organizations"], json!(["a"]));
        assert_eq!(identity["organization"], "a");
        assert_eq!(identity["writable"], false);
    }
    let scopes: i64 = db
        .query_row(
            "SELECT count(*) FROM remote_devices WHERE org_ids=json_array('a')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(scopes, 2);
}

#[test]
fn multi_org_phone_scopes_threads_dashboard_decisions_and_writes() {
    let dir = tempdir().unwrap();
    let mut db = model::database(dir.path()).unwrap();
    crate::inbox::model::setup(&db).unwrap();
    for (org, id) in [("a", 1), ("b", 2), ("c", 3)] {
        db.execute(
            "INSERT INTO spaces(id,kind,name,org) VALUES(?1,'project',?1,?1)",
            [org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?1,?1,?1), (?1||'-parent',?1,?1)",
            [org],
        )
        .unwrap();
        db.execute(
            "INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES(?1,?1||'-parent',?1,?1)",
            [org],
        )
        .unwrap();
        db.execute("INSERT INTO journal(kind,org,day,tag,title,body) VALUES('todo',?1,'2026-12-09','',?1,'')",[org]).unwrap();
        db.execute("INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?1,?1,?1,?1,'approval','Continue?','[\"approve\",\"deny\"]',?2)",rusqlite::params![org,json!({"runner":"codex","model":"default","effort":"medium"}).to_string()]).unwrap();
        let source=crate::inbox::model::dispatch(&mut db,serde_json::from_value(json!({"kind":"saveSource","organization":org,"name":org,"service":"generic","connector":uuid::Uuid::new_v4(),"revision":1,"readAction":"list","target":"","place":""})).unwrap()).unwrap()["id"].clone();
        db.execute("INSERT INTO notices(id,inbox_source_id,external,sender,title,body,place,reply_target,attention,important) VALUES(?1,?2,'same','sender',?3,'','','',0,0)",rusqlite::params![id,source.as_str(),org]).unwrap();
    }
    db.execute(
        "UPDATE inbox_sources SET config=json_set(config,'$.account','shared')",
        [],
    )
    .unwrap();
    let token = multi_phone(dir.path(), &mut db);
    let device = devices(&db).unwrap();
    assert_eq!(device[0]["organizations"], json!(["a", "b"]));
    assert_eq!(device[0]["organization"], "a");
    let mut call = |cmd| access(&mut db, &token, cmd, unix_now());
    let identity = call(Command::Identity).unwrap();
    assert_eq!(identity["organizations"], json!(["a", "b"]));
    assert_eq!(identity["organization"], "a");
    let threads = call(Command::Threads).unwrap();
    assert_eq!(
        threads["threads"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["organization"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["b", "b", "a", "a"]
    );
    for (cmd, key) in [
        (
            Command::Today {
                day: "2026-12-09".into(),
            },
            "title",
        ),
        (Command::Board, "prompt"),
        (Command::Notices, "title"),
        (Command::Decisions, "org"),
    ] {
        let rows = call(cmd).unwrap();
        let mut names = rows["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item[key].as_str().unwrap())
            .collect::<Vec<_>>();
        names.sort();
        assert_eq!(names, ["a", "b"]);
    }
    for (org, id) in [("a", 1), ("b", 2), ("c", 3)] {
        let allowed = org != "c";
        assert_eq!(
            call(Command::Draft {
                thread_id: org.into(),
                text: org.into()
            })
            .is_ok(),
            allowed
        );
        let read = call(Command::Read {
            thread_id: org.into(),
        });
        if allowed {
            assert_eq!(read.unwrap()["draft"], org);
        } else {
            assert_eq!(read.unwrap_err(), "Conversation outside device scope");
        }
        assert_eq!(
            call(Command::Answer {
                thread_id: org.into(),
                decision_id: org.into(),
                answer: "deny".into()
            })
            .is_ok(),
            allowed
        );
        assert_eq!(call(Command::MarkRead { id }).is_ok(), allowed);
    }
    assert_eq!(
        db.query_row(
            "SELECT group_concat(id) FROM notices WHERE unread=1",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "3"
    );
    crate::profile::ProfileRoot(dir.path().into())
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["b"]}}),
        )
        .unwrap();
    assert!(access(
        &mut db,
        &token,
        Command::Read {
            thread_id: "b".into()
        },
        unix_now()
    )
    .is_err());
    assert!(access(
        &mut db,
        &token,
        Command::Read {
            thread_id: "a".into()
        },
        unix_now()
    )
    .is_ok());
}

#[tokio::test]
async fn multi_org_preview_uses_each_allowed_scope_and_hides_other_snapshots() {
    use super::previews::{Payload, Shared};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use tower::ServiceExt;
    let dir = tempdir().unwrap();
    let mut db = model::database(dir.path()).unwrap();
    let token = multi_phone(dir.path(), &mut db);
    let bank = Shared::default();
    let app = super::http::with_assets(
        dir.path().into(),
        "https://phone.test".into(),
        bank.clone(),
        std::sync::Arc::new(|_| None),
        super::Host {
            app: None,
            resume: std::sync::Arc::new(|_| {}),
            answer: None,
        },
    );
    for org in ["a", "b", "c"] {
        let id = bank
            .lock()
            .unwrap()
            .publish(
                org,
                Payload {
                    bytes: org.as_bytes().into(),
                    mime: "text/plain",
                },
                3,
                unix_now(),
            )
            .unwrap();
        let request = Request::builder()
            .uri(format!("/api/preview/{id}"))
            .header(header::HOST, "phone.test")
            .header(header::COOKIE, format!("t2e_phone={token}"))
            .body(Body::empty())
            .unwrap();
        let status = app.clone().oneshot(request).await.unwrap().status();
        assert_eq!(
            status,
            if org == "c" {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::OK
            }
        );
    }
}

#[test]
fn multi_org_reissue_replaces_overlapping_codes_but_keeps_separate_scopes() {
    let (_profile, mut db) = crate::test_support::profile_database();
    let (old, _) = issue(&mut db, "a", true, 1).unwrap();
    let (other, _) = issue(&mut db, "c", false, 1).unwrap();
    let (first, expires) = issue_many(&mut db, &["a".into(), "b".into()], true, 2).unwrap();
    assert_eq!(expires, 302);
    assert!(pair(&mut db, &old, "old", 3).is_err());
    let (second, _) = issue_many(&mut db, &["b".into(), "a".into()], false, 4).unwrap();
    assert!(pair(&mut db, &first, "replaced", 5).is_err());
    assert!(pair(&mut db, &other, "separate", 5).is_ok());
    let token = pair(&mut db, &second, "new", 5).unwrap();
    let identity = access(&mut db, &token, Command::Identity, 6).unwrap();
    assert_eq!(identity["organizations"], json!(["b", "a"]));
    assert_eq!(identity["writable"], false);
}

#[test]
fn numeric_pairing_migrates_old_codes_and_limits_guesses() {
    let profile = tempdir().unwrap();
    let db = rusqlite::Connection::open(profile.path().join("workspace.sqlite3")).unwrap();
    db.execute_batch("CREATE TABLE remote_codes(digest TEXT PRIMARY KEY,org TEXT NOT NULL,writable INTEGER NOT NULL,expires INTEGER NOT NULL)").unwrap();
    drop(db);
    let mut db = model::database(profile.path()).unwrap();
    for _ in 0..16 {
        let (code, _) = issue(&mut db, "shared", false, 10).unwrap();
        assert_eq!(code.len(), 8);
        assert!(code.bytes().all(|b| b.is_ascii_digit()));
        let formatted = format!(" {}-{} ", &code[..4], &code[4..]);
        pair(&mut db, &formatted, "phone", 11).unwrap();
    }
    let (code, _) = issue(&mut db, "shared", false, 10).unwrap();
    let wrong = format!("{:08}", code.parse::<u32>().unwrap() ^ 1);
    for _ in 0..4 {
        assert!(pair(&mut db, &wrong, "phone", 11).is_err());
    }
    assert!(pending_code(&db, 11).unwrap().is_some());
    assert!(pair(&mut db, &wrong, "phone", 12).is_err());
    assert!(pending_code(&db, 12).unwrap().is_none());
    assert!(pair(&mut db, &code, "phone", 13).is_err());
}

#[test]
fn the_tailscale_app_binary_is_asked_to_act_as_a_command() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let fake = dir.path().join("Tailscale");
    std::fs::write(
        &fake,
        "#!/bin/sh\nif [ \"$TAILSCALE_BE_CLI\" = 1 ]; then echo '{\"BackendState\":\"Running\"}'; else echo 'The Tailscale GUI failed to start'; fi\n",
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();

    let state = super::serve::status(fake.as_os_str(), &["status", "--json"]).unwrap();

    assert_eq!(state["BackendState"], "Running");
}

#[test]
fn funnel_ownership_controls_registration_and_teardown() {
    let target = "http://127.0.0.1:9000";
    let mut config = json!({});
    assert_eq!(
        super::serve::funnel_owned(&config, "a.ts.net", target),
        Ok(false)
    );
    config = json!({"TCP":{"443":{"HTTPS":true}},"Web":{"a.ts.net:443":{"Handlers":{"/":{"Proxy":target}}}},"AllowFunnel":{"a.ts.net:443":true}});
    assert_eq!(
        super::serve::funnel_owned(&config, "a.ts.net", target),
        Ok(true)
    );
    assert!(super::serve::funnel_owned(&config, "a.ts.net", "other").is_err());
    config["AllowFunnel"]["a.ts.net:443"] = json!(false);
    assert!(super::serve::funnel_owned(&config, "a.ts.net", target).is_err());
    assert!(super::serve::funnel_owned(
        &json!({"TCP":{"443":{"TCPForward":"other"}}}),
        "a.ts.net",
        target
    )
    .is_err());
}

#[tokio::test]
async fn independent_external_pairing_in_isolation() {
    use super::Action::*;
    let root = tempdir().unwrap();
    let lock = std::sync::Mutex::default();
    let run = |action| {
        super::control_with(
            Some(super::Host {
                answer: None,
                resume: std::sync::Arc::new(|_| {}),
                app: None,
            }),
            &lock,
            root.path().into(),
            action,
            None,
        )
    };
    assert!(run(ExternalRestoreOnLaunch { enabled: true }).is_err());
    let first = run(ExternalEnable).unwrap();
    assert!(first["externalUrl"]
        .as_str()
        .unwrap()
        .starts_with("http://127.0.0.1:"));
    assert_eq!(first["externalRestoreOnLaunch"], false);
    assert_eq!(
        run(Issue {
            organizations: None,
            organization: Some("personal".into()),
            writable: false
        })
        .unwrap()["code"]
            .as_str()
            .unwrap()
            .len(),
        8
    );
    let both = run(Enable).unwrap();
    assert_ne!(both["url"], first["externalUrl"]);
    assert_eq!(run(Disable).unwrap()["externalUrl"], first["externalUrl"]);
    let phone = run(Enable).unwrap();
    assert_eq!(run(ExternalDisable).unwrap()["url"], phone["url"]);
    run(Disable).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn funnel_restore_repair_and_safe_close() {
    use super::Action::*;
    use std::fs;
    let dir = tempdir().unwrap();
    let root = dir.path().join("profile");
    fs::create_dir(&root).unwrap();
    let cli = fake_tailscale(dir.path());
    let lock = std::sync::Mutex::default();
    let run =
        |action| super::control_with(None, &lock, root.clone(), action, Some(cli.as_os_str()));
    let route = dir.path().join("route");
    fs::write(&route, r#"{"TCP":{"443":{"TCPForward":"someone"}}}"#).unwrap();
    assert_eq!(
        run(ExternalEnable).unwrap_err(),
        "Port 443 on Tailscale is already used by another service."
    );
    assert!(serve_log(dir.path()).is_empty());
    fs::remove_file(&route).unwrap();
    let enabled = run(ExternalEnable).unwrap();
    assert_eq!(enabled["externalRestoreOnLaunch"], true);
    assert_eq!(enabled["externalUrl"], "https://local.example.ts.net");
    assert!(serve_log(dir.path())[0].starts_with("funnel --bg --https=443 http://127.0.0.1:"));
    fs::remove_file(&route).unwrap();
    assert!(lock
        .lock()
        .unwrap()
        .external
        .as_ref()
        .unwrap()
        .proxy
        .ensure()
        .unwrap());
    let ours = fs::read_to_string(&route).unwrap();
    fs::write(&route, ours.replace("127.0.0.1", "other")).unwrap();
    run(ExternalDisable).unwrap();
    assert!(route.exists());
    fs::remove_file(&route).unwrap();
    run(ExternalEnable).unwrap();
    lock.lock().unwrap().external.take();
    fs::remove_file(&route).unwrap();
    fs::write(dir.path().join("down"), "").unwrap();
    assert!(!super::external::restore_once(&root, &lock, cli.as_os_str()).unwrap());
    assert!(run(Status).unwrap()["externalRestoreError"].is_string());
    fs::remove_file(dir.path().join("down")).unwrap();
    assert!(super::external::restore_once(&root, &lock, cli.as_os_str()).unwrap());
    assert!(run(Status).unwrap()["externalRestoreError"].is_null());
    run(ExternalDisable).unwrap();
    assert_eq!(
        serve_log(dir.path()).last().unwrap(),
        "funnel --https=443 off"
    );
}
