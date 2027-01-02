use serde_json::json;
use std::{fs, os::unix::net::UnixStream, path::PathBuf, time::Duration};
use t2e_chrome_host::{
    exchange, issue, now, open_in_group_with, random_string, read_frame, revoke, serve_one, status,
    valid_profile_directory, write_frame,
};

const PATIENCE: Duration = Duration::from_secs(30);
const NO_WAIT: Duration = Duration::ZERO;

fn nothing_was_sent_to(peer: &mut UnixStream) -> bool {
    peer.set_nonblocking(true).unwrap();
    let quiet = read_frame(peer).is_err();
    peer.set_nonblocking(false).unwrap();
    quiet
}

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
        peer.set_read_timeout(Some(PATIENCE)).unwrap();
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
    assert!(open_url(&profile.0, "mint", None, "file:///etc/passwd", NO_WAIT).is_err());
    assert!(open_url(
        &profile.0,
        "unrelated",
        None,
        "https://example.invalid",
        NO_WAIT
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
                PATIENCE,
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
    assert!(nothing_was_sent_to(&mut other));
    profile.pair("mint", "second");
    assert!(
        open_url(&profile.0, "mint", None, "https://example.invalid", NO_WAIT)
            .unwrap_err()
            .contains("Choose")
    );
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
        NO_WAIT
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
        NO_WAIT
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
fn stale_socket_cannot_intercept_a_plain_link() {
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let token = root.pair("mint", "Profile 12");
    let (_peer, server) = root.subscribe(&token);
    server.shutdown(std::net::Shutdown::Write).unwrap();
    assert_plain_launch(&root);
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
        |profile, url| {
            assert_eq!(profile, "Profile 12");
            assert!(wake_number(url).is_some(), "{url}");
            Ok(())
        },
    )
    .unwrap_err()
}

fn wake_number(url: &str) -> Option<String> {
    let (page, number) = url.split_once("#t2e-wake-")?;
    let valid = page.starts_with("data:text/html,")
        && number.len() == 32
        && number.bytes().all(|b| b.is_ascii_hexdigit());
    valid.then(|| number.to_owned())
}

fn hello(root: &TestProfile, token: &str) -> (serde_json::Value, UnixStream) {
    let (mut client, server) = UnixStream::pair().unwrap();
    write_frame(
        &mut client,
        &json!({"protocol":1,"action":"listenOpen","token":token,"control":1}),
    )
    .unwrap();
    serve_one(&root.0, server).unwrap();
    (read_frame(&mut client).unwrap(), client)
}

#[test]
fn f07_06_a_wake_marks_one_tab_and_only_that_profile_learns_its_number_once() {
    let root = TestProfile(std::env::temp_dir().join(random_string(16).unwrap()));
    let mint = root.pair("mint", "Profile 4");
    let rose = root.pair("rose", "Profile 5");
    let (marks, marked) = std::sync::mpsc::channel();
    let path = root.0.clone();
    let waking = std::thread::spawn(move || {
        t2e_chrome_host::session_with(
            &path,
            "mint",
            None,
            ("talk", "Talk"),
            PATIENCE,
            |profile, url| {
                marks.send((profile.to_owned(), url.to_owned())).unwrap();
                Ok(())
            },
        )
        .map(|_| ())
    });
    let (profile, url) = marked.recv_timeout(PATIENCE).unwrap();
    assert_eq!(profile, "Profile 4");
    let number = wake_number(&url).expect("a wake carries one marker URL");
    let (other, _rose) = hello(&root, &rose);
    assert!(other.get("wake").is_none());
    let (first, _mint) = hello(&root, &mint);
    assert_eq!(first["wake"], json!([number]));
    waking.join().unwrap().unwrap();
    let (again, _again) = hello(&root, &mint);
    assert!(again.get("wake").is_none());
}

#[test]
fn groups_never_launch_directly_even_when_the_socket_breaks() {
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let token = root.pair("mint", "Profile 12");
    assert_eq!(
        group_error(&root),
        "The task tab did not open because the Chrome extension is disconnected. Check the profile and extension connection."
    );
    let (_peer, server) = root.subscribe(&token);
    server.shutdown(std::net::Shutdown::Write).unwrap();
    assert_eq!(
        group_error(&root),
        "The task tab did not open because the Chrome extension is disconnected. Check the profile and extension connection."
    );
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
fn a_sent_group_is_not_reopened_when_confirmation_times_out() {
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let (mut peer, _) = root.subscribe(&root.pair("mint", "Default"));
    let error = open_in_group_with(
        &root.0,
        "mint",
        None,
        "https://example.invalid",
        Some((&"b".repeat(64), "Review")),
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
                    PATIENCE,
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

#[test]
fn plain_link_bypasses_even_a_live_or_unresponsive_extension() {
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let (mut peer, _) = root.subscribe(&root.pair("mint", "Profile 12"));
    assert_plain_launch(&root);
    assert!(nothing_was_sent_to(&mut peer));
    revoke(&root.0, "mint", "Profile 12").unwrap();
}

#[test]
fn group_wakes_profile_with_only_a_wake_marker_and_waits_for_the_matching_listener() {
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let token = root.pair("mint", "Profile 12");
    let (mut unrelated, _) = root.subscribe(&root.pair("rose", "Default"));
    std::thread::scope(|scope| {
        let (tx, rx) = std::sync::mpsc::channel();
        let response = scope.spawn(|| {
            open_in_group_with(
                &root.0,
                "mint",
                None,
                "https://example.invalid/task",
                Some((&"c".repeat(64), "Review")),
                PATIENCE,
                move |profile, url| {
                    assert_eq!(profile, "Profile 12");
                    assert!(wake_number(url).is_some(), "{url}");
                    tx.send(()).unwrap();
                    Ok(())
                },
            )
        });
        rx.recv_timeout(PATIENCE).unwrap();
        let (mut peer, _) = root.subscribe(&token);
        peer.set_read_timeout(Some(PATIENCE)).unwrap();
        let req = read_frame(&mut peer).unwrap();
        assert_eq!(req["url"], "https://example.invalid/task");
        assert_eq!(req["group"]["title"], "Review");
        let (mut cli, serv) = UnixStream::pair().unwrap();
        write_frame(&mut cli,&json!({"protocol":1,"action":"ackOpen","token":token,"request":req["request"],"opened":true})).unwrap();
        serve_one(&root.0, serv).unwrap();
        assert_eq!(read_frame(&mut cli).unwrap()["ok"], true);
        response.join().unwrap().unwrap();
    });
    assert!(nothing_was_sent_to(&mut unrelated));
    revoke(&root.0, "mint", "Profile 12").unwrap();
    revoke(&root.0, "rose", "Default").unwrap();
}

#[test]
fn link_selection_survives_legacy_state_and_never_substitutes_another_account() {
    use t2e_chrome_host::{link_settings, open_links_with, set_link_default};
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let first = root.pair("mint", "Default");
    root.pair("rose", "Profile 2");
    let file = root.0.join("chrome/pairings.json");
    let mut legacy: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    legacy.as_object_mut().unwrap().remove("links");
    std::fs::write(&file, legacy.to_string()).unwrap();
    let urls = [
        "https://EXAMPLE.invalid".to_owned(),
        "https://example.invalid/".to_owned(),
    ];
    let open = |org: Option<&str>| {
        open_links_with(&root.0, org, None, &urls, |_, _, targets| {
            assert_eq!(targets, ["https://example.invalid/"]);
            Ok(())
        })
    };
    assert!(open_links_with(&root.0, None, None, &urls, |_, _, _| Err("failed".into())).is_err());
    assert!(open(None).unwrap()["notice"].is_string());
    assert_eq!(open(None).unwrap()["notice"], serde_json::Value::Null);
    assert_eq!(open(None).unwrap()["org"], "mint");
    assert!(open(Some("missing")).is_err());
    set_link_default(&root.0, "global", "rose", "Profile 2").unwrap();
    assert_eq!(open(None).unwrap()["org"], "rose");
    assert_eq!(open(Some("mint")).unwrap()["org"], "mint");
    root.pair("mint", "Profile 3");
    assert!(open(Some("mint")).unwrap_err().contains("Choose"));
    set_link_default(&root.0, "organization", "mint", "Default").unwrap();
    assert_eq!(open(Some("mint")).unwrap()["profileId"], "Default");
    exchange(
        &root.0,
        json!({"protocol":1,"action":"pause","token":first}),
        now(),
    )
    .unwrap();
    assert!(open(Some("mint")).unwrap_err().contains("paused"));
    assert!(set_link_default(&root.0, "global", "mint", "Default").is_err());
    revoke(&root.0, "rose", "Profile 2").unwrap();
    assert!(open(None).is_err());
    assert!(!link_settings(&root.0)
        .unwrap()
        .to_string()
        .contains("digest"));
    set_link_default(&root.0, "global", "mint", "Profile 3").unwrap();
    assert_eq!(open(None).unwrap()["profileId"], "Profile 3");
}

#[test]
fn a_profile_id_that_was_never_paired_is_named_as_unknown_with_the_paired_ids() {
    use t2e_chrome_host::{open_links_with, set_link_default};
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    root.pair("mint", "Default");
    root.pair("mint", "Profile 3");
    let urls = ["https://example.invalid/".to_owned()];
    let open = |org: &str, profile: Option<&str>| {
        open_links_with(&root.0, Some(org), profile, &urls, |_, _, _| Ok(()))
    };
    assert_eq!(
        open("mint", Some("weekend")).unwrap_err(),
        "No Chrome profile with that ID is paired in this organization (paired profile IDs: Default, Profile 3)."
    );
    assert_eq!(
        open("rose", Some("weekend")).unwrap_err(),
        "Pair a Chrome profile in this organization first"
    );
    assert_eq!(
        open("mint", Some("Profile 3")).unwrap()["profileId"],
        "Profile 3"
    );
    set_link_default(&root.0, "organization", "mint", "Profile 3").unwrap();
    revoke(&root.0, "mint", "Profile 3").unwrap();
    assert_eq!(
        open("mint", None).unwrap_err(),
        "Selected Chrome profile was disconnected"
    );
    revoke(&root.0, "mint", "Default").unwrap();
}

#[test]
fn batch_validates_before_launch_and_skips_paused_automatic_profiles() {
    use t2e_chrome_host::open_links_with;
    let root = TestProfile(std::env::temp_dir().join(random_string(8).unwrap()));
    let token = root.pair("mint", "Default");
    root.pair("rose", "Profile 2");
    exchange(
        &root.0,
        json!({"protocol":1,"action":"pause","token":token}),
        now(),
    )
    .unwrap();
    for urls in [
        vec![],
        vec!["https://example.invalid".into(); 11],
        vec![
            "https://example.invalid".into(),
            "javascript:alert(1)".into(),
        ],
    ] {
        assert!(open_links_with(&root.0, None, None, &urls, |_, _, _| panic!()).is_err());
    }
    let ten: Vec<_> = (0..10)
        .map(|i| format!("http://example.invalid/{i}"))
        .collect();
    open_links_with(&root.0, None, None, &ten, |org, profile, targets| {
        assert_eq!((org, profile), ("rose", "Profile 2"));
        assert_eq!(targets, ten);
        Ok(())
    })
    .unwrap();
}

struct Extension {
    stream: UnixStream,
    token: String,
}
fn extension(root: &TestProfile, org: &str, control: bool) -> Extension {
    let code = issue(&root.0, org, "work", now()).unwrap();
    let pair = json!({"protocol":1,"action":"pair","code":code});
    let token = exchange(&root.0, pair, now()).unwrap()["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let stream = listen(root, &token, control);
    Extension { stream, token }
}
fn listen(root: &TestProfile, token: &str, control: bool) -> UnixStream {
    let (mut client, server) = UnixStream::pair().unwrap();
    let mut hello = json!({"protocol":1,"action":"listenOpen","token":token});
    if control {
        hello["control"] = json!(1);
    }
    write_frame(&mut client, &hello).unwrap();
    serve_one(&root.0, server).unwrap();
    let reply = read_frame(&mut client).unwrap();
    assert_eq!(reply["listening"], true);
    assert_eq!(reply["control"].is_u64(), control);
    client
}
fn reach(root: &TestProfile, org: &str, sid: &str) -> Result<t2e_chrome_host::Session, String> {
    reach_within(root, org, sid, PATIENCE)
}
fn reach_within(
    root: &TestProfile,
    org: &str,
    sid: &str,
    wait: Duration,
) -> Result<t2e_chrome_host::Session, String> {
    t2e_chrome_host::session_with(&root.0, org, None, (sid, "Talk"), wait, |_, _| Ok(()))
}

#[test]
fn f07_07_an_older_extension_still_opens_tabs_and_is_told_to_refresh_for_control() {
    let root = TestProfile(std::env::temp_dir().join(random_string(16).unwrap()));
    let mut old = extension(&root, "mint", false);
    let Err(reason) = reach(&root, "mint", "one") else {
        panic!("an old extension was used for control");
    };
    assert!(reason.contains("chrome://extensions"), "{reason}");
    let path = root.0.clone();
    let opening = std::thread::spawn(move || {
        open_in_group_with(
            &path,
            "mint",
            None,
            "https://example.invalid/",
            Some((&"a".repeat(64), "Talk")),
            PATIENCE,
            |_, _| Ok(()),
        )
    });
    let event = read_frame(&mut old.stream).unwrap();
    assert_eq!(event["type"], "openUrl");
    let (mut client, server) = UnixStream::pair().unwrap();
    write_frame(&mut client, &json!({"protocol":1,"action":"ackOpen","token":old.token,"request":event["request"],"opened":true})).unwrap();
    serve_one(&root.0, server).unwrap();
    opening.join().unwrap().unwrap();
    drop(old.stream);
    listen(&root, &old.token, true);
}

#[test]
fn f07_07_a_request_is_answered_once_and_a_lost_connection_is_never_resent() {
    let root = TestProfile(std::env::temp_dir().join(random_string(16).unwrap()));
    let mut paired = extension(&root, "mint", true);
    assert!(reach(&root, "rose", "one").is_err());
    let session = reach(&root, "mint", "one").unwrap();
    assert_eq!(session.profile(), "work");
    let asking = session.clone();
    let status = std::thread::spawn(move || asking.request("status"));
    let request = read_frame(&mut paired.stream).unwrap();
    assert_eq!(
        (&request["kind"], &request["sid"], &request["title"]),
        (&json!("status"), &json!("one"), &json!("Talk"))
    );
    let body =
        json!({"type":"result","id":request["id"],"value":{"text":"가".repeat(3)}}).to_string();
    let (start, end) = body.split_at(body.find("text").unwrap());
    for (index, data) in [(1, end), (0, start)] {
        let part = json!({"type":"chunk","id":"p","index":index,"total":2,"data":data});
        write_frame(&mut paired.stream, &part).unwrap();
    }
    assert_eq!(status.join().unwrap().unwrap()["text"], "가가가");
    let asking = session.clone();
    let lost = std::thread::spawn(move || asking.request("closeGroup"));
    read_frame(&mut paired.stream).unwrap();
    drop(paired.stream);
    assert!(lost.join().unwrap().unwrap_err().contains("Do not retry"));
    let Err(reason) = reach_within(&root, "mint", "one", NO_WAIT) else {
        panic!("a closed connection was reused");
    };
    assert!(!reason.contains("refresh"), "{reason}");
    let mut again = listen(&root, &paired.token, true);
    let next = reach(&root, "mint", "one").unwrap();
    let asking = std::thread::spawn(move || next.request("status"));
    let first_frame = read_frame(&mut again).unwrap();
    assert_eq!(first_frame["kind"], "status", "nothing is replayed");
    drop(again);
    assert!(asking.join().unwrap().is_err());
}

#[test]
fn f07_07_the_private_relay_refuses_web_pages_other_paths_and_paused_profiles() {
    use std::io::{Read, Write};
    let root = TestProfile(std::env::temp_dir().join(random_string(16).unwrap()));
    let paired = extension(&root, "mint", true);
    let session = reach(&root, "mint", "one").unwrap();
    let url = session.endpoint().unwrap();
    assert_eq!(session.endpoint().unwrap(), url);
    assert_ne!(
        reach(&root, "mint", "two").unwrap().endpoint().unwrap(),
        url
    );
    let address = url.strip_prefix("ws://").unwrap();
    let (host, path) = address.split_once('/').unwrap();
    for (path, origin) in [
        ("/devtools/browser/guess".to_owned(), ""),
        (format!("/{path}"), "Origin: https://example.invalid\r\n"),
    ] {
        let answer_once_the_relay_has_finished_the_previous_connection = || {
            for _ in 0..10_000 {
                let mut socket = std::net::TcpStream::connect(host).unwrap();
                socket.set_read_timeout(Some(PATIENCE)).unwrap();
                let sent = write!(socket, "GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n{origin}\r\n");
                let mut reply = [0; 12];
                if sent.is_ok() && socket.read_exact(&mut reply).is_ok() {
                    return reply;
                }
            }
            panic!("the relay never answered {path}");
        };
        assert_eq!(
            &answer_once_the_relay_has_finished_the_previous_connection(),
            b"HTTP/1.1 403"
        );
    }
    let pause = json!({"protocol":1,"action":"pause","token":paired.token});
    exchange(&root.0, pause, now()).unwrap();
    assert!(session.request("status").is_err());
    assert!(reach(&root, "mint", "one").is_err_and(|e| e.contains("paused")));
}
