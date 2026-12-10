use serde_json::{json, Value};
use t2e::organizations::connector::authorize_reference;
use url::Url;
#[test]
fn host_rechecks_pinned_origin_allowed_org_service_current_default_and_revocation() {
    let mut s = json!({"organizations":[{"id":"personal"},{"id":"work"}],"accounts":[{"id":"a","scope":["work"],"service":"mail"},{"id":"b","scope":["work"],"service":"mail"}],"defaults":[],"connectorBindings":[]});
    let url = Url::parse("https://mail.example.invalid/messages").unwrap();
    let ask = |s: &Value, account: Option<&str>| {
        authorize_reference(s, "work", "local-one", &url, account, true)
    };
    assert!(ask(&s, Some("a")).is_err());
    s["connectorBindings"] = json!([{"organization":"work","connectorId":"local-one","origin":"https://mail.example.invalid","service":"mail"}]);
    assert!(ask(&s, Some("a")).is_err());
    s["defaults"] = json!([{"org":"work","service":"mail","account":"b"}]);
    assert_eq!(ask(&s, Some("b")).unwrap().as_deref(), Some("b"));
    assert!(ask(&s, Some("a")).is_err());
    s["connectorBindings"][0]["keyId"] = json!("a");
    assert_eq!(ask(&s, Some("a")).unwrap().as_deref(), Some("a"));
    assert!(authorize_reference(
        &s,
        "work",
        "local-one",
        &Url::parse("https://wrong.example.invalid").unwrap(),
        Some("a"),
        false
    )
    .is_err());
    assert!(authorize_reference(&s, "personal", "local-one", &url, Some("a"), true).is_err());
    s["accounts"][0]["scope"] = json!([]);
    assert!(ask(&s, Some("a")).is_err());
    assert!(authorize_reference(&s, "work", "other", &url, None, false)
        .unwrap()
        .is_none());
}
