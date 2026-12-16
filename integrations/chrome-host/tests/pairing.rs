use serde_json::json;
use std::{fs, os::unix::net::UnixStream, path::PathBuf, time::Duration};
use t2e_chrome_host::{
    exchange, issue, now, open_in_group_with, random_string, read_frame, revoke, serve_one, status,
    valid_profile_directory, write_frame,
};

struct TestProfile(PathBuf);
impl Drop for TestProfile {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn app_code_is_single_use_expires_and_retains_only_the_chosen_site_origin() {
    let root = TestProfile(std::env::temp_dir().join(random_string(16).unwrap()));
    let code = issue(&root.0, "mint", "guest", 1).unwrap();
    assert!(exchange(
        &root.0,
        json!({"protocol":1,"action":"pair","code":code}),
        302
    )
    .is_err());
    let code = issue(&root.0, "mint", "guest", 400).unwrap();
    let pair = json!({"protocol":1,"action":"pair","code":code});
    assert!(exchange(
        &root.0,
        json!({"protocol":7,"action":"pair","code":code}),
        401
    )
    .is_err());
    let token = exchange(&root.0, pair.clone(), 402).unwrap()["token"].clone();
    assert!(exchange(&root.0, pair, 403).is_err());
    assert_eq!(status(&root.0, "mint", "guest", 404).unwrap(), "paired");
    assert_eq!(
        status(&root.0, "rose", "guest", 404).unwrap(),
        "disconnected"
    );
    let send = |action, origin| {
        exchange(
            &root.0,
            json!({"protocol":1,"action":action,"token":token,"origin":origin}),
            405,
        )
    };
    assert!(send("shareTab", "https://example.invalid/private").is_err());
    assert_eq!(
        send("shareTab", "https://example.invalid").unwrap()["origin"],
        "https://example.invalid"
    );
    send("pause", "").unwrap();
    assert!(send("shareTab", "https://example.invalid").is_err());
    send("resume", "").unwrap();
    let replacement = issue(&root.0, "mint", "guest", 406).unwrap();
    exchange(
        &root.0,
        json!({"protocol":1,"action":"pair","code":replacement}),
        407,
    )
    .unwrap();
    assert!(send("shareTab", "https://example.invalid").is_err());
    revoke(&root.0, "mint", "guest").unwrap();
    assert_eq!(
        status(&root.0, "mint", "guest", 408).unwrap(),
        "disconnected"
    );
    let state = fs::read_to_string(root.0.join("chrome/pairings.json")).unwrap();
    assert!(!state.contains(token.as_str().unwrap()));
}

#[test]
fn native_manifests_and_domain_sockets_isolate_a_second_host() {
    use std::{io::Cursor, path::Path};
    use t2e_chrome_host::{
        identity, now, read_frame, register, relay, start_listener, write_frame,
    };
    let base = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let first = base.0.join("a");
    let second = base.0.join("b");
    start_listener(&first).unwrap();
    start_listener(&second).unwrap();
    let existing = issue(&second, "second", "test", now()).unwrap();
    let other = json!({"protocol":1,"action":"pair","code":existing});
    exchange(&second, other, now()).unwrap();
    let registry = base.0.join("registry");
    fs::create_dir_all(&registry).unwrap();
    fs::write(registry.join("other.host.json"), "fixture").unwrap();
    register(&registry, Path::new("/example/T2E")).unwrap();
    let id = identity();
    let origin = format!("chrome-extension://{}/", id.extension_id);
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(registry.join(format!("{}.json", id.host))).unwrap())
            .unwrap();
    assert_eq!(manifest["allowed_origins"], json!([origin]));
    assert_eq!(
        fs::read_to_string(registry.join("other.host.json")).unwrap(),
        "fixture"
    );
    let code = issue(&first, "one", "guest", now()).unwrap();
    let mut frame = vec![];
    write_frame(
        &mut frame,
        &json!({"protocol":1,"action":"pair","code":code}),
    )
    .unwrap();
    assert!(relay(
        &first,
        "chrome-extension://other/",
        &mut Cursor::new(&frame)
    )
    .is_err());
    assert_eq!(
        relay(&second, &origin, &mut Cursor::new(&frame)).unwrap()["ok"],
        false
    );
    let token = relay(&first, &origin, &mut Cursor::new(&frame)).unwrap()["token"].clone();
    frame.clear();
    write_frame(
        &mut frame,
        &json!({"protocol":1,"action":"shareTab","token":token,"origin":"http://localhost"}),
    )
    .unwrap();
    assert_eq!(
        relay(&first, &origin, &mut Cursor::new(&frame)).unwrap()["ok"],
        true
    );
    assert_eq!(
        t2e_chrome_host::last_origin(&first, "one", "guest")
            .unwrap()
            .as_deref(),
        Some("http://localhost")
    );
    assert!(t2e_chrome_host::last_origin(&second, "second", "test")
        .unwrap()
        .is_none());
    revoke(&first, "one", "guest").unwrap();
    assert_eq!(
        relay(&first, &origin, &mut Cursor::new(&frame)).unwrap()["ok"],
        false
    );
    assert_eq!(status(&second, "second", "test", now()).unwrap(), "paired");
    assert!(read_frame(&mut Cursor::new(u32::MAX.to_ne_bytes())).is_err());
}

#[test]
fn two_javascript_profiles_use_the_pinned_kit_against_authoritative_native_hosts() {
    use std::{
        path::Path,
        process::{Command, Stdio},
    };
    use t2e_chrome_host::{last_origin, now, read_frame, wire_error, write_frame};
    let base = TestProfile(std::env::temp_dir().join(random_string(12).unwrap()));
    let a = base.0.join("a");
    let b = base.0.join("b");
    let code_a = issue(&a, "mint", "mint-profile", now()).unwrap();
    let code_b = issue(&b, "rose", "rose-profile", now()).unwrap();
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/kit/profile-contract.mjs");
    let mut child = Command::new("node")
        .arg(script)
        .arg(code_a)
        .arg(code_b)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut requests = child.stdout.take().unwrap();
    let mut responses = child.stdin.take().unwrap();
    while let Ok(frame) = read_frame(&mut requests) {
        let root = match frame["instance"].as_str() {
            Some("a") => &a,
            Some("b") => &b,
            _ => panic!("Unexpected host"),
        };
        let result = exchange(root, frame["request"].clone(), now())
            .unwrap_or_else(|error| wire_error(&error));
        write_frame(&mut responses, &result).unwrap();
    }
    drop(responses);
    assert!(child.wait().unwrap().success());
    assert_eq!(
        status(&a, "mint", "mint-profile", now()).unwrap(),
        "disconnected"
    );
    assert_eq!(status(&b, "rose", "rose-profile", now()).unwrap(), "paired");
    assert_eq!(
        last_origin(&b, "rose", "rose-profile").unwrap().as_deref(),
        Some("https://rose.invalid")
    );
}

impl TestProfile {
    fn pair(&self, org: &str, name: &str) -> String {
        let code = issue(&self.0, org, name, now()).unwrap();
        exchange(
            &self.0,
            json!({"protocol":1,"action":"pair","code":code}),
            now(),
        )
        .unwrap()["token"]
            .as_str()
            .unwrap()
            .to_owned()
    }
    fn subscribe(&self, token: &str) -> (UnixStream, UnixStream) {
        let (mut peer, server) = UnixStream::pair().unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        write_frame(
            &mut peer,
            &json!({"protocol":1,"action":"listenOpen","token":token}),
        )
        .unwrap();
        serve_one(&self.0, server.try_clone().unwrap()).unwrap();
        assert_eq!(read_frame(&mut peer).unwrap()["ok"], true);
        (peer, server)
    }
}

#[test]
fn explicit_open_reaches_only_the_paired_organization_and_requires_extension_acknowledgement() {
    use t2e_chrome_host::{open_in_group, open_url};
    let profile = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let mint = profile.pair("mint", "guest");
    let rose = profile.pair("rose", "guest");
    let (mut first, _) = profile.subscribe(&mint);
    let (mut other, _) = profile.subscribe(&rose);
    assert!(open_url(
        &profile.0,
        "mint",
        None,
        "file:///etc/passwd",
        Duration::from_millis(60)
    )
    .is_err());
    assert!(open_url(
        &profile.0,
        "unrelated",
        None,
        "https://example.invalid",
        Duration::from_millis(60)
    )
    .is_err());
    let mut grant = String::new();
    let receiver = std::thread::scope(|scope| {
        let response = scope.spawn(|| {
            open_in_group(
                &profile.0,
                "mint",
                None,
                "https://example.invalid/docs?view=1",
                Some((&"a".repeat(64), "Weekly report")),
                Duration::from_secs(2),
            )
        });
        let request = read_frame(&mut first).unwrap();
        grant = request["request"].as_str().unwrap().to_owned();
        assert_eq!(request["url"], "https://example.invalid/docs?view=1");
        assert_eq!(
            request["group"],
            json!({"key":"a".repeat(64),"title":"Weekly report"})
        );
        let ack = |token: &str| {
            let (mut cli, serv) = UnixStream::pair().unwrap();
            write_frame(&mut cli,&json!({"protocol":1,"action":"ackOpen","token":token,"request":request["request"],"opened":true})).unwrap();
            serve_one(&profile.0, serv).unwrap();
            read_frame(&mut cli).unwrap()
        };
        assert_eq!(ack(&rose)["ok"], false);
        assert_eq!(ack(&mint)["ok"], true);
        response.join().unwrap()
    });
    receiver.unwrap();
    let share = |token: &str, step: &str, time: u64| {
        exchange(
            &profile.0,
            json!({"protocol":1,"action":"shareReview","token":token,"grant":grant,"step":step,"state":"dispatched"}),
            time,
        )
    };
    assert!(share(&rose, "publish", now()).is_err());
    assert!(share(&mint, "other", now()).is_err());
    assert!(share(&mint, "publish", now() + 601).is_err());
    assert!(share(&mint, "publish", now()).is_ok());
    assert!(share(&mint, "publish", now()).is_err());
    assert!(
        t2e_chrome_host::review_receipts(&profile.0, "rose", &"a".repeat(64), now())
            .unwrap()
            .is_empty()
    );
    let entries =
        t2e_chrome_host::review_receipts(&profile.0, "mint", &"a".repeat(64), now()).unwrap();
    assert_eq!(entries[0]["origin"], "https://example.invalid");
    assert_eq!(entries[0]["step"], "publish");
    assert!(entries[0].get("token").is_none() && entries[0].get("grant").is_none());
    other
        .set_read_timeout(Some(Duration::from_millis(20)))
        .unwrap();
    assert!(read_frame(&mut other).is_err());
    profile.pair("mint", "second");
    assert!(open_url(
        &profile.0,
        "mint",
        None,
        "https://example.invalid",
        Duration::from_millis(25)
    )
    .unwrap_err()
    .contains("Choose"));
    exchange(
        &profile.0,
        json!({"protocol":1,"action":"pause","token":mint}),
        now(),
    )
    .unwrap();
    assert!(open_url(
        &profile.0,
        "mint",
        Some("guest"),
        "https://example.invalid",
        Duration::from_millis(25)
    )
    .unwrap_err()
    .contains("paused"));
    assert_eq!(read_frame(&mut first).unwrap()["code"], "paused");
    revoke(&profile.0, "rose", "guest").unwrap();
    assert_eq!(read_frame(&mut other).unwrap()["code"], "revoked");
    revoke(&profile.0, "mint", "guest").unwrap();
    assert!(open_url(
        &profile.0,
        "mint",
        Some("guest"),
        "https://example.invalid",
        Duration::from_millis(25)
    )
    .is_err());
}

#[test]
fn a_reviewed_billing_grant_receives_one_amount_in_the_selected_profile_only() {
    use t2e_chrome_host::billing::{arm, take};
    let root = TestProfile(std::env::temp_dir().join(random_string(16).unwrap()));
    let code = issue(&root.0, "org", "one", 1).unwrap();
    let token = exchange(
        &root.0,
        json!({"action":"pair","protocol":1,"code":code}),
        2,
    )
    .unwrap()["token"]
        .clone();
    let send = |time| {
        exchange(
            &root.0,
            json!({"action":"billingSelection","protocol":1,"token":token,"amount":{"service":"OpenAI","value":"12.31","unit":"USD"}}),
            time,
        )
    };
    assert!(send(5).is_err());
    arm(&root.0, "org", "one", 6).unwrap();
    assert!(arm(&root.0, "other", "one", 7).is_err());
    assert!(send(400).is_err());
    arm(&root.0, "org", "one", 401).unwrap();
    send(402).unwrap();
    assert!(send(403).is_err());
    let got = take(&root.0, "org", "one", 404).unwrap().unwrap();
    assert_eq!(got.value, "12.31");
    assert!(take(&root.0, "org", "one", 405).unwrap().is_none());
}

#[test]
fn only_standard_chrome_profile_directory_names_are_launchable() {
    for name in ["Default", "Profile 1", "Profile 12"] {
        assert!(valid_profile_directory(name), "{name:?}");
    }
    for name in [
        "",
        "guest",
        "../Default",
        "Default\0",
        "Profile ",
        "Profile 3a",
        "Profile １",
        "Profile 2/..",
    ] {
        assert!(!valid_profile_directory(name), "{name:?}");
    }
}

#[test]
fn plain_links_launch_the_selected_profile_once_without_a_live_socket() {
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    root.pair("mint", "Default");
    root.pair("mint", "Profile 12");
    assert_plain_launch(&root);
}

#[test]
fn failed_send_removes_the_stale_socket_and_launches_the_profile_once() {
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let token = root.pair("mint", "Profile 12");
    let (_peer, server) = root.subscribe(&token);
    server.shutdown(std::net::Shutdown::Write).unwrap();
    assert_plain_launch(&root);
    assert_eq!(
        group_error(&root),
        "Open or resume the paired Chrome profile, then try again"
    );
}

fn assert_plain_launch(root: &TestProfile) {
    let mut launches = Vec::new();
    open_in_group_with(
        &root.0,
        "mint",
        Some("Profile 12"),
        "https://EXAMPLE.invalid/a b?q=1",
        None,
        Duration::ZERO,
        |profile, url| {
            launches.push((profile.to_owned(), url.to_owned()));
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(
        launches,
        [(
            "Profile 12".to_owned(),
            "https://example.invalid/a%20b?q=1".to_owned()
        )]
    );
}

fn group_error(root: &TestProfile) -> String {
    open_in_group_with(
        &root.0,
        "mint",
        Some("Profile 12"),
        "https://example.invalid",
        Some((&"a".repeat(64), "Weekly report")),
        Duration::ZERO,
        |_, _| panic!("A group needs the extension"),
    )
    .unwrap_err()
}

#[test]
fn groups_never_launch_directly_even_when_the_socket_breaks() {
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let token = root.pair("mint", "Profile 12");
    assert_eq!(
        group_error(&root),
        "Open or resume the paired Chrome profile, then try again"
    );
    let (_peer, server) = root.subscribe(&token);
    server.shutdown(std::net::Shutdown::Write).unwrap();
    assert_eq!(group_error(&root), "Browser connection closed");
}

#[test]
fn inactive_or_unpaired_profiles_never_launch() {
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let token = root.pair("mint", "Default");
    let open = |org| {
        open_in_group_with(
            &root.0,
            org,
            None,
            "https://example.invalid",
            None,
            Duration::ZERO,
            |_, _| panic!("An active pairing is required"),
        )
        .unwrap_err()
    };
    let unpaired = "Pair a Chrome profile in this organization first";
    assert_eq!(open("rose"), unpaired);
    exchange(
        &root.0,
        json!({"protocol":1,"action":"pause","token":token}),
        now(),
    )
    .unwrap();
    assert_eq!(open("mint"), "Selected Chrome profile is paused");
    revoke(&root.0, "mint", "Default").unwrap();
    assert_eq!(open("mint"), unpaired);
}

#[test]
fn a_sent_link_is_not_reopened_when_confirmation_times_out() {
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let (mut peer, _) = root.subscribe(&root.pair("mint", "Default"));
    let error = open_in_group_with(
        &root.0,
        "mint",
        None,
        "https://example.invalid",
        None,
        Duration::ZERO,
        |_, _| panic!("A delivered tab request must not be repeated"),
    )
    .unwrap_err();
    assert!(error.contains("did not confirm"));
    assert_eq!(read_frame(&mut peer).unwrap()["type"], "openUrl");
    revoke(&root.0, "mint", "Default").unwrap();
}

#[test]
fn grouped_tab_rejections_distinguish_missing_permission_from_other_declines() {
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let token = root.pair("mint", "Default");
    let (mut peer, _) = root.subscribe(&token);
    let declined = "The paired browser declined this tab";
    for (reason, expected) in [
        (None, declined),
        (Some("unknown"), declined),
        (
            Some("tab_groups_permission_required"),
            "Enable conversation tab groups in the T2E Chrome extension popup, then try again.",
        ),
    ] {
        let error = std::thread::scope(|scope| {
            let response = scope.spawn(|| {
                t2e_chrome_host::open_in_group(
                    &root.0,
                    "mint",
                    None,
                    "https://example.invalid",
                    Some((&"b".repeat(64), "Review")),
                    Duration::from_secs(2),
                )
            });
            let request = read_frame(&mut peer).unwrap();
            let mut ack = json!({"protocol":1,"action":"ackOpen","token":token,"request":request["request"],"opened":false});
            if let Some(code) = reason {
                ack["reason"] = json!(code);
            }
            let (mut client, server) = UnixStream::pair().unwrap();
            write_frame(&mut client, &ack).unwrap();
            serve_one(&root.0, server).unwrap();
            assert_eq!(read_frame(&mut client).unwrap()["ok"], true);
            response.join().unwrap().unwrap_err()
        });
        assert_eq!(error, expected);
    }
    revoke(&root.0, "mint", "Default").unwrap();
}
