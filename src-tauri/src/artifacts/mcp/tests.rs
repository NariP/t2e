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
    let complete = dispatch(dir.path(), Runner::Codex, Operation::FigmaLogin, &mut cli).unwrap();
    assert_eq!(complete[0]["status"], "authenticated");
    dispatch(dir.path(), Runner::Codex, Operation::FigmaLogin, &mut cli).unwrap();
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
    assert!(dispatch(dir.path(), Runner::Codex, Operation::FigmaLogin, wrong).is_err());
}
