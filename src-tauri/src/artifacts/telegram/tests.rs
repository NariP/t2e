use super::*;
use serde_json::json;
#[test]
fn account_flow_binds_consent_to_org_and_connector_and_keeps_session_out_of_responses() {
    let root = tempfile::tempdir().unwrap();
    let connector = Uuid::new_v4();
    let scope = json!({"organization":"personal"});
    let item = json!({"manifest":{"schemaVersion":1,"packageId":"telegram","name":"Telegram","version":"1.0.0","kind":"connector","provider":"telegram","baseUrl":"https://telegram.org","requiresAuth":true,"actions":[{"id":"collect","title":"Unread","operation":"read","path":"/unread"}]},"files":{}});
    super::super::handle(
        root.path(),
        json!({"op":"create","requestId":connector,"context":scope,"bundle":item}),
    )
    .unwrap();
    let logins = Logins::default();
    let mut sealed = vec![];
    let run = |operation: &str, _connection: &Value, _answer: &str| {
        Ok(match operation {
            "begin" => json!({"stage":"code","phoneCodeHash":"test-hash","session":"native-only"}),
            "code" => json!({"stage":"password","session":"native-only"}),
            "password" => {
                json!({"stage":"consent","session":"native-only","choices":[{"peer":"channel:7","title":"Build"}]})
            }
            _ => panic!("unexpected operation"),
        })
    };
    let mut call = |org: &str, action: Value| {
        logins.handle(
            root.path(),
            org,
            connector,
            serde_json::from_value(action).unwrap(),
            run,
            |_, secret| {
                sealed.push(secret.to_vec());
                Ok(())
            },
        )
    };
    let state=call("personal",json!({"kind":"begin","label":"Test","apiId":123,"apiHash":"a".repeat(32),"phone":"+15555555555"})).unwrap();
    let id = &state["id"];
    assert_eq!(state["stage"], "code");
    assert!(!state.to_string().contains("native-only"));
    assert!(call("other", json!({"kind":"answer","id":id,"value":"12345"})).is_err());
    let next = call("personal", json!({"kind":"answer","id":id,"value":"12345"})).unwrap();
    assert_eq!(next["stage"], "password");
    let choices = call(
        "personal",
        json!({"kind":"answer","id":id,"value":"synthetic"}),
    )
    .unwrap();
    assert_eq!(choices["choices"][0]["peer"], "channel:7");
    assert!(call(
        "personal",
        json!({"kind":"consent","id":id,"direct":false,"peers":["unknown:8"]})
    )
    .is_err());
    let saved = call(
        "personal",
        json!({"kind":"consent","id":id,"direct":false,"peers":["channel:7"]}),
    )
    .unwrap();
    assert_eq!(saved["stage"], "ready");
    assert_eq!(sealed.len(), 1);
    let capsule: Value = serde_json::from_slice(&sealed[0]).unwrap();
    assert_eq!(capsule["session"], "native-only");
    assert_eq!(capsule["consent"]["peers"], json!(["channel:7"]));
    assert!(capsule.get("phone").is_none());
    assert!(limit_consent(&capsule["consent"], Some("channel:999")).is_err());
    assert_eq!(
        limit_consent(&capsule["consent"], Some("channel:7")).unwrap(),
        capsule["consent"]
    );
    assert!(limit_consent(&capsule["consent"], Some("direct")).is_err());
}
