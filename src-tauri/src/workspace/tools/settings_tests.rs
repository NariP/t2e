use crate::workspace::model::{self, database};
use serde_json::{json, Value};

fn run(root: &std::path::Path, args: Value) -> Value {
    let mut db = database(root).unwrap();
    let project = model::mutate(
        &mut db,
        serde_json::from_value(json!({"kind":"connectProject","path":root,"org":"personal"}))
            .unwrap(),
    )
    .unwrap();
    let thread = model::mutate(
        &mut db,
        serde_json::from_value(
            json!({"kind":"newThread","space":project["id"],"title":"Settings"}),
        )
        .unwrap(),
    )
    .unwrap();
    let options =
        serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
    crate::workspace::tools::call(
        &crate::workspace::tools::Context {
            db: &db,
            root,
            thread: thread["id"].as_str().unwrap(),
            options: &options,
            notify: &|_| {},
            read_only: false,
        },
        "settings",
        &args,
    )
}
fn value(root: &std::path::Path, key: &str) -> String {
    run(root, json!({"key":key}))["settings"][0]["value"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn a_rejected_change_leaves_every_setting_in_the_batch_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let failed = run(
        dir.path(),
        json!({"changes":[{"key":"ui.theme","value":"dark"},{"key":"jobs.stall-minutes","value":"0"}]}),
    );
    assert!(failed["error"].as_str().unwrap().contains("멈춤 경고"));
    assert_eq!(value(dir.path(), "ui.theme"), "light");
    assert_eq!(value(dir.path(), "jobs.stall-minutes"), "30");
    assert!(crate::profile::ProfileRoot(dir.path().into())
        .read("preferences")
        .unwrap()
        .is_none());
}

#[test]
fn restore_on_launch_cannot_be_turned_on_by_chat_before_remote_access_is_enabled() {
    let dir = tempfile::tempdir().unwrap();
    let refused = run(
        dir.path(),
        json!({"changes":[{"key":"remote.restore","value":"on"}]}),
    );
    assert!(refused["error"]
        .as_str()
        .unwrap()
        .contains("원격 연결을 먼저"));
    assert_eq!(value(dir.path(), "remote.restore"), "off");
}

#[test]
fn unknown_keys_and_uninstalled_add_on_settings_are_refused_with_the_listing_hint() {
    let dir = tempfile::tempdir().unwrap();
    for key in ["nonexistent.key", "addon.pet.window"] {
        let refused = run(dir.path(), json!({"changes":[{"key":key,"value":"on"}]}));
        assert!(refused["error"]
            .as_str()
            .unwrap()
            .contains("Call settings with {}"));
    }
}

#[test]
fn legacy_keys_change_the_same_setting_and_review_runners_stay_distinct() {
    let dir = tempfile::tempdir().unwrap();
    let changed = run(
        dir.path(),
        json!([{"key":"my-agent.theme","value":"dark"},{"key":"t2e.review.second","value":"codex"}]),
    );
    assert_eq!(changed["values"]["ui.theme"], "dark");
    assert_eq!(value(dir.path(), "review.first"), "claude");
    assert_eq!(value(dir.path(), "review.second"), "codex");
    let saved = crate::profile::ProfileRoot(dir.path().into())
        .read("preferences")
        .unwrap()
        .unwrap();
    assert_eq!(saved["theme"], "dark");
}
