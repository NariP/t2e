use serde_json::{json, Value};
use t2e::{
    artifacts,
    native_controls::{self, handle, Action},
};
#[test]
fn reviewed_native_window_control_is_one_use_bound_to_selected_process_and_addon() {
    let d = tempfile::tempdir().unwrap();
    let action = |v: Value| serde_json::from_value::<Action>(v).unwrap();
    let mut calls = 0;
    let mut host = |v: &Value| match v["op"].as_str() {
        Some("inspect") => Ok(
            json!({"pid":42,"window":"Calculator","controls":[{"id":"0.1","label":"Clear","role":"AXButton"}]}),
        ),
        Some("press") => {
            assert_eq!(v["pid"], 42);
            assert_eq!(v["label"], "Clear");
            calls += 1;
            Ok(json!({"pressed":true}))
        }
        _ => panic!("unexpected app call"),
    };
    let cmd = || action(json!({"op":"inspect","bundle":"com.apple.calculator"}));
    assert!(handle(d.path(), cmd(), &mut host).is_err());
    artifacts::handle(d.path(),json!({"op":"install","origin":"local:fixture-native","context":null,"bundle":native_controls::bundle()})).unwrap();
    let s = handle(d.path(), cmd(), &mut host).unwrap();
    assert_eq!(s["window"], "Calculator");
    let t = s["ticket"].as_str().unwrap();
    let press = |id| action(json!({"op":"press","ticket":t,"control":id,"confirmed":true}));
    assert!(handle(
        d.path(),
        action(json!({"op":"press","ticket":t,"control":"0.1","confirmed":false})),
        &mut host
    )
    .is_err());
    assert!(handle(d.path(), press("9.9"), &mut host).is_err());
    handle(d.path(), press("0.1"), &mut host).unwrap();
    assert!(handle(d.path(), press("0.1"), &mut host).is_err());
    assert_eq!(calls, 1);
}
