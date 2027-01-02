use super::*;

#[test]
fn launch_activates_by_default_and_registers_post_launch_refs() {
    for activate in [None, Some(false)] {
        let mut state = state();
        let mut args = json!({"action":"launch","app":"Fixture"});
        if let Some(activate) = activate {
            args["activate"] = json!(activate);
        }
        let calls = Cell::new(0);
        let value = execute(&args, false, &mut state, &|argv| {
            calls.set(calls.get() + 1);
            if argv[0] == "launch" {
                assert_eq!(
                    argv.iter().any(|arg| arg == "--activate"),
                    activate != Some(false)
                );
                assert!(argv.ends_with(&["--".into(), "Fixture".into()]));
                return json!({"ok":true,"data":{"app":test_app(),"window":{"id":"w-7"}}});
            }
            assert_eq!(argv[0], "snapshot");
            assert!(argv.iter().any(|arg| arg.contains("w-7")));
            snapshot(NEW)
        })
        .unwrap();
        assert_eq!(calls.get(), 2);
        assert_eq!(value["actionExecuted"], true);
        let post = &value["postObservation"];
        assert_eq!(post["ok"], true);
        assert_eq!(post["snapshotId"], NEW);
        assert_eq!(post["refCount"], 1);
        assert_eq!(post["surface"], "window");
        assert_eq!(post["mode"], "skeleton");
        assert!(post.get("snapshot_id").is_none());
        assert!(post.get("ref_count").is_none());
        assert!(post["tree"].is_object());
        assert!(!require_ref(&state, OLD));
        assert!(require_ref(&state, NEW));
    }
}

#[test]
fn launch_reports_apps_that_started_when_the_requested_app_handed_off() {
    let soon = NOW + 5;
    let apps = json!({"ok":true,"data":{"apps":[
        {"name":"Older","bundle_id":"example.older","presentation":"foreground","process_instance":format!("macos-proc-v1:{}:1", NOW - 2)},
        {"name":"Toolbar","bundle_id":"example.toolbar","presentation":"background","process_instance":format!("macos-proc-v1:{soon}:2")},
        {"name":"Passwords","bundle_id":"com.apple.Passwords","presentation":"foreground","process_instance":format!("macos-proc-v1:{soon}:3")},
    ]}});
    let failed = json!({"ok":false,"error":{"code":"ACTION_FAILED","message":"Launcher exited"}});
    let mut state = state();
    let value = execute(
        &json!({"action":"launch","app":"Fixture"}),
        false,
        &mut state,
        &|argv| {
            if argv[0] == "launch" {
                failed.clone()
            } else {
                assert_eq!(argv[0], "list-apps");
                apps.clone()
            }
        },
    )
    .unwrap();
    assert_eq!(value["ok"], false);
    assert_eq!(value["actionExecuted"], false);
    assert_eq!(
        value["startedApps"],
        json!([{"name":"Toolbar","bundle_id":"example.toolbar","presentation":"background"}])
    );
    assert!(value["guidance"].is_string());
}

#[test]
fn launch_skips_reading_the_window_when_asked_only_to_open() {
    let launched = json!({"ok":true,"data":{"app":"Fixture","pid":7,"window":{"id":"w-1","app_name":"Fixture","pid":7}}});
    let asked = std::cell::RefCell::new(Vec::new());
    let mut state = state();
    let value = execute(
        &json!({"action":"launch","app":"Fixture","observe":"none"}),
        false,
        &mut state,
        &|argv| {
            asked.borrow_mut().push(argv[0].clone());
            launched.clone()
        },
    )
    .unwrap();
    assert_eq!(value["ok"], true);
    assert_eq!(value["actionExecuted"], true);
    assert!(value.get("postObservation").is_none());
    assert_eq!(
        *asked.borrow(),
        ["launch"],
        "no snapshot follows the launch"
    );
    assert!(execute(
        &json!({"action":"launch","app":"Fixture","observe":"everything"}),
        false,
        &mut state,
        &|_| launched.clone(),
    )
    .is_err());
}

#[test]
fn launch_keeps_delivery_when_its_observation_has_no_usable_refs() {
    let root = json!({"ok":true,"data":{"app":test_app(),"complete":true,"ref_count":0,"tree":{"role":"window"}}});
    let failure = json!({"ok":false,"error":{"code":"WINDOW_NOT_FOUND","message":"Closed"}});
    for (snapshot, code) in [(root, "ROOT_ONLY"), (failure, "WINDOW_NOT_FOUND")] {
        let mut state = state();
        let calls = Cell::new(0);
        let value = execute(
            &json!({"action":"launch","app":"Fixture"}),
            false,
            &mut state,
            &|argv| {
                calls.set(calls.get() + 1);
                if argv[0] == "launch" {
                    return json!({"ok":true,"data":{"app":test_app(),"window":{"id":"w-7"}}});
                }
                snapshot.clone()
            },
        )
        .unwrap();
        let post = &value["postObservation"];
        assert_eq!(calls.get(), 2);
        assert_eq!(value["ok"], true);
        assert_eq!(value["actionExecuted"], true);
        assert_eq!(post["ok"], false);
        assert_eq!(post["error"]["code"], code);
        assert_eq!(post["retryAction"], "forbidden");
        assert!(post["guidance"].is_string());
        assert!(!require_ref(&state, OLD));
    }
}

#[test]
fn launch_rejects_read_only_blocked_targets_and_invalid_activation() {
    for (args, readonly) in [
        (json!({"action":"launch","app":"Fixture"}), true),
        (
            json!({"action":"launch","app":"com.apple.Passwords"}),
            false,
        ),
        (
            json!({"action":"launch","app":"Fixture","activate":"false"}),
            false,
        ),
        (
            json!({"action":"list_windows","app":"Fixture","activate":true}),
            false,
        ),
    ] {
        assert!(execute(&args, readonly, &mut state(), &|_| panic!(
            "invalid request invoked CLI"
        ))
        .is_err());
    }
}
