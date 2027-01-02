use super::*;
use serde_json::json;

fn request(root: &Path, value: Value) -> Result<Value, String> {
    dispatch(
        root,
        serde_json::from_value(value).map_err(|e| e.to_string())?,
    )
}
fn bundle(kind: &str, name: &str) -> Value {
    let mut manifest = json!({"schemaVersion":1, "kind":kind, "name":name, "packageId":"report","version":"1.0.0"});
    let mut files = json!({});
    match kind {
        "connector" => {
            manifest["baseUrl"] = json!("https://catalog.example.invalid");
            manifest["actions"] =
                json!([{"id":"products","title":"Products","operation":"read","path":"/products"}]);
        }
        "addon" => {
            manifest["panels"] = json!([{"id":"list","title":"Reports","entry":"views/list.json"}]);
            manifest["headers"] = json!([{"id":"open","title":"Open reports","panel":"list"}]);
            manifest["scripts"] = json!(["scripts/items.json"]);
            files["views/list.json"] = json!({"type":"list","items":["Weekly report"]});
            files["scripts/items.json"] = json!({"type":"steps","steps":["Review report"]});
        }
        _ => manifest["steps"] = json!(["Collect totals", "Show results"]),
    }
    json!({"manifest":manifest,"files":files})
}
fn ctx(org: &str, project: &str) -> Value {
    json!({"organization":org,"project":project})
}
fn create(root: &Path, kind: &str, org: &str) -> Value {
    request(root, json!({"op":"create","requestId":Uuid::new_v4(),"bundle":bundle(kind,"Report"),"context":ctx(org,"p")})).unwrap()
}

#[test]
fn preview_rejects_secrets_invalid_paths_and_missing_entry_without_writing() {
    let dir = tempfile::tempdir().unwrap();
    let mut invalid = bundle("connector", "Catalog");
    invalid["manifest"]["apiKey"] = json!("synthetic-only");
    assert!(request(dir.path(), json!({"op":"preview","bundle":invalid})).is_err());
    for path in [
        "//other.invalid/items",
        "/item?token=fixture",
        "/../outside",
    ] {
        let mut value = bundle("connector", "Catalog");
        value["manifest"]["actions"][0]["path"] = json!(path);
        assert!(request(dir.path(), json!({"op":"preview","bundle":value})).is_err());
    }
    let mut addon = bundle("addon", "Widget");
    addon["manifest"]["panels"][0]["entry"] = json!("views/missing.json");
    assert!(request(dir.path(), json!({"op":"preview","bundle":addon}))
        .unwrap_err()
        .contains("views/missing.json"));
    request(
        dir.path(),
        json!({"op":"preview","bundle":bundle("connector","Test")}),
    )
    .unwrap();
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn connector_manifest_accepts_worker_source_and_defaults_to_false() {
    let dir = tempfile::tempdir().unwrap();
    let plain = request(
        dir.path(),
        json!({"op":"preview","bundle":bundle("connector","Plain")}),
    )
    .unwrap();
    assert_eq!(plain["manifest"].get("workerSource"), None);
    let mut cloud = bundle("connector", "Private Cloud");
    cloud["manifest"]["workerSource"] = json!(true);
    let preview = request(dir.path(), json!({"op":"preview","bundle":cloud})).unwrap();
    assert_eq!(preview["manifest"]["workerSource"], json!(true));
}

#[test]
fn all_four_kinds_export_independent_snapshots_with_companion_files() {
    let dir = tempfile::tempdir().unwrap();
    for (kind, folder) in [
        ("connector", "connectors"),
        ("addon", "addons"),
        ("workflow", "workflows"),
        ("script", "scripts"),
    ] {
        let item = create(dir.path(), kind, "personal");
        let source = dir.path().join("studio").join(folder).join("report");
        let output = dir.path().join("studio/.out").join(folder).join("report");
        assert!(source.join("artifact.json").is_file());
        assert!(!output.exists());
        request(
            dir.path(),
            json!({"op":"export","id":item["id"],"context":ctx("personal","p")}),
        )
        .unwrap();
        if kind == "addon" {
            assert!(output.join("scripts/items.json").is_file());
        }
        let mut revised = bundle(kind, "Renamed");
        revised["manifest"]["version"] = json!("1.1.0");
        request(dir.path(),json!({"op":"edit","id":item["id"],"revision":1,"bundle":revised,"context":ctx("personal","p")})).unwrap();
        assert_eq!(
            read_json::<Value>(&source.join("artifact.json")).unwrap()["name"],
            "Renamed"
        );
        assert_eq!(
            read_json::<Value>(&output.join("artifact.json")).unwrap()["name"],
            "Report"
        );
        request(
            dir.path(),
            json!({"op":"export","id":item["id"],"context":ctx("personal","p")}),
        )
        .unwrap();
        assert_eq!(
            read_json::<Value>(&output.join("artifact.json")).unwrap()["name"],
            "Renamed"
        );
        assert!(!output.join(".t2e-local.json").exists());
    }
}

#[test]
fn explicit_sharing_preserves_identity_and_copy_is_independent() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let item = create(root, "workflow", "personal");
    let work = create(root, "workflow", "work");
    let shared = ctx("work", "design");
    let outsider = ctx("work", "private");
    request(root,json!({"op":"share","id":item["id"],"revision":1,"context":ctx("personal","p"),"grants":[shared]})).unwrap();
    let list = |context: &Value| request(root, json!({"op":"list","context":context})).unwrap();
    assert_eq!(list(&shared).as_array().unwrap().len(), 2);
    assert_eq!(list(&outsider).as_array().unwrap().len(), 1);
    let revised = bundle("workflow", "Report weekly");
    assert!(request(
        root,
        json!({"op":"edit","id":item["id"],"revision":2,"bundle":revised,"context":outsider})
    )
    .is_err());
    assert!(request(
        root,
        json!({"op":"share","id":item["id"],"revision":2,"context":shared,"grants":[]})
    )
    .is_err());
    let updated = request(
        root,
        json!({"op":"edit","id":item["id"],"revision":2,"bundle":revised,"context":shared}),
    )
    .unwrap();
    assert_eq!(updated["id"], item["id"]);
    assert!(request(
        root,
        json!({"op":"edit","id":item["id"],"revision":2,"bundle":revised,"context":shared})
    )
    .is_err());
    let copied = request(
        root,
        json!({"op":"copy","id":item["id"],"requestId":Uuid::new_v4(),"context":shared}),
    )
    .unwrap();
    assert_ne!(copied["id"], item["id"]);
    assert_ne!(copied["folder"], work["folder"]);
    assert_ne!(
        copied["bundle"]["manifest"]["packageId"],
        item["bundle"]["manifest"]["packageId"]
    );
}

#[test]
fn installed_packages_are_matched_by_origin_and_package_id_across_reopens() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let b = bundle("connector", "Report");
    let install = |origin: &str, value: &Value| {
        request(
            root,
            json!({"op":"install","origin":origin,"bundle":value,"context":ctx("work","p")}),
        )
    };
    let left = install("local:market-A", &b).unwrap();
    let right = install("local:market-B", &b).unwrap();
    assert_ne!(left["id"], right["id"]);
    assert_ne!(left["folder"], right["folder"]);
    let mut newer = b;
    newer["manifest"]["version"] = json!("1.2.0");
    let updated = install("local:market-A", &newer).unwrap();
    assert_eq!(updated["id"], left["id"]);
    assert_eq!(updated["folder"], left["folder"]);
    let unchanged = request(
        root,
        json!({"op":"get","id":right["id"],"context":ctx("work","p")}),
    )
    .unwrap();
    assert_eq!(unchanged["bundle"]["manifest"]["version"], "1.0.0");
    newer["manifest"]["baseUrl"] = json!("https://fixture:secret@example.invalid");
    assert!(install("local:market-A", &newer).is_err());
    assert_eq!(
        request(
            root,
            json!({"op":"get","id":left["id"],"context":ctx("work","p")})
        )
        .unwrap()["bundle"]["manifest"]["version"],
        "1.2.0"
    );
}

#[test]
fn rejects_unmanaged_symlinks_and_does_not_overwrite_unknown_directories() {
    let dir = tempfile::tempdir().unwrap();
    let victim = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("studio")).unwrap();
    std::os::unix::fs::symlink(victim.path(), dir.path().join("studio/scripts")).unwrap();
    let cmd = json!({"op":"create","requestId":Uuid::new_v4(),"bundle":bundle("script","Test"),"context":ctx("work","p")});
    assert!(request(dir.path(), cmd).is_err());
    assert_eq!(fs::read_dir(victim.path()).unwrap().count(), 0);
    fs::remove_file(dir.path().join("studio/scripts")).unwrap();
    fs::create_dir_all(dir.path().join("studio/workflows/report")).unwrap();
    let created = create(dir.path(), "workflow", "work");
    assert_ne!(created["folder"], "report");
}

#[test]
fn registration_retries_once_and_conflicting_payload_never_overwrites() {
    let dir = tempfile::tempdir().unwrap();
    let req = json!({"op":"create","requestId":Uuid::new_v4(),"bundle":bundle("connector","Catalog"),"context":ctx("work","p")});
    let first = request(dir.path(), req.clone()).unwrap();
    assert_eq!(request(dir.path(), req.clone()).unwrap()["id"], first["id"]);
    let mut other = req;
    other["bundle"]["manifest"]["name"] = json!("Different");
    assert!(request(dir.path(), other).is_err());
    assert_eq!(
        request(dir.path(), json!({"op":"list","context":ctx("work","p")}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn package_from_git_reads_only_declared_data_at_fetched_commit() {
    let d = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        let result = crate::git_pool::command()
            .arg("-C")
            .arg(d.path())
            .args([
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(result.status.success(), "{:?}", result.stderr);
        String::from_utf8(result.stdout).unwrap().trim().to_owned()
    };
    run(&["init", "--quiet"]);
    let initial = bundle("addon", "Report");
    let mut nested = bundle("addon", "Nested");
    nested["files"]["scripts/items.json"]["steps"] = json!(["Nested only"]);
    let prefix = "packages/sample";
    let package = d.path().join(prefix);
    for (folder, data) in [(d.path(), &initial), (package.as_path(), &nested)] {
        for (path, value) in data["files"].as_object().unwrap() {
            let file = folder.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            write_json(&file, value).unwrap();
        }
        write_json(&folder.join("artifact.json"), &data["manifest"]).unwrap();
    }
    run(&["add", "--all"]);
    run(&["commit", "--quiet", "-m", "fixture"]);
    let commit = run(&["rev-parse", "HEAD"]);
    let from_git = super::git::at_commit(&d.path().join(".git"), &commit).unwrap();
    assert_eq!(serde_json::to_value(from_git).unwrap(), initial);
    fs::remove_dir_all(&package).unwrap();
    let read = |path| git::at_commit_at(d.path(), &commit, path);
    let from_subpath = read(Some(prefix)).unwrap();
    assert_eq!(serde_json::to_value(from_subpath).unwrap(), nested);
    assert!(read(Some("packages/missing")).is_err());
    assert!(read(Some("../outside")).is_err());
    let repo = "https://example.invalid/packages";
    let catalog = json!({"schemaVersion":1,"name":"Test","packages":[{
        "packageId":"report","name":"Nested","repository":repo,"commit":commit,"path":prefix
    }]});
    let preview = market::handle_with_recommended(
        market::Market::Reviewed {
            package_id: "report".into(),
        },
        || Ok(catalog),
        |url, sha, path| {
            assert_eq!((url, sha, path), (repo, commit.as_str(), Some(prefix)));
            Ok(git::InstallPreview {
                origin: format!("git:{url}"),
                commit: Some(sha.into()),
                bundle: git::at_commit_at(d.path(), sha, path)?,
            })
        },
    )
    .unwrap();
    assert_eq!(preview["bundle"], nested);
    assert_eq!(preview["commit"], commit);
    assert!(super::git::remote("https://user:password@example.invalid/repo.git").is_err());
    assert!(super::git::remote("file:///tmp/repo").is_err());
    assert!(super::git::remote("https://example.invalid/repo.git").is_ok());
}

#[test]
fn only_authorized_current_definition_executes_once_with_fake_transport() {
    use std::cell::Cell;
    let root = tempfile::tempdir().unwrap();
    let item = create(root.path(), "connector", "work");
    let sends = Cell::new(0);
    let send = |_plan: &super::execution::HttpAction| {
        sends.set(sends.get() + 1);
        Ok(json!([{"name":"Sample"}]))
    };
    let mut call = json!({"id":item["id"],"revision":1,"action":"products","context":ctx("work","p"),"requestId":Uuid::new_v4(),"mode":"ask","confirmed":false});
    let invoke = |v: &Value| {
        super::execution::execute(
            root.path(),
            serde_json::from_value(v.clone()).unwrap(),
            send,
        )
    };
    assert!(invoke(&call).is_err());
    assert_eq!(sends.get(), 0);
    call["confirmed"] = json!(true);
    call["context"] = ctx("personal", "p");
    assert!(invoke(&call).is_err());
    assert_eq!(sends.get(), 0);
    call["context"] = ctx("work", "p");
    assert_eq!(invoke(&call).unwrap(), json!([{"name":"Sample"}]));
    assert_eq!(sends.get(), 1);
    assert!(invoke(&call).is_err());
    assert_eq!(sends.get(), 1);
    call["requestId"] = json!(Uuid::new_v4());
    call["revision"] = json!(0);
    assert!(invoke(&call).is_err());
    assert_eq!(sends.get(), 1);
}

#[test]
fn only_public_network_addresses_are_eligible_for_native_calls() {
    for ip in [
        "127.0.0.1",
        "10.0.0.4",
        "169.254.169.254",
        "192.168.4.1",
        "224.0.0.2",
        "100.64.0.2",
        "::",
        "::1",
        "::ffff:127.0.0.1",
        "fc00::1",
        "fe80::1",
        "2001:db8::1",
        "2002:7f00:1::",
    ] {
        assert!(!super::execution::public_host(ip.parse().unwrap()), "{ip}");
    }
    assert!(super::execution::public_host("1.1.1.1".parse().unwrap()));
}

#[test]
fn updating_a_managed_folder_preserves_files_the_library_did_not_write() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let item = create(root, "workflow", "work");
    let path = root.join("studio/workflows/report/user-notes.txt");
    fs::write(&path, "retain").unwrap();
    let outcome = request(
        root,
        json!({"op":"edit","id":item["id"],"context":ctx("work","p"),"revision":1,"bundle":bundle("workflow","Revised")}),
    );
    assert!(outcome.is_ok());
    assert_eq!(fs::read_to_string(path).unwrap(), "retain");
}

#[test]
fn calendar_today_visits_selected_pages_and_conditional_crud_uses_stable_request_ids() {
    let base = super::execution::HttpAction {
        auth: Default::default(),
        response: Default::default(),
        own_server: false,
        oracle_cli: false,
        public_no_credentials: false,
        url: url::Url::parse("https://www.googleapis.com").unwrap(),
        organization: "work".into(),
        connector_id: Uuid::new_v4().to_string(),
        account: None,
        requires_auth: true,
        method: "GET",
        body: None,
        etag: None,
        headers: vec![],
    };
    let mut urls = Vec::new();
    let request_id = Uuid::new_v4();
    let inputs =
        json!({"timeMin":"2026-03-08T00:00:00-05:00","timeMax":"2026-03-09T00:00:00-04:00"});
    let value=run_schedule(&base,"today",&inputs,request_id,&mut |plan|{
        urls.push(plan.url.clone());
        if plan.url.path().ends_with("calendarList"){
            return Ok(json!({"items":[{"id":"team@example.invalid","summary":"Team","selected":true},{"id":"ignore","selected":false}]}));
        }
        if plan.url.query_pairs().any(|(key,_)|key=="pageToken"){
            return Ok(json!({"items":[{"id":"two","etag":"v2","summary":"Workshop","start":{"date":"2026-03-08"},"end":{"date":"2026-03-09"}}]}));
        }
        Ok(json!({"nextPageToken":"next","items":[{"id":"cancel","status":"cancelled"},{"id":"one","etag":"v1","summary":"Sync","start":{"dateTime":"2026-03-08T09:00:00-04:00"},"end":{"dateTime":"2026-03-08T10:00:00-04:00"}}]}))
    }).unwrap();
    assert_eq!(urls.len(), 3);
    assert_eq!(value["events"].as_array().unwrap().len(), 2);
    assert!(urls[1]
        .query_pairs()
        .any(|(key, value)| key == "timeMax" && value == "2026-03-09T00:00:00-04:00"));
    assert!(!urls.iter().any(|url| url.path().contains("ignore")));
    let event_args = json!({"calendarId":"owner","eventId":"test","timeMin":inputs["timeMin"],"timeMax":inputs["timeMax"]});
    let listed=run_schedule(&base,"list",&event_args,request_id,&mut |plan|{
        assert!(plan.url.path().ends_with("owner/events"));
        Ok(json!({"items":[{"id":"omit","attendees":[{"self":true,"responseStatus":"declined"}]},{"id":"keep","attendees":[{"self":false,"responseStatus":"declined"}]}]}))
    }).unwrap();
    assert_eq!(listed["events"].as_array().unwrap().len(), 1);
    assert_eq!(listed["events"][0]["eventId"], "keep");
    run_schedule(&base, "get", &event_args, request_id, &mut |plan| {
        assert!(plan.url.path().ends_with("/owner/events/test"));
        assert_eq!(plan.method, "GET");
        Ok(json!({"id":"test"}))
    })
    .unwrap();
    let create =
        json!({"calendarId":"a/b","summary":"Workshop","start":"2026-03-08","end":"2026-03-09"});
    run_schedule(&base, "create", &create, request_id, &mut |plan| {
        assert!(plan.url.path().ends_with("a%2Fb/events"));
        assert_eq!(plan.method, "POST");
        assert_eq!(
            plan.body.as_ref().unwrap()["id"],
            request_id.simple().to_string()
        );
        assert_eq!(plan.body.as_ref().unwrap()["start"]["date"], "2026-03-08");
        Ok(json!({"id":"new","etag":"one"}))
    })
    .unwrap();
    for (verb, method) in [("update", "PATCH"), ("delete", "DELETE")] {
        let bad = json!({"calendarId":"owner","eventId":"evt","summary":"Moved"});
        assert!(
            run_schedule(&base, verb, &bad, request_id, &mut |_| panic!("unexpected")).is_err()
        );
        let good = json!({"calendarId":"owner","eventId":"evt","etag":"\"one\"","summary":"Moved"});
        run_schedule(&base, verb, &good, request_id, &mut |plan| {
            assert_eq!(plan.method, method);
            assert_eq!(plan.etag.as_deref(), Some("\"one\""));
            Ok(json!({"id":"evt"}))
        })
        .unwrap();
    }
}

fn gmail_base() -> super::execution::HttpAction {
    super::execution::HttpAction {
        auth: Default::default(),
        response: Default::default(),
        own_server: false,
        oracle_cli: false,
        public_no_credentials: false,
        url: url::Url::parse("https://www.googleapis.com").unwrap(),
        organization: "work".into(),
        connector_id: Uuid::new_v4().to_string(),
        account: Some("account-b".into()),
        requires_auth: true,
        method: "GET",
        body: None,
        etag: None,
        headers: vec![],
    }
}

fn gmail_bundle() -> Value {
    let mut value = bundle("connector", "Gmail");
    let manifest = &mut value["manifest"];
    manifest["packageId"] = json!("google-gmail");
    manifest["baseUrl"] = json!("https://www.googleapis.com");
    manifest["provider"] = json!("googleGmail");
    manifest["requiresAuth"] = json!(true);
    manifest["actions"] = json!([
        {"id":"unread","title":"Unread mail","operation":"read","path":"/gmail/v1/users/me/messages"},
        {"id":"important","title":"Important unread mail","operation":"read","path":"/gmail/v1/users/me/messages"},
        {"id":"send","title":"Send mail","operation":"create","path":"/gmail/v1/users/me/messages/send"},
        {"id":"delete","title":"Delete mail","operation":"delete","path":"/gmail/v1/users/me/messages"}
    ]);
    value
}

#[test]
fn gmail_manifest_binds_the_operation_and_path_to_each_action() {
    let valid = gmail_bundle();
    let validate = |value| {
        serde_json::from_value::<manifest::Bundle>(value)
            .unwrap()
            .validate()
    };
    validate(valid.clone()).unwrap();
    for (index, field, wrong) in [
        (0, "operation", "create"),
        (2, "operation", "read"),
        (2, "path", "/gmail/v1/users/me/messages"),
        (3, "operation", "read"),
        (3, "path", "/gmail/v1/users/me/messages/send"),
        (3, "id", "trash"),
    ] {
        let mut bad = valid.clone();
        bad["manifest"]["actions"][index][field] = json!(wrong);
        assert!(validate(bad).is_err());
    }
    let mut bad = valid;
    bad["manifest"]["baseUrl"] = json!("https://elsewhere.invalid");
    assert!(validate(bad).is_err());
}

#[test]
fn gmail_send_posts_utf8_mime_and_reply_metadata() {
    use base64::{
        engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
        Engine,
    };
    let args = json!({
        "to":"user@example.invalid", "subject":"보고서 확인", "body":"안녕하세요!\r\n두 번째 줄",
        "threadId":"thread-1", "inReplyTo":"<b@example.invalid>", "references":"<a@example.invalid> <b@example.invalid>"
    });
    let response = run_mail(&gmail_base(), "send", &args, &mut |call| {
        assert_eq!(call.method, "POST");
        assert_eq!(
            call.url.as_str(),
            "https://www.googleapis.com/gmail/v1/users/me/messages/send"
        );
        assert_eq!(call.account.as_deref(), Some("account-b"));
        let body = call.body.as_ref().unwrap();
        assert_eq!(body["threadId"], "thread-1");
        let bytes = URL_SAFE_NO_PAD
            .decode(body["raw"].as_str().unwrap())
            .unwrap();
        let mime = String::from_utf8(bytes).unwrap();
        let (headers, text) = mime.split_once("\r\n\r\n").unwrap();
        assert_eq!(text, args["body"]);
        let subject = STANDARD.encode("보고서 확인");
        for expected in [
            "To: user@example.invalid",
            &format!("Subject: =?UTF-8?B?{subject}?="),
            "In-Reply-To: <b@example.invalid>",
            "References: <a@example.invalid> <b@example.invalid>",
            "MIME-Version: 1.0",
            "Content-Type: text/plain; charset=\"UTF-8\"",
            "Content-Transfer-Encoding: 8bit",
        ] {
            assert!(
                headers.split("\r\n").any(|line| line == expected),
                "{expected}"
            );
        }
        Ok(json!({"id":"sent"}))
    })
    .unwrap();
    assert_eq!(response, json!({"id":"sent"}));
    let minimal = json!({"to":"a@example.invalid","body":"hello","threadId":""});
    run_mail(&gmail_base(), "send", &minimal, &mut |call| {
        let body = call.body.as_ref().unwrap();
        assert!(body.get("threadId").is_none());
        let mime = String::from_utf8(
            URL_SAFE_NO_PAD
                .decode(body["raw"].as_str().unwrap())
                .unwrap(),
        )
        .unwrap();
        assert!(mime.contains("\r\nSubject: \r\n"));
        assert!(!mime.contains("In-Reply-To:") && !mime.contains("References:"));
        Ok(json!({}))
    })
    .unwrap();
}

#[test]
fn gmail_subject_folds_on_utf8_boundaries() {
    use base64::{
        engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
        Engine,
    };
    let subject = "새 메시지 📮".repeat(20);
    let args = json!({"to":"user@example.invalid", "subject":subject, "body":"hello"});
    run_mail(&gmail_base(), "send", &args, &mut |call| {
        let body = call.body.as_ref().unwrap();
        let mime = String::from_utf8(
            URL_SAFE_NO_PAD
                .decode(body["raw"].as_str().unwrap())
                .unwrap(),
        )
        .unwrap();
        let encoded = mime
            .split_once("Subject: ")
            .unwrap()
            .1
            .split_once("\r\nMIME-Version:")
            .unwrap()
            .0;
        let mut decoded = String::new();
        for word in encoded.split("\r\n ") {
            assert!(word.len() <= 75);
            let data = word
                .strip_prefix("=?UTF-8?B?")
                .unwrap()
                .strip_suffix("?=")
                .unwrap();
            decoded.push_str(&String::from_utf8(STANDARD.decode(data).unwrap()).unwrap());
        }
        assert_eq!(decoded, subject);
        Ok(json!({}))
    })
    .unwrap();
}

#[test]
fn gmail_send_rejects_invalid_fields_before_transport() {
    let valid = json!({"to":"user@example.invalid","body":"hello"});
    let reject = |key: &str, value: Value| {
        let mut invalid = valid.clone();
        invalid[key] = value;
        assert!(run_mail(&gmail_base(), "send", &invalid, &mut |_| panic!(
            "unexpected send"
        ))
        .is_err());
    };
    for key in ["to", "subject", "inReplyTo", "references"] {
        for separator in ["\r", "\n", "\r\n", "\0"] {
            reject(
                key,
                json!(format!("x{separator}Bcc: other@example.invalid")),
            );
        }
        reject(key, json!(false));
    }
    for key in ["to", "body"] {
        reject(key, json!("  "));
        reject(key, Value::Null);
    }
    reject("to", json!("x".repeat(4096)));
    reject("threadId", json!(42));
    reject("threadId", json!("bad\nthread"));
    for args in [
        json!({"body":"hello"}),
        json!({"to":"user@example.invalid"}),
        json!(["user@example.invalid", "hello"]),
    ] {
        assert!(run_mail(&gmail_base(), "send", &args, &mut |_| panic!(
            "unexpected send"
        ))
        .is_err());
    }
}

#[test]
fn gmail_delete_posts_only_to_trash_for_valid_message_ids() {
    for id in [
        "",
        "../other",
        "a/b",
        "x?y",
        "a%2Fb",
        "가",
        &"x".repeat(256),
    ] {
        assert!(run_mail(
            &gmail_base(),
            "delete",
            &json!({"messageId":id}),
            &mut |_| panic!("unexpected deletion")
        )
        .is_err());
    }
    let result = run_mail(
        &gmail_base(),
        "delete",
        &json!({"messageId":"ab-_23"}),
        &mut |call| {
            assert_eq!(call.method, "POST");
            assert_eq!(
                call.url.as_str(),
                "https://www.googleapis.com/gmail/v1/users/me/messages/ab-_23/trash"
            );
            assert!(call.body.is_none());
            Ok(json!({"labelIds":["TRASH"]}))
        },
    )
    .unwrap();
    assert_eq!(result, json!({"labelIds":["TRASH"]}));
}

#[test]
fn gmail_writes_require_confirmation_once_in_risky_mode() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let item = request(root, json!({"op":"create","requestId":Uuid::new_v4(),"bundle":gmail_bundle(),"context":ctx("work","p")})).unwrap();
    for (action, body) in [
        ("send", json!({"to":"user@example.invalid","body":"hello"})),
        ("delete", json!({"messageId":"id-2"})),
    ] {
        let mut call = json!({"id":item["id"],"revision":1,"action":action,"body":body,"context":ctx("work","p"),"requestId":Uuid::new_v4(),"mode":"risky","confirmed":false});
        let mut attempts = 0;
        let mut invoke = |input: &Value| {
            super::execution::execute(
                root,
                serde_json::from_value(input.clone()).unwrap(),
                |plan| {
                    attempts += 1;
                    assert_eq!(plan.method, "POST");
                    Ok(json!({"id":"ok"}))
                },
            )
        };
        assert_eq!(
            invoke(&call).unwrap_err(),
            super::execution::NEEDS_CONFIRMATION
        );
        call["confirmed"] = json!(true);
        assert_eq!(invoke(&call).unwrap()["id"], "ok");
        assert!(invoke(&call).is_err());
        assert_eq!(attempts, 1);
    }
}

#[test]
fn gmail_normalizes_unread_and_important_messages_from_selected_account() {
    let base = gmail_base();
    let mut calls = 0;
    let response=run_mail(&base,"important", &json!({}), &mut |call|{
        calls+=1;assert_eq!(call.account.as_deref(),Some("account-b"));
        assert_eq!(call.method,"GET");
        if call.url.path().ends_with("/messages"){
            assert!(call.url.query_pairs().any(|(k,v)|k=="q" && v.starts_with("in:inbox after:") && v.ends_with("is:important")));
            return Ok(json!({"messages":[{"id":"m1","threadId":"t1"}],"nextPageToken":"n"}));
        }
        assert!(call.url.path().ends_with("/messages/m1"));
        Ok(json!({"id":"m1","threadId":"t1","snippet":"Review required","labelIds":["UNREAD","IMPORTANT"],"payload":{"headers":[{"name":"Subject","value":"Review"},{"name":"From","value":"test@example.invalid"}]}}))
    }).unwrap();
    assert_eq!(calls, 2);
    assert_eq!(response["messages"][0]["subject"], "Review");
    assert_eq!(response["messages"][0]["important"], true);
    assert_eq!(response["nextPageToken"], "n");
}

fn comment_plan() -> super::execution::HttpAction {
    super::execution::HttpAction {
        auth: Default::default(),
        response: Default::default(),
        own_server: false,
        oracle_cli: false,
        public_no_credentials: false,
        url: url::Url::parse("https://example.invalid").unwrap(),
        organization: "org".into(),
        connector_id: Uuid::new_v4().to_string(),
        account: Some("fixture".into()),
        requires_auth: true,
        method: "GET",
        body: None,
        etag: None,
        headers: vec![],
    }
}

const COMMENTS_READ_AT: i64 = 1_700_000_000;

pub(super) fn comment_call(
    id: &str,
    plan: &super::execution::HttpAction,
    action: &str,
    args: &Value,
    send: &mut impl FnMut(&super::execution::HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let service = crate::artifacts::services::by_id(id)?;
    let mut call = plan.clone();
    call.url = url::Url::parse(match id {
        "slack" if action == "reply" => "https://slack.com/api/chat.postMessage",
        "slack" => "https://slack.com/api/conversations.history",
        "figma" => "https://api.figma.com/v1/files",
        _ => "https://api.notion.com/v1/comments",
    })
    .unwrap();
    call.body = Some(args.clone());
    service.execute(call, action, COMMENTS_READ_AT, send)
}

#[test]
fn figma_collection_excludes_resolved_and_older_than_seven_days() {
    let now = chrono::DateTime::from_timestamp(COMMENTS_READ_AT, 0).unwrap();
    let recent = (now - chrono::Duration::days(6)).to_rfc3339();
    let old = (now - chrono::Duration::days(10)).to_rfc3339();
    let response = comment_call(
        "figma",
        &comment_plan(),
        "collect",
        &json!({"target":"Design123"}),
        &mut |_| {
            Ok(json!({"comments":[
                {"id":"recent","created_at":recent,"resolved_at":null},
                {"id":"resolved","created_at":recent,"resolved_at":recent},
                {"id":"old","created_at":old},
                {"id":"undated","resolved_at":" "},
                {"id":"invalid","created_at":"unknown"}
            ]}))
        },
    )
    .unwrap();
    let ids: Vec<_> = response["comments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["recent", "undated", "invalid"]);
}

#[test]
fn comment_adapters_read_the_selected_target_and_post_only_the_reviewed_reply() {
    let plan = comment_plan();
    let page = "8288c24c-fb91-44bb-a637-c055110f74b5";
    for (provider, target, host) in [
        ("slack", "C123", "slack.com"),
        ("notion", page, "api.notion.com"),
        ("figma", "Design123", "api.figma.com"),
    ] {
        let result = comment_call(
            provider,
            &plan,
            "collect",
            &json!({"target":target}),
            &mut |call| {
                assert_eq!(call.method, "GET");
                assert_eq!(call.url.host_str(), Some(host));
                Ok(match provider {
                    "slack" => json!({"ok":true,"messages":[{"ts":"1.2","text":"Test"}]}),
                    "notion" => json!({"results":[{"id":"message"}],"has_more":false}),
                    _ => json!({"comments":[{"id":"comment"}]}),
                })
            },
        )
        .unwrap();
        assert!(result
            .as_object()
            .unwrap()
            .values()
            .any(|v| v.as_array().is_some_and(|a| a.len() == 1)));
    }
    for (provider, params) in [
        (
            "slack",
            json!({"channel":"C123","thread_ts":"1.2","text":"Reply"}),
        ),
        (
            "notion",
            json!({"discussion_id":page,"rich_text":[{"type":"text","text":{"content":"Reply"}}]}),
        ),
        (
            "figma",
            json!({"fileKey":"Design123","comment_id":"123","message":"Reply"}),
        ),
    ] {
        let mut calls = 0;
        comment_call(provider, &plan, "reply", &params, &mut |call| {
            calls += 1;
            assert_eq!(call.method, "POST");
            assert!(call.body.as_ref().unwrap().get("fileKey").is_none());
            Ok(if matches!(provider, "slack") {
                json!({"ok":true,"ts":"reply"})
            } else {
                json!({"id":"reply"})
            })
        })
        .unwrap();
        assert_eq!(calls, 1);
    }
    assert!(comment_call(
        "notion",
        &plan,
        "collect",
        &json!({"target":".."}),
        &mut |_| panic!("unexpected")
    )
    .is_err());
}

#[test]
fn weather_connector_enforces_public_read_endpoints_and_rejects_invalid_coordinates_before_io() {
    use serde_json::json;
    use uuid::Uuid;
    let dir = tempfile::tempdir().unwrap();
    let profile = crate::profile::ProfileRoot(dir.path().to_path_buf());
    let manifest = json!({"schemaVersion":1,"kind":"connector","packageId":"fixture-weather",
        "name":"Forecast fixture","version":"1.0.0","provider":"openMeteo","baseUrl":"https://api.open-meteo.com",
        "actions":[{"id":"forecast","title":"Read forecast","operation":"read","path":"/v1/forecast"}]});
    let parsed: super::manifest::Manifest = serde_json::from_value(manifest.clone()).unwrap();
    let normalized = serde_json::to_value(parsed).unwrap();
    assert_eq!(normalized["service"], "open-meteo");
    assert!(normalized.get("provider").is_none());
    let make = |m| {
        crate::artifacts::handle(
            &profile.0,
            json!({"op":"create","requestId":Uuid::new_v4(),"context":{"organization":"work"},"bundle":{"manifest":m,"files":{}}}),
        )
    };
    let mut bad = manifest.clone();
    bad["provider"] = json!("bogus");
    assert!(make(bad).is_err());
    let mut search = manifest.clone();
    search["baseUrl"] = json!("https://geocoding-api.open-meteo.com");
    search["actions"][0] =
        json!({"id":"places","title":"Search","operation":"read","path":"/v1/search"});
    let entry = make(search).unwrap();
    let lookup = json!({"id":entry["id"],"revision":entry["revision"],"context":{"organization":"work"},"requestId":Uuid::new_v4(),"action":"places","mode":"ask","confirmed":true,"account":null,"body":{"query":"Seoul","language":"ko"}});
    crate::artifacts::run_with_transport(&profile, lookup, |r| {
        assert_eq!(
            r.url.as_str(),
            "https://geocoding-api.open-meteo.com/v1/search?name=Seoul&language=ko&count=5"
        );
        Ok(json!({}))
    })
    .unwrap();
    let x = make(manifest.clone()).unwrap();
    let call = |lat: f64| json!({"id":x["id"],"revision":x["revision"],"context":{"organization":"work"},"requestId":Uuid::new_v4(),"action":"forecast","mode":"ask","confirmed":true,"account":null,"body":{"latitude":lat,"longitude":120.11111}});
    assert!(
        crate::artifacts::run_with_transport(&profile, call(91.0), |_| panic!(
            "invalid coordinates sent"
        ))
        .is_err()
    );
    let mut unapproved = call(1.);
    unapproved["confirmed"] = json!(false);
    assert!(
        crate::artifacts::run_with_transport(&profile, unapproved, |_| panic!(
            "unapproved address sent"
        ))
        .is_err()
    );
    crate::artifacts::run_with_transport(&profile, call(31.22111), |r| {
        assert_eq!(r.method, "GET");
        assert!(r.account.is_none() && !r.requires_auth && r.public_no_credentials);
        assert_eq!(r.url.host_str(), Some("api.open-meteo.com"));
        assert!(r.url.as_str().contains("latitude=31.22"));
        assert!(!r.url.as_str().contains("1111"));
        assert!(r.body.is_none());
        Ok(json!({"current":{"temperature_2m":15}}))
    })
    .unwrap();
    let mut invalid = manifest;
    invalid["baseUrl"] = json!("https://untrusted.example");
    assert!(make(invalid).is_err());
}

#[test]
fn a_connector_on_a_retired_service_adapter_becomes_its_declared_template() {
    let dir = tempfile::tempdir().unwrap();
    let templates = Path::new(env!("CARGO_MANIFEST_DIR")).join("../connectors/templates");
    let context = ctx("org", "p");
    let mut made = vec![];
    for (name, host, action, path) in [
        (
            "Team export",
            "data-eu.mixpanel.com",
            "export",
            "/api/2.0/export",
        ),
        (
            "Team query",
            "in.mixpanel.com",
            "events",
            "/api/query/events/names",
        ),
        (
            "Unknown host",
            "data.example.invalid",
            "export",
            "/api/2.0/export",
        ),
    ] {
        let a = request(
            dir.path(),
            json!({"op":"create","requestId":Uuid::new_v4(),"context":context,"bundle":bundle("connector", name)}),
        )
        .unwrap();
        let folder = fs::read_dir(dir.path().join("studio/connectors"))
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| {
                fs::read_to_string(p.join(".t2e-local.json"))
                    .unwrap()
                    .contains(a["id"].as_str().unwrap())
            })
            .unwrap();
        let old = json!({"schemaVersion":1,"packageId":"old-id","name":name,"version":"0.1.0",
            "kind":"connector","provider":"mixpanel","baseUrl":format!("https://{host}"),"requiresAuth":true,
            "actions":[{"id":action,"title":"Old","operation":"read","path":path}]});
        fs::write(folder.join("artifact.json"), old.to_string()).unwrap();
        made.push(a["id"].clone());
    }
    assert_eq!(replace_retired(dir.path(), &templates).unwrap(), 2);
    assert_eq!(replace_retired(dir.path(), &templates).unwrap(), 0);
    let get = |id: &Value| request(dir.path(), json!({"op":"get","id":id,"context":context}));
    let export = get(&made[0]).unwrap();
    let m = &export["bundle"]["manifest"];
    assert_eq!(
        (
            m["packageId"].clone(),
            m["name"].clone(),
            m["baseUrl"].clone(),
            m["auth"].clone()
        ),
        (
            json!("mixpanel-export"),
            json!("Team export"),
            json!("https://data-eu.mixpanel.com"),
            json!("basic")
        )
    );
    assert!(m.get("provider").is_none());
    assert_eq!(export["revision"], 2);
    let query = get(&made[1]).unwrap();
    let m = &query["bundle"]["manifest"];
    assert_eq!(
        (m["packageId"].clone(), m["baseUrl"].clone()),
        (json!("mixpanel"), json!("https://in.mixpanel.com"))
    );
    let ids: Vec<_> = m["actions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["id"].clone())
        .collect();
    assert_eq!(ids, [json!("events"), json!("segmentation")]);
    assert!(get(&made[2]).is_err());
}

#[test]
fn an_installed_gemini_text_editing_connector_from_before_the_upgrade_is_removed_and_the_library_loads(
) {
    let dir = tempfile::tempdir().unwrap();
    let context = json!({"organization":"personal"});
    let keep = request(
        dir.path(),
        json!({"op":"install","origin":"git:https://example.invalid/registry","context":context,"bundle":bundle("connector","Catalog")}),
    )
    .unwrap();
    let mut old_copies = vec![];
    for (op, name) in [
        ("install", "Gemini text editing"),
        ("create", "Review text"),
    ] {
        let mut made = bundle("connector", name);
        made["manifest"]["packageId"] = json!(format!("old-{op}"));
        let mut call = json!({"op":op,"context":context,"bundle":made});
        if op == "install" {
            call["origin"] = json!("git:https://example.invalid/registry");
        } else {
            call["requestId"] = json!(Uuid::new_v4());
        }
        let made = request(dir.path(), call).unwrap();
        let folder = ["connectors", "studio/connectors"]
            .iter()
            .filter_map(|base| fs::read_dir(dir.path().join(base)).ok())
            .flatten()
            .map(|e| e.unwrap().path())
            .find(|p| {
                fs::read_to_string(p.join(".t2e-local.json"))
                    .is_ok_and(|meta| meta.contains(made["id"].as_str().unwrap()))
            })
            .unwrap();
        let stored = json!({"schemaVersion":1,"packageId":"490aa469-bd82-4dfa-9ec8-7942e6c208d5",
            "name":name,"version":"1.0.0","kind":"connector","provider":"geminiText",
            "baseUrl":"https://generativelanguage.googleapis.com","requiresAuth":true,
            "auth":{"header":"x-goog-api-key"},
            "actions":[{"id":"polish","title":"Polish original text","operation":"create",
                "path":"/v1beta/models/gemini-3.8-flash:generateContent"}]});
        fs::write(folder.join("artifact.json"), stored.to_string()).unwrap();
        old_copies.push(folder);
    }
    let list = || request(dir.path(), json!({"op":"list","context":context}));
    assert!(
        list().is_err(),
        "the old definition no longer reads, which is why it must go"
    );
    assert_eq!(remove_withdrawn(dir.path()).unwrap(), 2);
    assert_eq!(remove_withdrawn(dir.path()).unwrap(), 0);
    assert!(old_copies.iter().all(|folder| !folder.exists()));
    let listed = list().unwrap();
    let ids: Vec<&Value> = listed
        .as_array()
        .unwrap()
        .iter()
        .map(|i| &i["id"])
        .collect();
    assert_eq!(ids, [&keep["id"]]);
    assert_eq!(
        request(
            dir.path(),
            json!({"op":"get","id":keep["id"],"context":context})
        )
        .unwrap()["revision"],
        keep["revision"]
    );
}

fn shipped_text_editor() -> Value {
    json!({
        "manifest":{"schemaVersion":1,"packageId":"32cae65e-7163-439c-9694-09ec6b4b0ef1","kind":"addon",
            "name":"Text editor","names":{"ko":"텍스트 편집기"},"version":"1.0.0",
            "panels":[{"id":"editor","title":"Text editor","titles":{"ko":"텍스트 편집기"},"entry":"panels/edit.json"}],
            "headers":[],"scripts":[]},
        "files":{"panels/edit.json":{"type":"list","items":["Review a draft with Gemini and edit the result."]}}
    })
}

#[test]
fn startup_removes_installed_copies_of_the_shipped_text_editor_and_leaves_changed_or_authored_ones()
{
    let named = shipped_text_editor();
    let mut before_names = named.clone();
    before_names["manifest"]
        .as_object_mut()
        .unwrap()
        .remove("names");
    before_names["manifest"]["panels"][0]
        .as_object_mut()
        .unwrap()
        .remove("titles");
    let mut retitled = named.clone();
    retitled["manifest"]["panels"][0]["title"] = json!("My editor");
    let mut renamed = named.clone();
    renamed["manifest"]["names"] = json!({"ko": "내 편집기"});
    let mut new_text = before_names.clone();
    new_text["files"]["panels/edit.json"]["items"] = json!(["My own notes."]);
    let mut other_package = named.clone();
    other_package["manifest"]["packageId"] = json!("my-text-editor");
    for (form, stored, removed) in [
        ("shipped before per-language names", &before_names, true),
        ("shipped with per-language names", &named, true),
        ("panel title changed", &retitled, false),
        ("Korean name changed", &renamed, false),
        ("panel text changed", &new_text, false),
        (
            "another package with the same content",
            &other_package,
            false,
        ),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let installed = request(
            dir.path(),
            json!({"op":"install","origin":"local:bundled/text-editor","bundle":stored,"context":null}),
        )
        .unwrap();
        let authored = request(
            dir.path(),
            json!({"op":"create","requestId":Uuid::new_v4(),"bundle":named,"context":null}),
        )
        .unwrap();
        let kept = request(
            dir.path(),
            json!({"op":"install","origin":"local:reports","bundle":bundle("addon","Reports"),"context":null}),
        )
        .unwrap();
        assert_eq!(
            remove_withdrawn(dir.path()).unwrap(),
            usize::from(removed),
            "{form}"
        );
        assert_eq!(remove_withdrawn(dir.path()).unwrap(), 0, "{form}");
        let listed = request(dir.path(), json!({"op":"list","context":null})).unwrap();
        let mut ids: Vec<&Value> = listed
            .as_array()
            .unwrap()
            .iter()
            .map(|i| &i["id"])
            .collect();
        ids.sort_by_key(|id| id.to_string());
        let mut expected = vec![&authored["id"], &kept["id"]];
        if !removed {
            expected.push(&installed["id"]);
        }
        expected.sort_by_key(|id| id.to_string());
        assert_eq!(ids, expected, "{form}");
    }
    let older_profile = tempfile::tempdir().unwrap();
    request(
        older_profile.path(),
        json!({"op":"install","origin":"local:bundled/text-editor","bundle":named,"context":null}),
    )
    .unwrap();
    fs::remove_dir_all(older_profile.path().join("studio")).unwrap();
    assert_eq!(remove_withdrawn(older_profile.path()).unwrap(), 1);
}

#[test]
fn script_stops_on_failure_and_rejects_stale_review_and_out_of_scope_targets() {
    let dir = tempfile::tempdir().unwrap();
    let root = crate::profile::ProfileRoot(dir.path().into());
    let context = ctx("org", "p");
    let c = create(dir.path(), "connector", "org");
    let mut b = bundle("script", "Sequence");
    let step = json!({"connector":c["id"],"revision":c["revision"],"action":"products"});
    b["manifest"]["steps"] = json!(["First", "Second", "Third"]);
    b["manifest"]["calls"] = json!([step, step, step]);
    let s = request(
        dir.path(),
        json!({"op":"create","requestId":Uuid::new_v4(),"context":context,"bundle":b}),
    )
    .unwrap();
    let review = json!({"op":"review","id":s["id"],"revision":1,"context":context});
    let ticket = script::handle(
        &root,
        serde_json::from_value(review.clone()).unwrap(),
        |_| panic!("Review must not execute"),
    )
    .unwrap();
    let mut run = review.clone();
    run["op"] = json!("run");
    run["runId"] = ticket["runId"].clone();
    run["ticket"] = ticket["ticket"].clone();
    let mut calls = 0;
    let stopped = script::handle(&root, serde_json::from_value(run.clone()).unwrap(), |_| {
        calls += 1;
        if calls == 2 {
            Err("Synthetic unavailable".into())
        } else {
            Ok(json!({"value":1}))
        }
    })
    .unwrap();
    assert_eq!(calls, 2);
    assert_eq!(stopped["failedStep"], 2);
    assert_eq!(stopped["completed"], 1);
    assert!(script::handle(
        &root,
        serde_json::from_value(run.clone()).unwrap(),
        |_| panic!("Replay")
    )
    .is_err());
    run["context"] = ctx("other", "p");
    assert!(
        script::handle(&root, serde_json::from_value(run).unwrap(), |_| panic!(
            "Foreign scope"
        ))
        .is_err()
    );
    request(
        dir.path(),
        json!({"op":"edit","id":c["id"],"revision":1,"context":context,"bundle":c["bundle"]}),
    )
    .unwrap();
    assert!(
        script::handle(&root, serde_json::from_value(review).unwrap(), |_| panic!(
            "Stale revision"
        ))
        .is_err()
    );
}

#[test]
fn gmail_reads_today_s_inbox_without_promotions_or_social() {
    let base = gmail_base();
    let mut query = String::new();
    let mut size = String::new();
    run_mail(&base, "unread", &json!({}), &mut |call| {
        for (k, v) in call.url.query_pairs() {
            match k.as_ref() {
                "q" => query = v.into_owned(),
                "maxResults" => size = v.into_owned(),
                _ => {}
            }
        }
        Ok(json!({"messages":[]}))
    })
    .unwrap();
    assert!(query.starts_with("in:inbox after:"), "{query}");
    assert!(query.contains("-category:promotions") && query.contains("-category:social"));
    assert!(!query.contains("is:unread"));
    assert_eq!(size, "100");
}

#[test]
fn core_weather_requests_open_meteo_without_any_connector() {
    let mut seen = vec![];
    let mut send = |call: &super::execution::HttpAction| -> Result<Value, String> {
        assert!(call.account.is_none() && !call.requires_auth && call.body.is_none());
        seen.push(call.url.to_string());
        Ok(json!({}))
    };
    crate::artifacts::services::weather(
        "places",
        json!({"query":"Seoul","language":"ko"}),
        &mut send,
    )
    .unwrap();
    crate::artifacts::services::weather(
        "forecast",
        json!({"latitude":37.566,"longitude":126.978}),
        &mut send,
    )
    .unwrap();
    assert!(crate::artifacts::services::weather("radar", json!({}), &mut send).is_err());
    assert!(crate::artifacts::services::weather(
        "forecast",
        json!({"latitude":91.0,"longitude":0.0}),
        &mut send
    )
    .is_err());
    assert_eq!(seen.len(), 2);
    assert!(seen[0].starts_with(
        "https://geocoding-api.open-meteo.com/v1/search?name=Seoul&language=ko&count=5"
    ));
    assert!(seen[1]
        .starts_with("https://api.open-meteo.com/v1/forecast?latitude=37.57&longitude=126.98"));
}

#[test]
fn a_package_may_declare_tools_and_a_prompt_in_the_same_form_as_the_app() {
    let base = |extra: serde_json::Value| {
        let mut m = json!({"schemaVersion":1,"packageId":"6b0f3a52-3f3c-4c58-9d55-1f3f0a3b6a10","name":"Reports","version":"1.0.0","kind":"addon","panels":[],"headers":[],"scripts":[]});
        for (k, v) in extra.as_object().unwrap() {
            m[k] = v.clone();
        }
        serde_json::from_value::<manifest::Manifest>(m)
    };
    let good = base(json!({
        "tools":[{"name":"report_rows","description":"report_rows:{range:string} reads rows of the saved report.","mutating":false}],
        "prompt":"Use report_rows for questions about the saved report.\nKeep answers short."
    }))
    .unwrap();
    good.validate().unwrap();
    assert_eq!(good.tools[0].name, "report_rows");
    assert!(base(json!({})).unwrap().validate().is_ok());
    for bad in [
        json!({"tools":[{"name":"memory_save","description":"memory_save:{} clash"}]}),
        json!({"tools":[{"name":"help","description":"help:{} clash"}]}),
        json!({"tools":[{"name":"Report Rows","description":"Report Rows:{} bad name"}]}),
        json!({"tools":[{"name":"report_rows","description":"reads rows without the name prefix"}]}),
        json!({"tools":[{"name":"report_rows","description":"report_rows:{} one"},{"name":"report_rows","description":"report_rows:{} two"}]}),
        json!({"prompt":"x".repeat(4001)}),
    ] {
        let parsed = base(bad.clone());
        assert!(
            parsed.map(|m| m.validate().is_err()).unwrap_or(true),
            "{bad}"
        );
    }
}

fn analytics() -> Value {
    let mut b = bundle("connector", "Analytics");
    b["manifest"]["baseUrl"] = json!("https://analytics.example.invalid");
    b["manifest"]["requiresAuth"] = json!(true);
    b["manifest"]["auth"] = json!("basic");
    b["manifest"]["actions"] = json!([
        {"id":"export","title":"Export","operation":"read","path":"/api/2.0/export",
         "inputs":[
            {"name":"projectId","param":"project_id","in":"query","type":"integer","required":true,"min":1},
            {"name":"fromDate","param":"from_date","in":"query","type":"date","required":true},
            {"name":"toDate","param":"to_date","in":"query","type":"date","required":true},
            {"name":"event","in":"query","type":"string","maxLength":500},
            {"name":"limit","in":"query","type":"integer","min":1,"max":1000,"default":100}],
         "span":{"from":"fromDate","to":"toDate","maxDays":31},
         "response":"ndjson"},
        {"id":"item","title":"Item","operation":"read","path":"/items/{id}",
         "inputs":[{"name":"id","in":"path","type":"string","required":true,"maxLength":80}]}
    ]);
    b
}

#[test]
fn a_declared_connector_builds_its_request_from_declared_inputs_only() {
    let dir = tempfile::tempdir().unwrap();
    let context = ctx("org", "p");
    let a = request(
        dir.path(),
        json!({"op":"create","requestId":Uuid::new_v4(),"context":context,"bundle":analytics()}),
    )
    .unwrap();
    let call = |action: &str, body: Value| {
        serde_json::from_value(json!({"id":a["id"],"revision":1,"action":action,"context":context,"requestId":Uuid::new_v4(),"mode":"ask","confirmed":true,"body":body})).unwrap()
    };
    let mut seen = vec![];
    execution::execute(
        dir.path(),
        call(
            "export",
            json!({"projectId":3,"fromDate":"2026-01-01","toDate":"2026-01-31"}),
        ),
        |plan| {
            seen.push((
                plan.url.to_string(),
                plan.method,
                plan.body.clone(),
                plan.auth.clone(),
                plan.response.clone(),
            ));
            Ok(json!([]))
        },
    )
    .unwrap();
    assert_eq!(
        seen[0].0,
        "https://analytics.example.invalid/api/2.0/export?project_id=3&from_date=2026-01-01&to_date=2026-01-31&limit=100"
    );
    assert_eq!((seen[0].1, &seen[0].2), ("GET", &None));
    assert_eq!(seen[0].3, manifest::Auth::Basic);
    assert_eq!(seen[0].4, manifest::ResponseFormat::Ndjson);
    for body in [
        json!({"projectId":3,"fromDate":"2026-01-01","toDate":"2026-03-01"}),
        json!({"projectId":0,"fromDate":"2026-01-01","toDate":"2026-01-02"}),
        json!({"fromDate":"2026-01-01","toDate":"2026-01-02"}),
        json!({"projectId":3,"fromDate":"2026-01-01","toDate":"2026-01-02","url":"https://other.invalid"}),
        json!({"projectId":3,"fromDate":"Monday","toDate":"2026-01-02"}),
        json!({"projectId":3,"fromDate":"2026-01-01","toDate":"2026-01-02","limit":5000}),
    ] {
        assert!(
            execution::execute(dir.path(), call("export", body.clone()), |_| panic!(
                "{body} reached transport"
            ))
            .is_err()
        );
    }
    let mut url = String::new();
    execution::execute(dir.path(), call("item", json!({"id":"a b"})), |plan| {
        url = plan.url.to_string();
        Ok(Value::Null)
    })
    .unwrap();
    assert_eq!(url, "https://analytics.example.invalid/items/a%20b");
    for id in ["../admin", "a/b", ""] {
        assert!(
            execution::execute(dir.path(), call("item", json!({"id":id})), |_| panic!(
                "{id} reached transport"
            ))
            .is_err()
        );
    }
}

#[test]
fn declarations_that_cannot_be_run_safely_are_refused_at_preview() {
    let dir = tempfile::tempdir().unwrap();
    let preview = |b: Value| request(dir.path(), json!({"op":"preview","bundle":b}));
    assert!(preview(analytics()).is_ok());
    let mut missing = analytics();
    missing["manifest"]["actions"][1]["inputs"] = json!([]);
    assert!(
        preview(missing).is_err(),
        "a path placeholder needs a path input"
    );
    let mut unused = analytics();
    unused["manifest"]["actions"][1]["path"] = json!("/items");
    assert!(preview(unused).is_err(), "a path input needs a placeholder");
    let mut span = analytics();
    span["manifest"]["actions"][0]["span"]["from"] = json!("nothing");
    assert!(preview(span).is_err(), "a span names two date inputs");
    let mut header = analytics();
    header["manifest"]["auth"] = json!({"header":"Bad Header\n"});
    assert!(preview(header).is_err());
}

#[test]
fn basic_credentials_and_line_delimited_responses_are_checked() {
    assert_eq!(
        execution::basic(b"robot:example").unwrap().as_str(),
        "cm9ib3Q6ZXhhbXBsZQ=="
    );
    assert!(execution::basic(b"robot:\n").is_err());
    assert!(execution::basic(b"no-separator").is_err());
    let lines =
        execution::parse(&manifest::ResponseFormat::Ndjson, "{\"i\":1}\n{\"i\":2}\n").unwrap();
    assert_eq!(lines["items"].as_array().unwrap().len(), 2);
    assert!(execution::parse(&manifest::ResponseFormat::Ndjson, "{\"i\":1}\nwrong").is_err());
    let many = "{}\n".repeat(1001);
    assert!(execution::parse(&manifest::ResponseFormat::Ndjson, &many).is_err());
}

#[test]
fn addon_manifest_validates_declared_settings_schema() {
    let base = |settings: Value| {
        let mut b = bundle("addon", "Monitor");
        b["manifest"]["packageId"] = json!("monitor");
        b["manifest"]["settings"] = settings;
        serde_json::from_value::<manifest::Bundle>(b)
    };
    let good = base(json!([
        {"key": "enabled", "label": "Enabled", "kind": "boolean", "default": true},
        {"key": "mode", "label": "Mode", "kind": "enum", "choices": ["fast", "deep"], "default": "fast"},
        {"key": "interval", "label": "Interval", "kind": "integer", "min": 5, "max": 60, "default": 15},
        {"key": "webhook", "label": "Webhook", "kind": "string", "default": ""}
    ]))
    .unwrap();
    good.validate().unwrap();
    let manifest::Content::Addon { settings, .. } = &good.manifest.content else {
        panic!("expected addon");
    };
    assert_eq!(settings.len(), 4);
    for bad in [
        json!([
            {"key": "dup", "label": "One", "kind": "boolean", "default": false},
            {"key": "dup", "label": "Two", "kind": "boolean", "default": true}
        ]),
        json!([{"key": "bad key", "label": "Bad", "kind": "boolean", "default": false}]),
        json!([{"key": "mode", "label": "Mode", "kind": "enum", "choices": ["a", "b"], "default": "c"}]),
        json!([{"key": "interval", "label": "Interval", "kind": "integer", "min": 5, "max": 10, "default": 11}]),
        json!([{"key": "flag", "label": "Flag", "kind": "boolean", "choices": ["yes"], "default": true}]),
    ] {
        let parsed = base(bad.clone());
        assert!(
            parsed.map(|b| b.validate().is_err()).unwrap_or(true),
            "{bad}"
        );
    }
}

#[test]
fn registry_installations_are_independent_per_organization() {
    let dir = tempfile::tempdir().unwrap();
    let install = |org: &str, name: &str| {
        request(dir.path(), json!({
            "op":"install","context":{"organization":org},"origin":"git:https://example.invalid/registry",
            "bundle":bundle("connector", name)
        })).unwrap()
    };
    let a = install("personal", "Personal");
    let b = install("work", "Work");
    assert_ne!(a["id"], b["id"]);
    assert_eq!(install("personal", "Revised")["id"], a["id"]);
    let items = request(
        dir.path(),
        json!({"op":"list","context":{"organization":"work"}}),
    )
    .unwrap();
    assert_eq!(items, json!([b]));
}

#[test]
fn registry_recommended_packages_pin_the_reviewed_commit_and_paths() {
    let raw: Value =
        serde_json::from_str(include_str!("../../../marketplace/recommended.json")).unwrap();
    let list = |data| {
        market::handle_with_recommended(
            market::Market::Recommended,
            || Ok(data),
            |_, _, _| panic!("unexpected checkout"),
        )
    };
    let catalog = list(raw.clone()).unwrap();
    assert_eq!(catalog["schemaVersion"], 1);
    let packages = catalog["packages"].as_array().unwrap();
    let expected = [
        (
            "1cdf423b-5ff3-5006-92e7-fd1871cc814c",
            "BytePlus video",
            "packages/byteplus-video",
        ),
        (
            "331538c9-2bb7-5a5f-9ed3-2451ed702b82",
            "MiniMax image and video",
            "packages/minimax-creative",
        ),
        (
            "adf954f0-d67e-55db-b81c-e6b3b78ea021",
            "Mureka music",
            "packages/mureka-music",
        ),
        (
            "dff52e9d-7c8a-572b-9217-c4beb8cea3cf",
            "Seedance video",
            "packages/seedance-video",
        ),
        (
            "eea2a960-887d-4cb2-91ad-15ca7d6b887f",
            "Open-Meteo forecast",
            "packages/weather-forecast",
        ),
    ];
    assert_eq!(packages.len(), expected.len());
    assert_eq!(catalog["name"], "Recommended packages");
    for (package, (id, name, path)) in packages.iter().zip(expected) {
        assert_eq!(package["packageId"], id);
        assert_eq!(package["name"], name);
        assert_eq!(
            package["repository"],
            "https://github.com/NariP/t2e-registry"
        );
        assert_eq!(
            package["commit"],
            "80fff4c4892685cb80c75b75694864e1909ce325"
        );
        assert_eq!(package["path"], path);
    }
    let mut bad = raw;
    bad["packages"][0]["path"] = json!("packages/../outside");
    assert!(list(bad).is_err());
}

#[test]
fn registry_subpaths_are_bounded_relative_git_paths() {
    for bad in [
        "../etc",
        "/abs",
        r"a\b",
        "",
        "a//b",
        ".",
        "a/..",
        "a/./b",
        "a/",
        " a",
        "a ",
        "a b",
        "a:b",
        "a\0b",
        "a\nb",
        "a%2fb",
        "한글",
        &"a".repeat(257),
    ] {
        assert!(git::validate_subpath(bad).is_err(), "{bad:?}");
    }
    for valid in ["packages/sample-1.2_A", &"x".repeat(256)] {
        assert_eq!(git::validate_subpath(valid).unwrap(), valid);
    }
}

fn collect_slack(target: &str, mut send: impl FnMut(&str, &str) -> Result<Value, String>) -> Value {
    let plan = comment_plan();
    comment_call(
        "slack",
        &plan,
        "collect",
        &json!({"target":target}),
        &mut |call| {
            assert_eq!(call.url.host_str(), Some("slack.com"));
            assert_eq!(call.organization, plan.organization);
            assert_eq!(call.account, plan.account);
            let param = |name| {
                call.url
                    .query_pairs()
                    .find(|(key, _)| key == name)
                    .map(|(_, v)| v.into_owned())
                    .unwrap_or_default()
            };
            let path = call.url.path();
            let arg = match path {
                "/api/users.info" => {
                    assert_eq!(call.method, "GET");
                    assert_eq!(call.url.query_pairs().count(), 1);
                    param("user")
                }
                "/api/search.messages" => param("query"),
                "/api/conversations.history" => {
                    assert_eq!(param("channel"), target);
                    param("cursor")
                }
                "/api/auth.test" => String::new(),
                _ => panic!("unexpected Slack call"),
            };
            send(path, &arg)
        },
    )
    .unwrap()
}

#[test]
fn slack_personal_resolves_direct_and_discussion_mentions_once_including_self() {
    let mut lookups = Vec::new();
    let now = COMMENTS_READ_AT;
    let row = |offset: i64, user: &str, text: &str| {
        json!({
            "ts":format!("{}.1",now-offset),"channel":{"id":"C00000001"},"user":user,"text":text
        })
    };
    let data = collect_slack("", |path, arg| match path {
        "/api/auth.test" => Ok(json!({"ok":true,"user_id":"U00000001"})),
        "/api/users.info" => {
            lookups.push(arg.to_owned());
            let profile = match arg {
                "U00000001" => json!({"profile":{"display_name":"Self"}}),
                "U00000002" => json!({"profile":{"display_name":"  민지  ","real_name":"Other"}}),
                "W00000003" => json!({"profile":{"display_name":"U00000003","real_name":"Robin"}}),
                "U00000004" => json!({"real_name":"Lee"}),
                _ => panic!("unexpected user"),
            };
            Ok(json!({"ok":true,"user":profile}))
        }
        "/api/search.messages" => {
            let rows = if arg.starts_with("<@") {
                vec![row(1, "U00000002", "안녕 <@U00000001> <@W00000003|old>")]
            } else if arg.starts_with("from:me") {
                vec![row(6, "U00000001", "Post")]
            } else if arg.starts_with("in:") {
                let mut reply = row(2, "W00000003", "<@U00000002> <@U00000004>");
                reply["thread_ts"] = json!(format!("{}.1", now - 3));
                vec![reply, row(3, "U00000002", "<@U00000001>")]
            } else {
                vec![]
            };
            Ok(json!({"ok":true,"messages":{"matches":rows}}))
        }
        _ => panic!("unexpected request"),
    });
    lookups.sort();
    assert_eq!(
        lookups,
        ["U00000001", "U00000002", "U00000004", "W00000003"]
    );
    let rows = &data["messages"];
    assert_eq!(rows[0]["senderName"], "민지");
    assert_eq!(rows[0]["text"], "안녕 @Self @Robin");
    assert_eq!(rows[1]["discussion"], true);
    assert_eq!(rows[1]["senderName"], "Robin");
    assert_eq!(rows[1]["text"], "@민지 @Self\n@Robin @민지 @Lee");
}

#[test]
fn slack_channel_resolves_across_pages_and_caches_failed_lookups() {
    let mut lookups = Vec::new();
    let data = collect_slack("C00000001", |path, arg| match (path, arg) {
        ("/api/conversations.history", "") => Ok(json!({"ok":true,"messages":[
            {"user":"U00000001","username":"fallback","text":"<@W00000002|old> <@U00000003|별명> <#C00000001> <@bad>"},
        ],"response_metadata":{"next_cursor":"next"}})),
        ("/api/conversations.history", "next") => Ok(json!({"ok":true,"messages":[
            {"user":"W00000002","text":"<@U00000001><@U00000003>"},
            {"user":"U00000003","username":"W00000002","bot_profile":{"name":"Build"},"text":"<@U00000003|U00000003>"}
        ]})),
        ("/api/users.info", id) => {
            lookups.push(id.to_owned());
            match id {
                "U00000001" => Ok(
                    json!({"ok":true,"user":{"profile":{"display_name":"W00000001","real_name":"bad\nname"},"real_name":"x".repeat(120),"name":"Ada"}}),
                ),
                "W00000002" => Ok(json!({"ok":true,"user":{"real_name":"Lin","name":"other"}})),
                "U00000003" => Err("unavailable".into()),
                _ => panic!("invalid mention requested"),
            }
        }
        _ => panic!("unexpected request"),
    });
    lookups.sort();
    assert_eq!(lookups, ["U00000001", "U00000003", "W00000002"]);
    let rows = &data["messages"];
    assert_eq!(rows[0]["senderName"], "Ada");
    assert_eq!(rows[0]["text"], "@Lin @별명 <#C00000001> <@bad>");
    assert_eq!(rows[1]["senderName"], "Lin");
    assert_eq!(rows[1]["text"], "@Ada<@U00000003>");
    assert_eq!(rows[2]["senderName"], "Build");
    assert_eq!(rows[2]["text"], "<@U00000003|U00000003>");
}

#[test]
fn slack_missing_scope_stops_profile_calls_but_keeps_message_names() {
    for target in ["", "C00000001"] {
        let mut calls = 0;
        let ts = COMMENTS_READ_AT;
        let rows = json!([
            {"ts":format!("{ts}.1"),"channel":{"id":"C00000001"},"user":"U00000002","username":"Reporter","bot_profile":{"name":"Other"},"text":"<@W00000004|Robin>"},
            {"ts":format!("{ts}.2"),"channel":{"id":"C00000001"},"user":"U00000003","username":"  ","bot_profile":{"name":"Alerts"},"text":"update"}
        ]);
        let data = collect_slack(target, |path, _| match path {
            "/api/auth.test" => Ok(json!({"ok":true,"user_id":"U00000001"})),
            "/api/search.messages" => Ok(json!({"ok":true,"messages":{"matches":rows}})),
            "/api/conversations.history" => Ok(json!({"ok":true,"messages":rows})),
            "/api/users.info" => {
                calls += 1;
                Ok(json!({"ok":false,"error":"missing_scope"}))
            }
            _ => panic!("unexpected request"),
        });
        assert_eq!(calls, 1);
        assert_eq!(data["messages"][0]["senderName"], "Reporter");
        assert_eq!(data["messages"][0]["text"], "@Robin");
        assert_eq!(data["messages"][1]["senderName"], "Alerts");
    }
}

#[test]
fn slack_profile_budget_counts_failed_lookups_and_the_personal_seed() {
    for target in ["C00000001", ""] {
        let mut calls = 0;
        let mentions = (1..=45).map(|i| format!("<@U{i:08}>")).collect::<String>();
        let ts = COMMENTS_READ_AT;
        let rows = json!([{"user":"U00000001","channel":{"id":"C00000001"},"ts":format!("{ts}.1"),"text":mentions}]);
        let data = collect_slack(target, |path, _| match path {
            "/api/auth.test" => Ok(json!({"ok":true,"user_id":"U00000099"})),
            "/api/search.messages" => Ok(json!({"ok":true,"messages":{"matches":rows}})),
            "/api/conversations.history" => Ok(json!({"ok":true,"messages":rows})),
            "/api/users.info" => {
                calls += 1;
                Ok(json!({"ok":false,"error":"user_not_found"}))
            }
            _ => panic!("unexpected request"),
        });
        assert_eq!(calls, 40);
        assert_eq!(data["messages"][0]["text"], mentions);
    }
}

#[test]
fn gmail_reads_full_mime_and_includes_starred_and_recruiting_candidates() {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    let mut query = String::new();
    let mut formats = vec![];
    let data=run_mail(&gmail_base(),"unread",&json!({}),&mut |call|{
        if call.url.path().ends_with("messages") {
            query=call.url.query_pairs().find(|(k,_)|k=="q").unwrap().1.into_owned();
            return Ok(json!({"messages":[{"id":"a"},{"id":"b"}]}));
        }
        formats.push(call.url.query_pairs().find(|(k,_)|k=="format").unwrap().1.into_owned());
        let text=|s:&str|URL_SAFE_NO_PAD.encode(s.as_bytes());
        let html=json!({"mimeType":"text/html","body":{"data":text("<style>hide</style><p>채용 &amp; 면접</p><script>hidden</script>")}});
        if call.url.path().ends_with("/a") {
            return Ok(json!({"id":"a","snippet":"short","labelIds":["STARRED"],"payload":{"parts":[html,{"parts":[{"mimeType":"text/plain","body":{"data":text("전체 내용 금요일까지")}}]},{"filename":"private.txt","mimeType":"text/plain","body":{"data":text("attachment")}}]}}));
        }
        Ok(json!({"id":"b","payload":{"parts":[{"mimeType":"text/plain","body":{"data":text("HTML 지원")}},html]}}))
    }).unwrap();
    assert_eq!(formats, ["full", "full"]);
    assert!(query.contains("채용") && query.contains("recruiter") && query.contains("is:starred"));
    assert_eq!(data["messages"][0]["important"], true);
    assert_eq!(data["messages"][0]["body"], "전체 내용 금요일까지");
    assert_eq!(data["messages"][1]["body"], "채용 & 면접");
}

#[test]
fn personal_search_reports_only_my_reply_coordinates_including_dms() {
    let data = collect_slack("", |path, arg| match path {
        "/api/auth.test" => Ok(json!({"ok":true,"user_id":"U00000001"})),
        "/api/users.info" => Ok(json!({"ok":true,"user":{}})),
        "/api/search.messages" if arg.starts_with("from:me") => {
            Ok(json!({"ok":true,"messages":{"matches":[
                {"user":"U00000001","channel":{"id":"C1"},"ts":"22.0","thread_ts":"20.0","text":"private"},
                {"user":"U00000001","channel":{"id":"D1"},"ts":"23.0"},
                {"user":"U00000002","channel":{"id":"C1"},"ts":"24.0"}
            ]}}))
        }
        "/api/search.messages" => Ok(json!({"ok":true,"messages":{"matches":[]}})),
        _ => panic!("unexpected call"),
    });
    assert_eq!(
        data["ownReplies"],
        json!([{"channel":"C1","root":"20.0","ts":"22.0"},{"channel":"D1","root":"23.0","ts":"23.0"}])
    );
}

#[test]
fn workflow_definition_validates_tools_and_previous_step_ids() {
    let dir = tempfile::tempdir().unwrap();
    let mut value = bundle("workflow", "Example");
    value["manifest"]["inputs"] = json!({"items":{"type":"list","label":"Items"}});
    value["manifest"]["steps"] = json!([
        {"id":"read","do":"sessions","each":"{{inputs.items}}","input":{"query":"{{item.query}}"}},
        {"id":"review","check":"{{steps.read.results}}","redo":"read"}
    ]);
    let preview = |bundle: Value| request(dir.path(), json!({"op":"preview","bundle":bundle}));
    assert_eq!(preview(value.clone()).unwrap(), value);
    for invalid in [
        json!({"id":"read","do":"sessions","input":{}}),
        json!({"id":"other","do":"missing","input":{}}),
        json!({"id":"other","do":"sessions","input":{"query":"{{steps.other.name}}"}}),
        json!({"id":"other","do":"sessions","input":{"query":"{{inputs.missing}}"}}),
        json!({"id":"other","check":"{{steps.read.results}}","redo":"missing"}),
    ] {
        let mut changed = value.clone();
        changed["manifest"]["steps"][1] = invalid;
        let error = preview(changed).unwrap_err();
        assert!(error.contains("other") || error.contains("read"), "{error}");
    }
    assert!(preview(bundle("workflow", "Legacy")).is_ok());
}

#[test]
fn weather_declaration_validates_origins_and_auth() {
    let load = |v: &Value| crate::artifacts::services::parse(v);
    let mut data: Value =
        serde_json::from_str(include_str!("../../declarations/services/open-meteo.json")).unwrap();
    assert!(load(&data).is_ok());
    for kind in ["bearer", "basic", "oauth2Loopback", "interactive", "poppy"] {
        data["auth"] = json!({"kind":kind});
        let parsed = load(&data).unwrap();
        assert!(parsed.requires_auth());
        assert!(parsed
            .request(
                "places",
                json!({"query":"Seoul","language":"en"}),
                |_| panic!("sent credentials")
            )
            .is_err());
    }
    data["auth"] = json!({"kind":"header"});
    assert!(load(&data).is_err());
    data["auth"]["header"] = json!("X-Token");
    assert!(load(&data).is_ok());
    data["auth"] = json!({"kind":"unknown"});
    assert!(load(&data).is_err());
    data["auth"]["kind"] = json!("none");
    let mut broken = data.clone();
    broken["does"]["weather"]["forecast"]["inputs"]["latitude"]["min"] = json!(91);
    assert!(load(&broken).is_err());
    data["origins"][1] = json!("http://unsafe.example");
    assert!(load(&data).is_err());
}

#[test]
fn synthetic_weather_maps_both_endpoints() {
    let mut data: Value =
        serde_json::from_str(include_str!("../../declarations/services/open-meteo.json")).unwrap();
    data["origins"] = json!(["https://cities.example", "https://sky.example"]);
    let w = &mut data["does"]["weather"];
    w["places"]["each"] = json!("/cities");
    w["places"]["fields"]["name"] = json!("/town");
    w["forecast"]["current"]["temperature"] = json!("/now/c");
    w["forecast"]["daily"]["date"] = json!("/days");
    let service = crate::artifacts::services::parse(&data).unwrap();
    let places = service
        .request("places", json!({"query":"Town","language":"en"}), |r| {
            assert_eq!(r.url.host_str(), Some("cities.example"));
            Ok(json!({"cities":[{"town":"Town","latitude":1,"longitude":2,"id":3}]}))
        })
        .unwrap();
    assert_eq!(
        places,
        json!({"places":[{"name":"Town","latitude":1,"longitude":2,"id":3,"country":null,"admin":null}]})
    );
    let forecast = service
        .request("forecast", json!({"latitude":1,"longitude":2}), |r| {
            assert_eq!(r.url.host_str(), Some("sky.example"));
            Ok(json!({"now":{"c":17},"days":["2026-12-09"]}))
        })
        .unwrap();
    assert_eq!(
        forecast,
        json!({"current":{"temperature":17,"apparentTemperature":null,"windSpeed":null,"conditionCode":null},"daily":[{"date":"2026-12-09","minTemperature":null,"maxTemperature":null,"precipitationProbability":null}]})
    );
}

#[test]
fn isolated_feeds_block_external_network() {
    for (id, endpoint) in [
        ("slack", "https://slack.com/api/conversations.history"),
        ("telegram", "https://telegram.org/unread"),
    ] {
        let mut plan = comment_plan();
        plan.url = url::Url::parse(endpoint).unwrap();
        plan.body = Some(json!({"target":"C123"}));
        let result = crate::artifacts::services::by_id(id).unwrap().execute(
            plan,
            "collect",
            1700000000,
            |call| {
                if id == "telegram" {
                    assert_eq!(call.method,"MTPROTO");
                    return crate::artifacts::telegram::collect(
                       br#"{"type":"t2e.telegram.v1","session":"fixture","consent":{"direct":false,"peers":["C123"]}}"#,call);
                }
                super::execution::send_http(call, None)
            },
        );
        assert!(result.unwrap_err().contains("blocked"));
    }
}

#[test]
fn legacy_mail_and_schedule_use_declared_actions() {
    for (provider, id) in [
        ("googleGmail", "google-gmail"),
        ("googleCalendar", "google-calendar"),
    ] {
        let mut input = gmail_bundle();
        input["manifest"]["provider"] = json!(provider);
        let parsed: manifest::Bundle = serde_json::from_value(input.clone()).unwrap();
        let output = serde_json::to_value(parsed).unwrap();
        assert_eq!(output["manifest"]["service"], id);
        assert!(output["manifest"]["provider"].is_null());
        let spec = crate::artifacts::services::by_id(id).unwrap();
        assert_eq!(crate::artifacts::services::legacy_id(provider), Some(id));
        assert!(spec.accepts(&manifest::Auth::Bearer));
        assert_eq!(input["manifest"]["provider"], provider);
    }
}

fn run_capability(
    id: &str,
    base: &super::execution::HttpAction,
    action: &str,
    args: &Value,
    request_id: Uuid,
    send: &mut impl FnMut(&super::execution::HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let service = crate::artifacts::services::by_id(id)?;
    let mut plan = base.clone();
    plan.body = Some(args.clone());
    crate::artifacts::services::run(Path::new("."), request_id, service, plan, action, send)
}

fn run_mail(
    base: &super::execution::HttpAction,
    action: &str,
    args: &Value,
    send: &mut impl FnMut(&super::execution::HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    run_capability("google-gmail", base, action, args, Uuid::nil(), send)
}

fn run_schedule(
    base: &super::execution::HttpAction,
    action: &str,
    args: &Value,
    request_id: Uuid,
    send: &mut impl FnMut(&super::execution::HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    run_capability("google-calendar", base, action, args, request_id, send)
}
