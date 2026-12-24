use super::*;
use std::cell::{Cell, RefCell};

const OLD: &str = "@s8f3k2p9:e4";
const NEW: &str = "@s9a1b2c3:e1";

fn test_app() -> Value {
    json!({"name":"Fixture","bundle_id":"example.fixture"})
}

fn snapshot(reference: &str) -> Value {
    json!({"ok":true,"data":{
        "app":test_app(), "window":{"id":"w-7"}, "complete":true,
        "snapshot_id":reference, "ref_count":1,
        "tree":{"role":"window","children":[{"role":"button","ref_id":reference}]}
    }})
}

fn state() -> NamespaceData {
    let mut state = NamespaceData::default();
    execute(
        &json!({"action":"snapshot","app":"Fixture"}),
        false,
        &mut state,
        &|_| snapshot(OLD),
    )
    .unwrap();
    state
}

fn require_ref(state: &NamespaceData, r: &str) -> bool {
    state.scope(r).is_ok()
}

#[test]
fn rejects_unknown_refs_blocked_targets_extra_options_and_readonly_mutations() {
    let no_call = |_: &[String]| panic!("invalid input must not invoke the CLI");
    let mut state = state();
    for (args, readonly) in [
        (json!({"action":"click","ref":NEW}), false),
        (json!({"action":"click","ref":OLD}), true),
        (json!({"action":"status","headed":true}), false),
        (json!({"action":"snapshot","app":"--headed"}), false),
        (
            json!({"action":"snapshot","app":"Localized name","root":OLD}),
            false,
        ),
        (
            json!({"action":"snapshot","app":"Fixture","surface":"sheet","root":OLD}),
            false,
        ),
        (json!({"action":"click","ref":OLD,"observe":"none"}), false),
        (json!({"action":"batch","ref":OLD}), false),
    ] {
        assert!(
            execute(&args, readonly, &mut state, &no_call).is_err(),
            "{args}"
        );
    }
    for blocked in [
        "T2E",
        "Keychain Access",
        "com.apple.Passwords",
        "com.apple.SecurityAgent",
        "app.t2e.desktop",
    ] {
        for action in ["snapshot", "list_windows"] {
            assert!(
                execute(
                    &json!({"action":action,"app":blocked}),
                    false,
                    &mut state,
                    &no_call
                )
                .is_err(),
                "{blocked}"
            );
        }
    }
}

#[test]
fn batch_uses_typed_literal_fields_without_stop_on_error() {
    let literal = "--headed $(touch fixture) `literal` 한글";
    let mut state = state();
    for (action, command, expected) in [
        ("set_value", "set-value", "value"),
        ("select", "select", "value"),
        ("type", "type", "text"),
    ] {
        execute(
            &json!({"action":action,"ref":OLD,"text":literal}),
            false,
            &mut state,
            &|argv| {
                assert_eq!(argv[0], "batch");
                assert_eq!(&argv[2..], &["--timeout-ms=25000"]);
                let payload: Value = serde_json::from_str(&argv[1]).unwrap();
                assert_eq!(
                    payload[0],
                    json!({"command":"list-surfaces","args":{"app":"example.fixture"}})
                );
                assert_eq!(payload[1]["command"], command);
                assert_eq!(payload[1]["args"][expected], literal);
                assert_eq!(payload[1]["args"].as_object().unwrap().len(), 3);
                assert_eq!(payload[1]["args"]["ref_id"], OLD);
                assert_eq!(payload[0], payload[2]);
                assert_eq!(
                    payload[3]["args"],
                    json!({
                        "app":"example.fixture","window_id":"w-7","surface":"window","compact":true,
                        "skeleton":true,"max_depth":3,"interactive_only":false,"timeout_ms":8000
                    })
                );
                json!({"ok":false,"error":{"disposition":{"delivery":"not_delivered"}}})
            },
        )
        .unwrap();
        assert!(require_ref(&state, OLD));
    }
}

#[test]
#[cfg(target_os = "macos")]
fn bundled_binary_decodes_batch_snapshot_and_mutation_fields() {
    let binary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../.out/agent-desktop/agent-desktop");
    assert!(binary.is_file(), "build the bundled agent-desktop first");
    let profile = tempfile::tempdir().unwrap();
    let call = |argv: &[String]| {
        invoke(
            &binary,
            profile.path(),
            "phase1-contract",
            argv,
            Instant::now() + PROCESS_TIMEOUT,
        )
        .unwrap()
    };
    let entries = [
        json!({"command":"set-value","args":{"ref_id":OLD,"value":"value","timeout_ms":0}}),
        json!({"command":"select","args":{"ref_id":OLD,"value":"value","timeout_ms":0}}),
        json!({"command":"type","args":{"ref_id":OLD,"text":"text","timeout_ms":0}}),
        json!({"command":"double-click","args":{"ref_id":OLD,"timeout_ms":0}}),
        json!({"command":"snapshot","args":{"app":"Fixture","window_id":"w-0","surface":"window","compact":true,
            "skeleton":true,"max_depth":3,"interactive_only":true,"root":OLD,"timeout_ms":1}}),
    ];
    let assert_decoded = |error: &Value| {
        assert!(
            matches!(
                error["code"].as_str(),
                Some("SNAPSHOT_NOT_FOUND" | "PERM_DENIED")
            ),
            "{error}"
        );
    };
    for item in entries {
        let result = call(&[
            "batch".into(),
            json!([item]).to_string(),
            "--timeout-ms=10000".into(),
        ]);
        if result["ok"] == true {
            let results = result["data"]["results"]
                .as_array()
                .unwrap_or_else(|| panic!("{result}"));
            assert_eq!(results.len(), 1, "{result}");
            assert_eq!(results[0]["command"], item["command"], "{result}");
            assert_eq!(results[0]["execution"], "completed", "{result}");
            assert_decoded(&results[0]["error"]);
        } else {
            let error = &result["error"];
            assert_eq!(error["details"]["batch_index"], 0, "{result}");
            assert_eq!(
                error["details"]["batch_command"], item["command"],
                "{result}"
            );
            assert_decoded(error);
        }
    }
    let unknown = json!([{"command":"snapshot","args":{"unknown_option":true}}]);
    let rejected = call(&["batch".into(), unknown.to_string()]);
    assert_eq!(rejected["error"]["code"], "INVALID_ARGS");
    assert!(rejected["error"]["message"]
        .as_str()
        .unwrap()
        .contains("unknown field"));
    let wait = call(&[
        "--wait-for=role=button".into(),
        "click".into(),
        OLD.into(),
        "--timeout-ms=0".into(),
    ]);
    assert_decoded(&wait["error"]);
}

#[test]
#[cfg(target_os = "macos")]
fn bundled_daemon_keeps_serving_after_a_rejected_request() {
    use std::io::{BufRead, BufReader, Write};
    let binary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../.out/agent-desktop/agent-desktop");
    let profile = tempfile::tempdir().unwrap();
    let mut process = Command::new(binary)
        .args(["--session", "daemon-contract", "daemon"])
        .env("AGENT_DESKTOP_HOME", profile.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut input = process.stdin.take().unwrap();
    let mut output = BufReader::new(process.stdout.take().unwrap());
    for (id, argv, ok) in [
        (1, vec!["status"], true),
        (2, vec!["--headed", "status"], false),
        (3, vec!["status"], true),
    ] {
        writeln!(input, "{}", json!({"id":id,"argv":argv,"timeout_ms":5000})).unwrap();
        input.flush().unwrap();
        let mut line = String::new();
        output.read_line(&mut line).unwrap();
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(reply["id"], id, "{reply}");
        assert_eq!(reply["result"]["ok"], ok, "{reply}");
        assert_eq!(reply["events"], json!([]));
    }
    drop(input);
    assert!(process.wait().unwrap().success());
}

fn batch(results: Value) -> Value {
    json!({"ok":true,"data":{"completed_entries":1,"results":results}})
}

fn entry(index: u64, data: Value) -> Value {
    json!({"index":index,"execution":"completed","ok":true,"data":data})
}

fn failure(index: u64, code: &str, started: bool) -> Value {
    json!({"index":index,"execution":if started {"completed"} else {"not_started"},
           "ok":false,"error":{"code":code,"disposition":{"delivery":"not_delivered","retry":"safe"}}})
}

#[test]
fn completed_mutation_with_failed_observation_stays_successful_and_invalidates_old_ref() {
    let mut state = state();
    let mut result = batch(json!([
        failure(0, "PERM_DENIED", true),
        entry(1, json!({"delivery":"delivered"})),
        entry(2, json!({"surfaces":[]})),
        failure(3, "TIMEOUT", true)
    ]));
    result["data"]["stopped"] = json!({"reason":"deadline","after_index":3});
    let args = json!({"action":"click","ref":OLD});
    let calls = Cell::new(0);
    let reply = execute(&args, false, &mut state, &|_| {
        calls.set(calls.get() + 1);
        result.clone()
    })
    .unwrap();
    assert_eq!(calls.get(), 1);
    assert_eq!(reply["ok"], true);
    assert_eq!(reply["actionExecuted"], true);
    assert_eq!(reply["data"]["delivery"], "delivered");
    assert_eq!(reply["postObservation"]["ok"], false);
    assert_eq!(reply["postObservation"]["error"]["code"], "TIMEOUT");
    assert_eq!(reply["postObservation"]["retryAction"], "forbidden");
    assert!(!require_ref(&state, OLD));
}

#[test]
fn missing_action_result_distinguishes_not_started_and_unknown_delivery() {
    for (stopped, keep_ref) in [
        (json!({"reason":"deadline","after_index":0}), true),
        (Value::Null, false),
    ] {
        let mut state = state();
        let result = execute(
            &json!({"action":"click","ref":OLD}),
            false,
            &mut state,
            &|_| json!({"ok":true,"data":{"stopped":stopped,"results":[entry(0,json!({}))]}}),
        )
        .unwrap();
        assert_eq!(result["actionExecuted"], false);
        assert_eq!(require_ref(&state, OLD), keep_ref);
        if !keep_ref {
            assert_eq!(result["retryAction"], "forbidden");
            assert_eq!(result["error"]["disposition"]["delivery"], "unknown");
        }
    }
}

#[test]
fn picks_highest_active_surface_and_falls_back_only_to_the_same_app() {
    let mut state = state();
    let calls = RefCell::new(Vec::new());
    let result = execute(&json!({"action":"click","ref":OLD}), false, &mut state, &|argv| {
        calls.borrow_mut().push(argv.to_vec());
        if argv[0] == "batch" {
            batch(json!([
                entry(0,json!({"surfaces":[{"id":"old","type":"sheet","title":"Open"}]})),
                entry(1,json!({"delivery":"delivered"})),
                entry(2,json!({"surfaces":[{"id":"new","type":"sheet","title":"Open"},{"type":"context_menu"},{"type":"alert"}]})),
                entry(3,snapshot(NEW)["data"].clone())
            ]))
        } else if argv.contains(&"--window-id=w-7".to_owned()) {
            observation::error("WINDOW_NOT_FOUND", "fixture")
        } else {
            snapshot(NEW)
        }
    }).unwrap();
    let calls = calls.into_inner();
    assert_eq!(calls.len(), 3);
    assert!(calls[1].contains(&"--surface=alert".into()));
    assert!(!calls[1].iter().any(|s| s.starts_with("--root")));
    assert!(!calls[2].iter().any(|s| s.starts_with("--window-id")));
    assert!(calls[2].contains(&"--app=example.fixture".into()));
    assert_eq!(result["postObservation"]["surface"], "alert");
    assert_eq!(result["postObservation"]["promotedFrom"], "window");
    assert_eq!(state.scope(NEW).unwrap().surface, "alert");
}

#[test]
fn post_batch_uses_window_snapshot_when_the_source_surface_closes() {
    for source in ["sheet", "popover", "alert", "menu"] {
        for surfaces_after in [json!([]), json!([{"type":"menubar"}])] {
            let mut state = NamespaceData::default();
            execute(
                &json!({"action":"snapshot","app":"Fixture","surface":source}),
                false,
                &mut state,
                &|_| snapshot(OLD),
            )
            .unwrap();
            assert_eq!(state.scope(OLD).unwrap().surface, source);
            let result = execute(
                &json!({"action":"click","ref":OLD}),
                false,
                &mut state,
                &|argv| {
                    assert_eq!(argv[0], "batch", "must reuse the window snapshot: {argv:?}");
                    batch(json!([
                        entry(0, json!({"surfaces":[{"type":source}]})),
                        entry(1, json!({"delivery":"delivered"})),
                        entry(2, json!({"surfaces":surfaces_after})),
                        entry(3, snapshot(NEW)["data"].take())
                    ]))
                },
            )
            .unwrap();
            assert_eq!(result["actionExecuted"], true);
            assert_eq!(result["postObservation"]["ok"], true);
            assert_eq!(result["postObservation"]["surface"], "window");
            assert_eq!(state.scope(NEW).unwrap().surface, "window");
            assert!(!require_ref(&state, OLD));
        }
    }
}

#[test]
fn post_batch_keeps_window_snapshot_when_surface_inventory_fails() {
    let mut state = state();
    let result = execute(
        &json!({"action":"click","ref":OLD}),
        false,
        &mut state,
        &|argv| {
            assert_eq!(argv[0], "batch", "must reuse the window snapshot: {argv:?}");
            batch(json!([
                entry(1, json!({"delivery":"delivered"})),
                failure(2, "TIMEOUT", true),
                entry(3, snapshot(NEW)["data"].take())
            ]))
        },
    )
    .unwrap();
    assert_eq!(result["postObservation"]["ok"], true, "{result}");
    assert_eq!(result["postObservation"]["surface"], "window");
    assert!(require_ref(&state, NEW));
    assert!(!require_ref(&state, OLD));
}

#[test]
fn post_batch_uses_app_fallback_when_window_and_surface_inventory_both_fail() {
    let mut state = state();
    let calls = Cell::new(0);
    let result = execute(
        &json!({"action":"click","ref":OLD}),
        false,
        &mut state,
        &|argv| {
            calls.set(calls.get() + 1);
            if calls.get() == 1 {
                assert_eq!(argv[0], "batch");
                return batch(json!([
                    entry(1, json!({"delivery":"delivered"})),
                    failure(2, "TIMEOUT", true),
                    failure(3, "WINDOW_NOT_FOUND", true)
                ]));
            }
            assert_eq!(calls.get(), 2, "only one app fallback is allowed");
            assert_eq!(argv[0], "snapshot");
            assert!(argv.iter().any(|arg| arg == "--app=example.fixture"));
            assert!(argv.iter().any(|arg| arg == "--surface=window"));
            assert!(!argv.iter().any(|arg| arg.starts_with("--window-id")));
            let mut next = snapshot(NEW);
            next["data"]["window"]["id"] = json!("w-8");
            next
        },
    )
    .unwrap();
    assert_eq!(calls.get(), 2);
    assert_eq!(result["postObservation"]["ok"], true, "{result}");
    assert_eq!(result["postObservation"]["surface"], "window");
    assert_eq!(state.scope(NEW).unwrap().window_id.as_deref(), Some("w-8"));
    assert!(!require_ref(&state, OLD));
}

#[test]
fn wait_is_single_command_and_does_not_replay_an_action_when_the_selector_times_out() {
    let mut state = state();
    let result = execute(&json!({"action":"select","ref":OLD,"text":"--literal","waitForGone":"button:Go"}), false, &mut state, &|argv| {
        assert_eq!(argv, &["--wait-for-gone=button:Go","--wait-timeout=8000","select","--timeout-ms=5000","--",OLD,"--literal"]);
        json!({"ok":false,"error":{"code":"TIMEOUT","details":{"after_action":{"delivery":"delivered"}}}})
    }).unwrap();
    assert_eq!(result["actionExecuted"], true);
    assert_eq!(result["postObservation"]["retryAction"], "forbidden");
    assert!(!require_ref(&state, OLD));
}

#[test]
fn compaction_is_unicode_safe_preserves_identifiers_and_enforces_the_tree_budget() {
    let text = format!(
        "{}{}{}",
        "한".repeat(200),
        "글".repeat(501),
        "🧩".repeat(300)
    );
    let mut value = snapshot(OLD);
    let children = value["data"]["tree"]["children"].as_array_mut().unwrap();
    children[0]["name"] = json!(text);
    children[0]["value"] = json!(text);
    children[0]["description"] = json!("x".repeat(1000));
    children[0]["states"] = json!(["state".repeat(105)]);
    children.extend((0..70).map(|_| json!({"role":"statictext","text":"가".repeat(500)})));
    let value = observation::prepare_snapshot(value);
    let tree = &value["data"]["tree"];
    let button = &tree["children"][0];
    for field in ["name", "value"] {
        assert_eq!(
            button[field],
            format!(
                "{}\n… [중략 501자] …\n{}",
                "한".repeat(200),
                "🧩".repeat(300)
            )
        );
    }
    assert_eq!(button["description"], "x".repeat(1000));
    assert_eq!(button["states"][0], "state".repeat(105));
    assert_eq!(button["read_full_hint"]["ref"], OLD);
    assert_eq!(button["ref_id"], OLD);
    assert!(serde_json::to_vec(tree).unwrap().len() <= observation::MAX_SNAPSHOT_TREE_BYTES);
    assert_eq!(value["data"]["observation"]["status"], "budget_trimmed");
    assert!(tree["collapsed_children_count"].as_u64().unwrap() > 0);
}

#[test]
fn wrapper_paginates_text_and_disposes_of_blocked_snapshot_results() {
    let mut state = state();
    let page = execute(
        &json!({"action":"get","ref":OLD,"offset":2,"maxChars":2}),
        false,
        &mut state,
        &|argv| {
            assert_eq!(argv, &["get", OLD, "--property=text"]);
            json!({"ok":true,"data":{"value":"a한🙂글x"}})
        },
    )
    .unwrap();
    assert_eq!(page["data"]["value"], "🙂글");
    assert_eq!(page["data"]["total_chars"], 5);
    assert_eq!(page["data"]["next_offset"], 4);
    assert!(page["data"]["offset_warning"].is_string());

    let mut blocked = snapshot(NEW);
    blocked["data"]["app"] =
        json!({"name":"Localized display name","bundle_id":"COM.APPLE.KEYCHAINACCESS"});
    let observed = execute(
        &json!({"action":"snapshot","app":"Generic"}),
        false,
        &mut state,
        &|_| blocked.clone(),
    )
    .unwrap();
    assert_eq!(observed["error"]["code"], "APP_BLOCKED");
    assert!(observed["data"].is_null());
    let pressed = execute(
        &json!({"action":"click","ref":OLD}),
        false,
        &mut state,
        &|_| {
            batch(json!([
                entry(1, json!({})),
                entry(2, json!({"surfaces":[]})),
                entry(3, blocked["data"].clone())
            ]))
        },
    )
    .unwrap();
    assert_eq!(pressed["actionExecuted"], true);
    assert_eq!(pressed["postObservation"]["error"]["code"], "APP_BLOCKED");
    assert!(!require_ref(&state, OLD));
    assert!(!require_ref(&state, NEW));
}

#[test]
fn root_drilldown_retains_eight_generations_and_uses_the_parent_scope() {
    let mut state = state();
    let drill = |state: &mut NamespaceData, root: &str, child: &str| {
        execute(
            &json!({"action":"snapshot","root":root}),
            false,
            state,
            &|argv| {
                assert!(argv.contains(&"--app=example.fixture".into()));
                assert!(argv.contains(&"--window-id=w-7".into()));
                assert!(argv.contains(&format!("--root={root}")));
                assert!(argv.contains(&"--max-depth=6".into()));
                assert!(!argv.contains(&"--skeleton".into()));
                assert!(!argv.iter().any(|arg| arg.starts_with("--surface")));
                snapshot(child)
            },
        )
        .unwrap();
    };
    let refs: Vec<_> = (0..8).map(|i| format!("@drill:e{i}")).collect();
    for r in &refs[..7] {
        drill(&mut state, OLD, r);
    }
    assert!(require_ref(&state, OLD));
    drill(&mut state, &refs[0], &refs[7]);
    assert!(!require_ref(&state, OLD));
    assert!(refs.iter().all(|r| require_ref(&state, r)));
}

#[test]
fn root_only_and_partial_observations_are_visible() {
    let root = json!({"ok":true,"data":{"app":test_app(),"complete":true,"ref_count":0,"tree":{"role":"window"}}});
    let result = observation::prepare_snapshot(root);
    assert_eq!(result["data"]["complete"], false);
    assert_eq!(result["data"]["observation"]["status"], "root_only");
    let mut partial = snapshot(OLD);
    partial["data"]["complete"] = json!(false);
    let result = observation::prepare_snapshot(partial);
    assert_eq!(result["data"]["observation"]["status"], "partial");
}

#[test]
fn a_list_with_rows_out_of_view_points_to_the_search_of_the_app() {
    let guidance = |list: Value| {
        let value = json!({"ok":true,"data":{"app":test_app(),"complete":false,"ref_count":1,
            "tree":{"role":"window","children":[list]}}});
        observation::prepare_snapshot(value)["data"]["observation"]["guidance"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let row = json!({"role":"row","ref_id":OLD});
    let long = guidance(json!({"role":"table","children_count":515,"children":[row]}));
    assert!(long.contains("search field"));
    for whole in [
        json!({"role":"table","children":[row]}),
        json!({"role":"table","children_count":515}),
    ] {
        assert!(!guidance(whole).contains("search field"));
    }
}

#[test]
fn an_app_is_the_same_under_any_of_its_names() {
    let scope = request::TargetScope {
        app: "Localized name".into(),
        bundle_id: Some("example.fixture".into()),
        window_id: None,
        title: None,
        surface: "window".into(),
    };
    let known = || panic!("a known name needs no lookup");
    assert!(scope.is_app("localized NAME", known));
    assert!(scope.is_app("example.fixture", known));
    assert!(scope.is_app("Fixture", || Some("example.fixture".into())));
    assert!(!scope.is_app("Other", || Some("example.other".into())));
    assert!(!scope.is_app("Other", || None));
}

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
    let soon = crate::clock::now() + 5;
    let apps = json!({"ok":true,"data":{"apps":[
        {"name":"Older","bundle_id":"example.older","presentation":"foreground","process_instance":"macos-proc-v1:100:1"},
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
fn window_list_says_when_an_app_runs_without_ordinary_windows() {
    let apps = json!({"ok":true,"data":{"apps":[
        {"name":"Toolbar","bundle_id":"example.toolbar","presentation":"background","process_instance":"macos-proc-v1:100:2"},
    ]}});
    for (app, listed) in [
        (
            "Toolbar",
            json!({"ok":false,"error":{"code":"APP_NOT_FOUND","message":"None"}}),
        ),
        ("Toolbar", json!({"ok":true,"data":[]})),
    ] {
        let mut state = state();
        let value = execute(
            &json!({"action":"list_windows","app":app}),
            true,
            &mut state,
            &|argv| {
                if argv[0] == "list-windows" {
                    listed.clone()
                } else {
                    apps.clone()
                }
            },
        )
        .unwrap();
        assert_eq!(value["ok"], true);
        assert_eq!(value["data"], json!([]));
        assert_eq!(
            value["runningWithoutWindows"]["bundle_id"],
            "example.toolbar"
        );
    }
    let mut state = state();
    let missing = execute(
        &json!({"action":"list_windows","app":"Absent"}),
        true,
        &mut state,
        &|argv| {
            if argv[0] == "list-windows" {
                json!({"ok":false,"error":{"code":"APP_NOT_FOUND","message":"None"}})
            } else {
                apps.clone()
            }
        },
    )
    .unwrap();
    assert_eq!(missing["error"]["code"], "APP_NOT_FOUND");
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

#[test]
fn only_secret_apps_and_the_running_build_are_closed_until_the_user_opens_them() {
    use request::blocked_for;
    let closed = blocked_for("app.t2e.desktop.dev", false, false);
    for app in [
        "keychain access",
        "com.apple.passwords",
        "암호",
        "t2e.dev",
        "app.t2e.desktop.dev",
    ] {
        assert!(closed.contains(&app), "{app}");
    }
    for app in [
        "system settings",
        "com.apple.systempreferences",
        "t2e",
        "app.t2e.desktop",
    ] {
        assert!(
            !closed.contains(&app),
            "{app} stays open: the other build can be operated"
        );
    }
    let release = blocked_for("app.t2e.desktop", false, false);
    assert!(release.contains(&"티투이") && !release.contains(&"t2e.dev"));
    assert!(!blocked_for("app.t2e.desktop.dev", true, false).contains(&"passwords"));
    assert_eq!(
        blocked_for("app.t2e.desktop.dev", false, true),
        blocked_for("app.unknown", false, false),
        "opening the app to itself leaves only the secret apps closed"
    );
    assert!(blocked_for("app.t2e.desktop", true, true).is_empty());
}

#[test]
fn a_key_goes_only_to_the_window_of_its_ref_after_that_ref_has_focus() {
    let mut state = state();
    let calls = RefCell::new(Vec::new());
    execute(
        &json!({"action":"press","ref":OLD,"keys":"return"}),
        false,
        &mut state,
        &|argv| {
            calls.borrow_mut().push(argv.to_vec());
            json!({"ok":argv[0] == "focus","error":{"disposition":{"delivery":"not_delivered"}}})
        },
    )
    .unwrap();
    let calls = calls.into_inner();
    assert_eq!(calls[0], ["focus", "--", OLD]);
    assert_eq!(calls[1][0], "batch");
    let payload: Value = serde_json::from_str(&calls[1][1]).unwrap();
    assert_eq!(
        payload[1],
        json!({"command":"press","args":{"combo":"return","app":"example.fixture","window_id":"w-7"}})
    );
}

#[test]
fn a_key_is_not_sent_when_its_ref_cannot_take_focus() {
    let mut state = state();
    let reply = execute(
        &json!({"action":"press","ref":OLD,"keys":"return"}),
        false,
        &mut state,
        &|argv| {
            assert_eq!(argv[0], "focus");
            json!({"ok":false,"error":{"code":"ACTION_NOT_SUPPORTED"}})
        },
    )
    .unwrap();
    assert_eq!(reply["actionExecuted"], false);
    assert_eq!(reply["error"]["code"], "ACTION_NOT_SUPPORTED");
    assert!(reply["guidance"]
        .as_str()
        .unwrap()
        .contains("table or list"));
    assert!(require_ref(&state, OLD));
    let no_call = |_: &[String]| panic!("invalid keys must not invoke the CLI");
    for args in [
        json!({"action":"press","ref":OLD}),
        json!({"action":"press","app":"Fixture","keys":"return"}),
        json!({"action":"press","ref":OLD,"keys":"--force"}),
        json!({"action":"press","ref":OLD,"keys":"hello there"}),
    ] {
        assert!(
            execute(&args, false, &mut state, &no_call).is_err(),
            "{args}"
        );
    }
    assert!(execute(
        &json!({"action":"press","ref":OLD,"keys":"return"}),
        true,
        &mut state,
        &no_call
    )
    .is_err());
}

#[test]
fn only_a_double_click_may_take_the_pointer() {
    let mut state = state();
    for (action, headed) in [("double_click", true), ("click", false)] {
        for wait in [Value::Null, json!("role:text")] {
            execute(
                &json!({"action":action,"ref":OLD,"waitFor":wait}),
                false,
                &mut state,
                &|argv| {
                    assert_eq!(argv[0] == "--headed", headed, "{argv:?}");
                    assert_eq!(argv.iter().any(|arg| arg == "--headed"), headed);
                    json!({"ok":false,"error":{"disposition":{"delivery":"not_delivered"}}})
                },
            )
            .unwrap();
            state = self::state();
        }
    }
}

struct Chat {
    text: RefCell<String>,
    title: RefCell<String>,
    pressed: Cell<usize>,
}

impl Chat {
    fn new() -> Self {
        Self {
            text: RefCell::default(),
            title: RefCell::new("Sam".into()),
            pressed: Cell::new(0),
        }
    }

    fn answer(&self, argv: &[String]) -> Value {
        match argv[0].as_str() {
            "get" => json!({"ok":true,"data":{"value":*self.text.borrow()}}),
            "list-windows" => {
                json!({"ok":true,"data":[{"id":"w-7","title":*self.title.borrow()}]})
            }
            "focus" => json!({"ok":true,"data":{}}),
            "snapshot" => self.screen(),
            _ => {
                let payload: Value = serde_json::from_str(&argv[1]).unwrap();
                match payload[1]["command"].as_str().unwrap() {
                    "press" | "click" => {
                        self.pressed.set(self.pressed.get() + 1);
                        self.text.borrow_mut().clear();
                    }
                    "set-value" => {
                        *self.text.borrow_mut() =
                            payload[1]["args"]["value"].as_str().unwrap().into();
                    }
                    _ => self
                        .text
                        .borrow_mut()
                        .push_str(payload[1]["args"]["text"].as_str().unwrap()),
                }
                let mut screen = self.screen();
                screen["index"] = json!(3);
                screen["execution"] = json!("completed");
                batch(json!([
                    entry(0, json!({"surfaces":[]})),
                    entry(1, json!({"delivery":"delivered"})),
                    entry(2, json!({"surfaces":[]})),
                    screen
                ]))
            }
        }
    }

    fn screen(&self) -> Value {
        let mut screen = snapshot(OLD);
        screen["data"]["window"]["title"] = json!(*self.title.borrow());
        screen
    }

    fn state(&self) -> NamespaceData {
        let mut state = NamespaceData::default();
        self.act(
            &mut state,
            &json!({"action":"snapshot","app":"Fixture"}),
            "",
        );
        state
    }

    fn act(&self, state: &mut NamespaceData, args: &Value, said: &str) -> Value {
        checked(args, false, Some(&[said.into()]), state, &|argv| {
            self.answer(argv)
        })
        .unwrap()
    }

    fn write(&self, state: &mut NamespaceData, text: &str, said: &str) {
        self.act(
            state,
            &json!({"action":"set_value","ref":OLD,"text":text}),
            said,
        );
    }
}

fn enter(draft: Option<&str>) -> Value {
    json!({"action":"press","ref":OLD,"keys":"return","draft":draft})
}

#[test]
fn words_the_person_gave_are_sent_at_once() {
    let chat = Chat::new();
    let mut state = chat.state();
    let said = "Tell Sam \"I will be 10 minutes late!\"";
    chat.write(&mut state, "I will be 10 minutes late", said);
    assert_eq!(
        chat.act(&mut state, &enter(None), said)["actionExecuted"],
        true
    );
    assert_eq!(chat.pressed.get(), 1);
}

#[test]
fn words_tii_wrote_wait_for_the_person_and_go_out_unchanged() {
    let chat = Chat::new();
    let mut state = chat.state();
    let said = "reply to Sam";
    chat.write(&mut state, "Sounds good, ", said);
    chat.act(
        &mut state,
        &json!({"action":"type","ref":OLD,"text":"see you at 7"}),
        said,
    );
    let asked = chat.act(&mut state, &enter(None), said);
    assert_eq!(asked["ok"], false);
    assert!(asked["notDone"].as_str().unwrap().contains("draft"));
    let waiting = chat.act(&mut state, &enter(Some("message")), said);
    assert_eq!(
        waiting["waitingMessage"],
        json!({"to":"Sam","app":"example.fixture","body":"Sounds good, see you at 7"})
    );
    assert_eq!(chat.pressed.get(), 0);
    let call = |argv: &[String]| chat.answer(argv);
    assert_eq!(
        release("something else", &mut state, &call),
        Err(Unsent::Changed)
    );
    release("Sounds good, see you at 7", &mut state, &call).unwrap();
    assert_eq!(chat.pressed.get(), 1);
    assert_eq!(
        release("Sounds good, see you at 7", &mut state, &call),
        Err(Unsent::Changed)
    );
}

#[test]
fn a_waiting_message_is_not_sent_after_its_text_or_window_changed() {
    for is_text in [true, false] {
        let chat = Chat::new();
        let mut state = chat.state();
        chat.write(&mut state, "See you", "reply");
        chat.act(&mut state, &enter(Some("message")), "reply");
        let changed = if is_text { &chat.text } else { &chat.title };
        *changed.borrow_mut() = "Someone else".into();
        assert_eq!(
            release("See you", &mut state, &|argv| chat.answer(argv)),
            Err(Unsent::Changed)
        );
        assert_eq!(chat.pressed.get(), 0);
    }
}

#[test]
fn approval_counts_only_for_text_that_was_shown_before_a_newer_request() {
    let chat = Chat::new();
    let mut state = chat.state();
    chat.write(&mut state, "See you", "reply");
    let first = chat.act(&mut state, &enter(Some("approved")), "reply");
    assert!(first["waitingMessage"].is_object());
    chat.write(&mut state, "See you", "send it");
    let second = chat.act(&mut state, &enter(Some("approved")), "send it");
    assert_eq!(second["actionExecuted"], true);
    chat.write(&mut state, "See you soon", "send it");
    let other = chat.act(&mut state, &enter(Some("approved")), "send it");
    assert!(other["waitingMessage"].is_object());
}

#[test]
fn searching_moving_and_other_chats_are_not_held_up() {
    let chat = Chat::new();
    let mut state = chat.state();
    chat.write(&mut state, "quarterly numbers", "find the report");
    let moved = chat.act(
        &mut state,
        &json!({"action":"press","ref":OLD,"keys":"down"}),
        "find the report",
    );
    assert_eq!(moved["actionExecuted"], true);
    chat.write(&mut state, "quarterly numbers", "find the report");
    let searched = chat.act(&mut state, &enter(Some("other")), "find the report");
    assert_eq!(searched["actionExecuted"], true);

    let mut state = chat.state();
    for args in [
        json!({"action":"set_value","ref":OLD,"text":"See you"}),
        enter(None),
    ] {
        let result = checked(&args, false, None, &mut state, &|argv| chat.answer(argv)).unwrap();
        assert_eq!(result["actionExecuted"], true);
    }
}
