use super::*;
use tempfile::tempdir;
#[test]
fn verified_read_connector_refreshes_one_scoped_numeric_value_and_rechecks_revision() {
    let tmp = tempdir().unwrap();
    let root = ProfileRoot(tmp.path().to_owned());
    let mut db = database(&root.0).unwrap();
    let id = uuid::Uuid::new_v4();
    let bundle = json!({"manifest":{"schemaVersion":1,"packageId":"billing","kind":"connector","name":"Billing","version":"1.0.0","baseUrl":"https://billing.example.invalid","actions":[{"id":"credits","title":"Credits","operation":"read","path":"/credits"}]},"files":{}});
    let current = crate::artifacts::handle(
        &root.0,
        json!({"op":"create","requestId":id,"bundle":bundle,"context":{"organization":"org"}}),
    )
    .unwrap();
    let source:Binding=serde_json::from_value(json!({"connector":id,"revision":current["revision"],"action":"credits","account":null,"pointer":"/credits/remaining"})).unwrap();
    edit(
        &mut db,
        "org",
        Action::Record {
            service: "Example".into(),
            value: "18.76".into(),
            unit: "USD".into(),
        },
    )
    .unwrap();
    bind(&root, &db, "org", "Example", &source).unwrap();
    assert!(bind(&root, &db, "other", "Example", &source).is_err());
    let mut count = 0;
    refresh(&root, &mut db, "org", "Example", |call| {
        count += 1;
        assert_eq!(call["action"], "credits");
        Ok(json!({"credits":{"remaining":"12.50"},"unrelated":"secret"}))
    })
    .unwrap();
    assert_eq!(count, 1);
    let balances = list(&db, "org").unwrap();
    assert_eq!(balances[0]["value"], "12.50");
    assert!(!balances.to_string().contains("secret"));
    crate::artifacts::handle(
        &root.0,
        json!({"op":"edit","id":id,"context":{"organization":"org"},"revision":1,"bundle":bundle}),
    )
    .unwrap();
    assert!(refresh(&root, &mut db, "org", "Example", |_| panic!(
        "stale connector called"
    ))
    .is_err());
}
