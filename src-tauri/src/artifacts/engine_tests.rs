use super::*;
use serde_json::{json, Value};

fn example(name: &str) -> Value {
    let all: Value =
        serde_json::from_str(include_str!("../../declarations/generation-examples.json")).unwrap();
    all[name].clone()
}
fn check(manifest: &Value) -> Result<(), String> {
    serde_json::from_value::<Bundle>(json!({"manifest":manifest,"files":{}}))
        .map_err(|e| e.to_string())?
        .validate()
}
fn changed(name: &str, at: &str, value: Value) -> Value {
    let mut manifest = example(name);
    let (parent, key) = at.rsplit_once('/').unwrap();
    manifest.pointer_mut(parent).unwrap()[key] = value;
    manifest
}

#[test]
fn both_example_engines_are_valid_and_keep_their_definition_when_saved() {
    for name in ["http", "workflow"] {
        let manifest = example(name);
        check(&manifest).unwrap_or_else(|e| panic!("{name}: {e}"));
        let bundle: Bundle =
            serde_json::from_value(json!({"manifest":manifest,"files":{}})).unwrap();
        let saved = serde_json::to_value(&bundle).unwrap();
        check(&saved["manifest"]).unwrap();
        assert!(engine::for_manifest(&saved["manifest"]).is_some());
    }
    let mut basic = example("workflow");
    basic["baseUrl"] = json!("https://render.example");
    basic["requiresAuth"] = json!(true);
    basic["auth"] = json!("basic");
    check(&basic).unwrap();
}

#[test]
fn unsafe_or_incomplete_engine_definitions_are_refused() {
    let mut other = example("http");
    other["provider"] = json!("notion");
    let mut plain = example("http");
    plain["baseUrl"] = json!("http://api.service.example");
    let mut no_status = example("http");
    no_status["actions"].as_array_mut().unwrap().remove(1);
    for (why, manifest) in [
        ("another provider", other),
        ("plain http to a service", plain),
        ("no status action", no_status),
        (
            "unknown field",
            changed("http", "/engine/script", json!("run()")),
        ),
        (
            "unknown placeholder",
            changed("http", "/engine/makes/image/body/key", json!("{{secret}}")),
        ),
        (
            "placeholder inside text",
            changed(
                "http",
                "/engine/makes/image/body/note",
                json!("say {{prompt}}"),
            ),
        ),
        (
            "too many references",
            changed("http", "/engine/makes/image/references", json!(9)),
        ),
        (
            "no result location",
            changed("http", "/engine/resultsAt", json!([])),
        ),
        (
            "missing node",
            changed(
                "workflow",
                "/engine/workflow/inputs/prompt",
                json!([{"node":"9","input":"text"}]),
            ),
        ),
        (
            "no prompt input",
            changed("workflow", "/engine/workflow/inputs/prompt", json!([])),
        ),
        (
            "screen format",
            changed("workflow", "/engine/workflow/graph", json!({"nodes":[]})),
        ),
        (
            "leaves the server",
            changed(
                "workflow",
                "/engine/workflow/resultPath",
                json!("//other.example/view"),
            ),
        ),
    ] {
        assert!(check(&manifest).is_err(), "{why}");
    }
}

#[test]
fn only_an_own_server_engine_reaches_private_addresses_and_never_plain_http_outside() {
    let plan = |url: &str, own_server| execution::HttpAction {
        own_server,
        auth: Default::default(),
        response: Default::default(),
        oracle_cli: false,
        public_no_credentials: false,
        url: url::Url::parse(url).unwrap(),
        organization: "org".into(),
        connector_id: "id".into(),
        account: None,
        requires_auth: false,
        method: "GET",
        body: None,
        etag: None,
        headers: vec![],
    };
    for (url, own, reached) in [
        ("http://127.0.0.1:8188/a", true, true),
        ("http://192.168.0.4/a", true, true),
        ("https://100.80.1.2/a", true, true),
        ("https://1.1.1.1/a", true, true),
        ("https://1.1.1.1/a", false, true),
        ("http://1.1.1.1/a", true, false),
        ("http://127.0.0.1:8188/a", false, false),
        ("https://192.168.0.4/a", false, false),
        ("http://169.254.169.254/a", true, false),
        ("https://169.254.169.254/a", true, false),
        ("http://0.0.0.0/a", true, false),
    ] {
        assert_eq!(
            execution::can_reach(&plan(url, own)),
            reached,
            "{url} {own}"
        );
    }
}

#[test]
fn a_service_described_only_by_data_is_called_with_its_own_template_and_read_at_its_own_places() {
    let declared: engine::Engine =
        serde_json::from_value(example("http")["engine"].clone()).unwrap();
    let plan = |path: &str, body: Option<Value>| execution::HttpAction {
        own_server: false,
        auth: Default::default(),
        response: Default::default(),
        oracle_cli: false,
        public_no_credentials: false,
        url: url::Url::parse(&format!("https://api.service.example{path}")).unwrap(),
        organization: "org".into(),
        connector_id: "id".into(),
        account: None,
        requires_auth: true,
        method: "POST",
        body,
        etag: None,
        headers: vec![],
    };
    let options = json!({"model":"image-model","prompt":"{{model}} \"lake\"","ratio":"1:1","references":[{"mime":"image/png","data":"QUJD"}]});
    let made = generation::run(
        Some(&declared),
        plan("/v1/images", Some(options)),
        "image",
        |call| {
            assert_eq!(
                call.body,
                Some(json!({"model":"image-model","prompt":"{{model}} \"lake\"","aspect_ratio":"1:1","images":[{"url":"data:image/png;base64,QUJD"}]}))
            );
            Ok(json!({"id":"job-1"}))
        },
    )
    .unwrap();
    assert_eq!(made, json!({"task":"job-1"}));
    let done = generation::run(
        Some(&declared),
        plan("/v1/jobs", Some(json!({"task":"job-1"}))),
        "status",
        |call| {
            assert_eq!(call.url.path(), "/v1/jobs/job-1");
            Ok(json!({"status":"succeeded","output":[{"url":"https://cdn.example/a.png"}]}))
        },
    )
    .unwrap();
    assert_eq!(
        done,
        json!({"state":"done","urls":["https://cdn.example/a.png"]})
    );
}
