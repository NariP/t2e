use super::*;
use serde_json::json;
use std::cell::RefCell;

fn gemini_text() -> Value {
    json!({"schemaVersion":1,"packageId":"test-polish","name":"Fixture editor","version":"1.0.0",
        "kind":"connector","provider":"geminiText","baseUrl":"https://generativelanguage.googleapis.com",
        "requiresAuth":true,"auth":{"header":"x-goog-api-key"},
        "actions":[{"id":"polish","title":"Edit","operation":"create","path":"/v1beta/models/gemini-3.8-flash:generateContent"}]})
}

fn figma() -> Value {
    json!({"schemaVersion":1,"packageId":"figma","name":"Figma","version":"1.0.0","kind":"connector",
        "provider":"figma","baseUrl":"https://api.figma.com","requiresAuth":true,
        "auth":{"header":"X-Figma-Token"},
        "actions":[{"id":"collect","title":"Read notifications","operation":"read","path":"/v1/files"},
            {"id":"reply","title":"Reply","operation":"create","path":"/v1/files"}]})
}
fn slack() -> Value {
    json!({"schemaVersion":1,"packageId":"slack","name":"Slack","version":"1.0.0","kind":"connector",
        "provider":"slack","baseUrl":"https://slack.com","requiresAuth":true,
        "actions":[{"id":"collect","title":"Read notifications","operation":"read","path":"/api/conversations.history"},
            {"id":"reply","title":"Reply","operation":"create","path":"/api/chat.postMessage"}]})
}
fn without_auth(mut manifest: Value) -> Value {
    manifest.as_object_mut().unwrap().remove("auth");
    manifest
}
fn context() -> Value {
    json!({"organization":"work","project":"p"})
}
fn create(root: &Path, manifest: &Value) -> Value {
    dispatch(
        root,
        serde_json::from_value(json!({"op":"create","requestId":Uuid::new_v4(),
            "bundle":{"manifest":manifest,"files":{}},"context":context()}))
        .unwrap(),
    )
    .unwrap()
}
fn install(root: &Path, manifest: &Value, origin: &str) -> Value {
    dispatch(
        root,
        serde_json::from_value(json!({"op":"install","origin":origin,
            "bundle":{"manifest":manifest,"files":{}},"context":context()}))
        .unwrap(),
    )
    .unwrap()
}
fn credential_line(root: &Path, item: &Value, action: &str, body: Value, reply: Value) -> String {
    let config = RefCell::new(String::new());
    let call = json!({"id":item["id"],"revision":item["revision"],"action":action,"context":context(),
        "requestId":Uuid::new_v4(),"mode":"allow","confirmed":true,"body":body});
    execution::execute(root, serde_json::from_value(call).unwrap(), |plan| {
        *config.borrow_mut() = execution::request_config(plan, Some("tok-123"))?.to_string();
        Ok(reply.clone())
    })
    .unwrap();
    let text = config.into_inner();
    text.lines().next().unwrap_or_default().to_owned()
}

#[test]
fn gemini_text_and_figma_send_the_header_their_manifest_declares_and_undeclared_ones_use_bearer() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let gemini: Value = gemini_text();
    assert_eq!(gemini["auth"], json!({"header":"x-goog-api-key"}));
    let polish = (
        "polish",
        json!({"text":"원문","humanize":false}),
        json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"다듬음"}]}}]}),
    );
    let comments = (
        "collect",
        json!({"target":"Design123"}),
        json!({"comments":[]}),
    );
    for (manifest, (action, body, reply), declared) in [
        (gemini, polish, "header = \"x-goog-api-key: tok-123\""),
        (figma(), comments, "header = \"X-Figma-Token: tok-123\""),
    ] {
        let item = create(root, &manifest);
        assert_eq!(
            credential_line(root, &item, action, body.clone(), reply.clone()),
            declared
        );
        let legacy = create(root, &without_auth(manifest));
        assert_eq!(
            credential_line(root, &legacy, action, body, reply),
            "header = \"Authorization: Bearer tok-123\""
        );
    }
    let plain = json!({"schemaVersion":1,"packageId":"plain","name":"Plain","version":"1.0.0",
        "kind":"connector","baseUrl":"https://api.figma.com","requiresAuth":true,
        "actions":[{"id":"files","title":"Files","operation":"read","path":"/v1/files"}]});
    let item = create(root, &plain);
    assert_eq!(
        credential_line(root, &item, "files", Value::Null, json!({})),
        "header = \"Authorization: Bearer tok-123\""
    );
}

#[test]
fn a_service_adapter_accepts_only_bearer_or_its_own_credential_header() {
    let refused = |manifest: Value| {
        dispatch(
            Path::new("/nonexistent"),
            serde_json::from_value(
                json!({"op":"preview","bundle":{"manifest":manifest,"files":{}}}),
            )
            .unwrap(),
        )
        .is_err()
    };
    assert!(!refused(figma()));
    assert!(!refused(without_auth(figma())));
    let mut wrong = figma();
    wrong["auth"] = json!({"header":"x-goog-api-key"});
    assert!(refused(wrong));
    let mut basic = figma();
    basic["auth"] = json!("basic");
    assert!(refused(basic));
    let mut slack_header = slack();
    slack_header["auth"] = json!({"header":"X-Figma-Token"});
    assert!(refused(slack_header));
}

#[test]
fn notion_comment_calls_carry_the_adapter_version_header_and_figma_calls_none() {
    use manifest::Provider;
    let plan = execution::HttpAction {
        auth: Default::default(),
        response: Default::default(),
        own_server: false,
        oracle_cli: false,
        public_no_credentials: false,
        url: url::Url::parse("https://example.invalid").unwrap(),
        organization: "org".into(),
        connector_id: Uuid::new_v4().to_string(),
        account: None,
        requires_auth: true,
        method: "GET",
        body: None,
        etag: None,
        headers: vec![],
    };
    for (provider, target, reply, headers) in [
        (
            Provider::Notion,
            "8288c24c-fb91-44bb-a637-c055110f74b5",
            json!({"results":[],"has_more":false}),
            vec![("Notion-Version", "2022-06-28")],
        ),
        (Provider::Figma, "Design123", json!({"comments":[]}), vec![]),
    ] {
        let mut seen = vec![];
        comments::run(
            &provider,
            &plan,
            "collect",
            &json!({"target":target}),
            &mut |call| {
                seen.push(call.headers.clone());
                Ok(reply.clone())
            },
        )
        .unwrap();
        assert_eq!(seen, vec![headers]);
    }
}

fn snapshot(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else {
                files.insert(path.clone(), fs::read(path).unwrap());
            }
        }
    }
    files
}
fn manifest_file(root: &Path, id: &Value) -> PathBuf {
    let ids = id.as_str().unwrap();
    snapshot(root)
        .into_iter()
        .find(|(p, b)| p.ends_with(LOCAL) && String::from_utf8_lossy(b).contains(ids))
        .map(|(p, _)| p.with_file_name("artifact.json"))
        .unwrap()
}

#[test]
fn installed_figma_and_gemini_text_connectors_gain_their_credential_header_exactly_once() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    assert_eq!(declare_credential_headers(root).unwrap(), 0);
    let gemini = without_auth(gemini_text());
    let plain = json!({"schemaVersion":1,"packageId":"plain","name":"Plain","version":"1.0.0",
        "kind":"connector","baseUrl":"https://api.figma.com","requiresAuth":true,
        "actions":[{"id":"files","title":"Files","operation":"read","path":"/v1/files"}]});
    let mut declared = figma();
    declared["name"] = json!("Figma declared");
    let items = [
        (install(root, &gemini, "local:gemini-text/work"), true),
        (create(root, &without_auth(figma())), true),
        (
            install(root, &without_auth(figma()), "local:accounts/work/figma"),
            true,
        ),
        (create(root, &slack()), false),
        (create(root, &plain), false),
        (create(root, &declared), false),
    ];
    let before = snapshot(root);
    let mode = |id: &Value| fs::metadata(manifest_file(root, id)).unwrap().permissions();
    let modes: Vec<_> = items.iter().map(|(item, _)| mode(&item["id"])).collect();
    assert_eq!(declare_credential_headers(root).unwrap(), 3);
    for ((item, _), before) in items.iter().zip(&modes) {
        assert_eq!(&mode(&item["id"]), before);
    }
    let after = snapshot(root);
    assert_eq!(
        before.keys().collect::<Vec<_>>(),
        after.keys().collect::<Vec<_>>()
    );
    let mut migrated = vec![];
    for (item, changes) in &items {
        let file = manifest_file(root, &item["id"]);
        let old: Value = serde_json::from_slice(&before[&file]).unwrap();
        let new: Value = serde_json::from_slice(&after[&file]).unwrap();
        if *changes {
            let mut expected = old.clone();
            let header = if old["provider"] == "figma" {
                "X-Figma-Token"
            } else {
                "x-goog-api-key"
            };
            expected["auth"] = json!({ "header": header });
            assert_eq!(new, expected);
            migrated.push(file);
        } else {
            assert_eq!(before[&file], after[&file]);
        }
    }
    for (path, bytes) in &before {
        if !migrated.contains(path) {
            assert_eq!(&after[path], bytes, "{}", path.display());
        }
    }
    for (item, _) in &items {
        let read = dispatch(
            root,
            serde_json::from_value(json!({"op":"get","id":item["id"],"context":context()}))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(read["revision"], item["revision"]);
    }
    assert_eq!(declare_credential_headers(root).unwrap(), 0);
    assert_eq!(snapshot(root), after);
}
