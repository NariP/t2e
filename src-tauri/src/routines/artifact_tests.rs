use super::*;
use serde_json::json;

#[test]
fn a_scheduled_reference_sees_renamed_shared_source_until_grant_is_revoked() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let id = Uuid::new_v4();
    let call = |req| crate::artifacts::handle(root, req).unwrap();
    let source = json!({"manifest":{"schemaVersion":1,"packageId":"daily","kind":"workflow","name":"Report","version":"1.0.0","steps":["Collect"]},"files":{}});
    let personal = json!({"organization":"personal"});
    let work = json!({"organization":"staff","project":"marketing"});
    call(json!({"op":"create","context":personal,"requestId":id,"bundle":source}));
    call(json!({"op":"share","id":id,"context":personal,"revision":1,"grants":[work]}));
    let saved = Reference {
        id,
        organization: "staff".into(),
        project: Some("marketing".into()),
    };
    assert!(resolve(root, "staff", Some("marketing"), &saved)
        .unwrap()
        .contains("Collect"));
    assert!(resolve(root, "staff", Some("other"), &saved).is_err());
    let mut edit = source;
    edit["manifest"]["name"] = json!("Weekly");
    edit["manifest"]["steps"] = json!(["Show weekly total"]);
    call(json!({"op":"edit","context":work,"id":id,"revision":2,"bundle":edit}));
    let fresh = resolve(root, "staff", Some("marketing"), &saved).unwrap();
    assert!(fresh.contains("Weekly"));
    assert!(fresh.contains("Show weekly total"));
    call(json!({"op":"copy","id":id,"context":work,"requestId":Uuid::new_v4()}));
    call(json!({"op":"share","id":id,"context":personal,"revision":3,"grants":[]}));
    assert!(resolve(root, "staff", Some("marketing"), &saved)
        .unwrap_err()
        .contains("scope"));
}
