use super::*;
use crate::remote::store;
use std::cell::Cell;
#[test]
fn mobile_release_ticket_is_bound_to_device_offered_commit_and_current_revision() {
    let root = tempfile::tempdir().unwrap();
    let mut db = crate::workspace::model::database(root.path()).unwrap();
    let phone = |db: &mut Connection, org: &str, write| {
        let (code, _) = store::issue(db, org, write, 100).unwrap();
        let token = store::pair(db, &code, "test phone", 101).unwrap();
        let id: String = db
            .query_row(
                "SELECT id FROM remote_devices WHERE digest=?",
                [store::hash(&token)],
                |r| r.get(0),
            )
            .unwrap();
        (id, token)
    };
    let (d1, one) = phone(&mut db, "work", true);
    let (_, two) = phone(&mut db, "work", true);
    let (_, ro) = phone(&mut db, "work", false);
    let (_, other) = phone(&mut db, "other", true);
    let choice = Choice {
        connector: Uuid::new_v4(),
        revision: 3,
        run_id: "123".into(),
        environment: 5,
        account: Uuid::new_v4().to_string(),
        account_label: "team".into(),
        repository: "owner/repo".into(),
    };
    let id = issue(&mut db, "work", &d1, &choice, "a".repeat(40).as_str(), 102).unwrap();
    let calls = Cell::new(0);
    let send = |call: Value| {
        calls.set(calls.get() + 1);
        assert_eq!(call["requestId"], id.to_string());
        assert_eq!(call["body"]["version"], "a".repeat(40));
        assert_eq!(call["body"]["environment"], 5);
        Ok(json!({"id":121}))
    };
    for wrong in [&two, &ro, &other] {
        assert!(confirm(&mut db, wrong, id, true, 103, |_| Ok(()), send).is_err());
    }
    assert_eq!(calls.get(), 0);
    assert_eq!(
        confirm(&mut db, &one, id, true, 104, |_| Ok(()), send).unwrap()["state"],
        "succeeded"
    );
    assert_eq!(
        confirm(&mut db, &one, id, true, 105, |_| Ok(()), send).unwrap()["state"],
        "succeeded"
    );
    assert_eq!(calls.get(), 1);
    let denied = issue(&mut db, "work", &d1, &choice, &"b".repeat(40), 110).unwrap();
    assert_eq!(
        confirm(&mut db, &one, denied, false, 111, |_| Ok(()), send).unwrap()["state"],
        "denied"
    );
    let stale = issue(&mut db, "work", &d1, &choice, &"b".repeat(40), 115).unwrap();
    assert!(confirm(
        &mut db,
        &one,
        stale,
        true,
        116,
        |_| Err("revision changed".into()),
        send
    )
    .is_err());
    let expired = issue(&mut db, "work", &d1, &choice, &"b".repeat(40), 120).unwrap();
    assert!(confirm(&mut db, &one, expired, true, 420, |_| Ok(()), send).is_err());
    assert_eq!(calls.get(), 1);
    assert!(repo("https://api.github.com", "/repos/org/repo/actions").is_some());
    for (origin, path) in [
        ("https://example.test", "/repos/org/repo/actions"),
        (
            "https://api.github.com",
            "/repos/org/repo/actions/workflows/1/dispatches",
        ),
        ("https://api.github.com", "/repos/org/../actions"),
    ] {
        assert!(repo(origin, path).is_none());
    }
}

#[test]
fn approved_phone_ticket_rechecks_the_installed_connector_and_target_before_one_scoped_provider_write(
) {
    use std::cell::RefCell;
    let tmp = tempfile::tempdir().unwrap();
    let root = ProfileRoot(tmp.path().into());
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../../addons/deployment-dashboard/artifact.json"
    ))
    .unwrap();
    let panel: Value = serde_json::from_str(include_str!(
        "../../../../addons/deployment-dashboard/panels/deployments.json"
    ))
    .unwrap();
    assert!(require(tmp.path()).is_err());
    artifacts::handle(tmp.path(),json!({"op":"install","origin":"local:fixture-release","context":{"organization":"work"},"bundle":{"manifest":manifest,"files":{"panels/deployments.json":panel}}})).unwrap();
    let bundle = json!({"manifest":{"kind":"connector","schemaVersion":1,"packageId":"test-release","version":"1.0.0","name":"Deployments","provider":"deployment","baseUrl":"https://api.github.com","requiresAuth":true,"actions":[{"id":"approve-environment","title":"Approve this waiting run","operation":"create","path":"/repos/owner/repo/actions"}]},"files":{}});
    let entry=artifacts::handle(tmp.path(),json!({"op":"create","context":{"organization":"work"},"requestId":Uuid::new_v4(),"bundle":bundle})).unwrap();
    let connector = Uuid::parse_str(entry["id"].as_str().unwrap()).unwrap();
    let account = Uuid::new_v4().to_string();
    root.write("organizations",&json!({"organizations":[{"id":"work"}],"accounts":[{"id":account,"label":"Team","service":"GitHub","scope":["work"]}],"defaults":[],"connectorBindings":[{"connectorId":connector,"organization":"work","origin":"https://api.github.com","service":"GitHub","keyId":account}]})).unwrap();
    let choice = Choice {
        connector,
        revision: entry["revision"].as_u64().unwrap(),
        run_id: "123".into(),
        environment: 26,
        account,
        account_label: "Team".into(),
        repository: "owner/repo".into(),
    };
    check(&root, "work", &choice).unwrap();
    let mut db = database(tmp.path()).unwrap();
    let (code, _) = store::issue(&mut db, "work", true, 100).unwrap();
    let token = store::pair(&mut db, &code, "phone", 100).unwrap();
    let device = store::devices(&db).unwrap()[0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let commit = "b".repeat(40);
    let ticket = issue(&mut db, "work", &device, &choice, &commit, 102).unwrap();
    let calls = RefCell::new(Vec::new());
    let approved = confirm(
        &mut db,
        &token,
        ticket,
        true,
        105,
        |(org, plan)| check(&root, org, plan),
        |call| {
            artifacts::run_with_transport(&root, call, |http| {
                let path = http.url.path().to_owned();
                assert_eq!(
                    http.url.origin().ascii_serialization(),
                    "https://api.github.com"
                );
                calls.borrow_mut().push((http.method, path.clone()));
                if http.method == "GET" && path.ends_with("/runs/123") {
                    return Ok(json!({"status":"waiting","head_sha":commit}));
                }
                if http.method == "GET" && path.ends_with("/pending_deployments") {
                    return Ok(json!([{"environment":{"id":26},"current_user_can_approve":true}]));
                }
                assert_eq!(http.method, "POST");
                assert!(path.ends_with("/runs/123/pending_deployments"));
                assert_eq!(http.body.as_ref().unwrap()["environment_ids"], json!([26]));
                Ok(json!({}))
            })
        },
    )
    .unwrap();
    assert_eq!(approved["state"], "succeeded");
    assert_eq!(
        calls.borrow().iter().filter(|(m, _)| *m == "POST").count(),
        1
    );
}

#[test]
fn multi_org_deployments_bind_identical_plans_to_separate_organizations() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let token = crate::remote::tests::multi_phone(dir.path(), &mut db);
    let now = store::unix_now();
    let devices = store::devices(&db).unwrap();
    let device = devices[0]["id"].as_str().unwrap();
    let choice = Choice {
        connector: Uuid::new_v4(),
        revision: 1,
        account: "shared".into(),
        account_label: "team".into(),
        repository: "owner/repo".into(),
        run_id: "123".into(),
        environment: 4,
    };
    let commit = "a".repeat(40);
    let a = issue(&mut db, "a", device, &choice, &commit, now).unwrap();
    let b = issue(&mut db, "b", device, &choice, &commit, now).unwrap();
    assert_ne!(a, b);
    assert_eq!(
        issue(&mut db, "b", device, &choice, &commit, now).unwrap(),
        b
    );
    assert!(issue(&mut db, "c", device, &choice, &commit, now).is_err());
    let list = tickets(&db, &token, now).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 2);
    for (org, id) in [("a", a), ("b", b)] {
        assert!(list
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == id.to_string() && item["organization"] == org));
        let outcome = confirm(
            &mut db,
            &token,
            id,
            true,
            now,
            |(owner, _)| {
                assert_eq!(owner, org);
                Ok(())
            },
            |call| {
                assert_eq!(call["context"]["organization"], org);
                Ok(json!({}))
            },
        )
        .unwrap();
        assert_eq!(outcome["state"], "succeeded");
    }
    db.execute(
        "UPDATE remote_deployments SET org='c' WHERE id=?",
        [b.to_string()],
    )
    .unwrap();
    assert_eq!(
        tickets(&db, &token, now).unwrap().as_array().unwrap().len(),
        1
    );
    assert_eq!(
        confirm(
            &mut db,
            &token,
            b,
            true,
            now,
            |_| unreachable!(),
            |_| unreachable!()
        )
        .unwrap_err(),
        "Deployment ticket unavailable on this device"
    );
}
