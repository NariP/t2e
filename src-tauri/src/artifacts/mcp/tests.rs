const FIGMA: &str = "https://mcp.figma.com/mcp";
use super::*;
use serde_json::json;
#[test]
fn only_exact_reviewed_https_runner_endpoint_can_be_authenticated_and_metadata_hides_secrets() {
    let dir = tempfile::tempdir().unwrap();
    let mut calls = Vec::<Vec<String>>::new();
    let mut added = false;
    let mut logged_in = false;
    let mut cli = |_: Runner, args: &[&str]| {
        calls.push(args.iter().map(|s| s.to_string()).collect());
        match args{
   ["mcp","list","--json"]=>Ok(if added{json!([{"name":"figma","transport":{"type":"streamable_http","url":FIGMA},"auth_status": if logged_in { "o_auth" } else {"not_logged_in"},"headers":{"authorization":"synthetic-private"}}])} else{json!([{"name":"other","transport":{"type":"stdio","command":"dummy-local"},"auth_status":"unsupported"}])}.to_string()),
   ["mcp","add","figma","--url",url] if *url==FIGMA=>{added=true;Ok(String::new())},
   ["mcp","login","figma"]=>{logged_in=true; Ok("synthetic-login-data".into())},
   _=>Err("unexpected invocation".into()),
  }
    };
    let rows = dispatch(dir.path(), Runner::Codex, Operation::List, &mut cli).unwrap();
    assert_eq!(rows[0]["name"], "other");
    assert!(rows[0]["url"].is_null());
    let denied = Operation::Login {
        name: "other".into(),
        url: "https://bad.invalid/mcp".into(),
    };
    assert!(dispatch(dir.path(), Runner::Codex, denied, &mut cli).is_err());
    let complete = dispatch(
        dir.path(),
        Runner::Codex,
        Operation::PresetLogin { id: "figma".into() },
        &mut cli,
    )
    .unwrap();
    assert_eq!(complete[0]["status"], "authenticated");
    dispatch(
        dir.path(),
        Runner::Codex,
        Operation::PresetLogin { id: "figma".into() },
        &mut cli,
    )
    .unwrap();
    assert!(!complete.to_string().contains("synthetic"));
    assert_eq!(
        calls
            .iter()
            .filter(|c| c.get(1).is_some_and(|s| s == "login"))
            .count(),
        1
    );
    let wrong = |_: Runner, _: &[&str]| {
        Ok(json!([{"name":"figma","transport":{"type":"streamable_http","url":"https://wrong.invalid/"},"auth_status":"not_logged_in"}]).to_string())
    };
    assert!(dispatch(
        dir.path(),
        Runner::Codex,
        Operation::PresetLogin { id: "figma".into() },
        wrong
    )
    .is_err());
}

#[test]
fn preset_status_pins_endpoint_and_runners() {
    let dir = tempfile::tempdir().unwrap();
    let settings = dir.path().join(".claude.json");
    std::fs::write(&settings, "{}").unwrap();
    for runner in [Runner::Claude, Runner::Codex] {
        let op = serde_json::from_value(json!({"kind":"presetStatus","id":"figma"})).unwrap();
        let rows = dispatch(&settings, runner, op, |_, args| {
            assert_eq!(args, ["mcp", "list", "--json"]);
            Ok("[]".into())
        })
        .unwrap();
        assert_eq!(
            rows,
            json!([{"name":"figma","url":"https://mcp.figma.com/mcp","status":"missing"}])
        );
    }
}

#[test]
fn unknown_preset_is_rejected_before_cli() {
    let op = serde_json::from_value(json!({"kind":"presetLogin","id":"unknown"})).unwrap();
    assert!(dispatch(Path::new("unused"), Runner::Codex, op, |_, _| panic!()).is_err());
}

#[test]
fn synthetic_preset_uses_declared_runner_and_only_https() {
    let op = serde_json::from_value(json!({"kind":"presetLogin","id":"sample"})).unwrap();
    let mut data = json!([{"id":"sample","url":"http://example.invalid/mcp","runners":["codex"]}]);
    let dir = tempfile::tempdir().unwrap();
    let rejected = |runner, data: &Value| {
        dispatch_with_presets(dir.path(), runner, &op, &data.to_string(), |_, _| panic!()).is_err()
    };
    assert!(rejected(Runner::Codex, &data));
    data[0]["url"] = json!("https://example.invalid/mcp");
    assert!(rejected(Runner::Claude, &data));
    let run = |runner, data: &Value| {
        let mut added = false;
        dispatch_with_presets(
            dir.path(),
            runner,
            &op,
            &data.to_string(),
            |_, args| {
                match args {
                ["mcp", "list", "--json"] if !added => Ok("[]".into()),
                ["mcp", "add", "sample", "--url", "https://example.invalid/mcp"] => {
                    added = true;
                    Ok(String::new())
                }
                ["mcp", "list", "--json"] => Ok(json!([
                    {
                        "name": "sample",
                        "transport": {"type": "streamable_http", "url": "https://example.invalid/mcp"},
                        "auth_status": "oauth"
                    },
                    {"name": "other"}
                ]).to_string()),
                _ => panic!("unexpected command"),
            }
            },
        )
    };
    assert_eq!(
        run(Runner::Codex, &data).unwrap(),
        json!([{"name":"sample","url":"https://example.invalid/mcp","status":"authenticated"}])
    );
}
