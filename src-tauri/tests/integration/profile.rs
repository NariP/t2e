use std::{fs, path::PathBuf};

use serde_json::json;
use t2e::profile::ProfileRoot;

#[test]
fn isolated_profiles_survive_restart_without_inheriting_another_profile() {
    let temp = tempfile::tempdir().unwrap();
    let one = temp.path().join("one");
    let two = temp.path().join("two");
    let a = ProfileRoot::open(one.clone()).unwrap();
    let b = ProfileRoot::open(two).unwrap();
    assert_eq!(a.read("onboarding").unwrap(), None);
    a.write("onboarding", &json!({"language":"ko"})).unwrap();
    assert_eq!(
        ProfileRoot::open(one).unwrap().read("onboarding").unwrap(),
        Some(json!({"language":"ko"}))
    );
    assert_eq!(b.read("onboarding").unwrap(), None);
}

#[test]
fn profile_sections_cannot_escape_their_directory() {
    let temp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(temp.path().join("a")).unwrap();
    for invalid in ["", "../outside", "aa/bb", "/tmp/external", "."] {
        assert!(root.write(invalid, &json!("x")).is_err());
        assert!(root.read(invalid).is_err());
    }
    assert!(!temp.path().join("outside.json").exists());
    assert!(ProfileRoot::open(PathBuf::from("relative")).is_err());
}

#[test]
fn corrupt_state_is_reported_instead_of_silently_reset() {
    let temp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(temp.path().join("profile")).unwrap();
    root.write("language", &json!("ko")).unwrap();
    fs::write(root.0.join("settings/language.json"), "{").unwrap();
    assert!(root.read("language").is_err());
}

#[test]
fn hidden_lists_accept_only_text_ids_and_a_refused_save_changes_nothing() {
    let temp = tempfile::tempdir().unwrap();
    let root = ProfileRoot::open(temp.path().join("profile")).unwrap();
    let saved = json!({"privacy":{"enabled":true,"organizations":["work"],"bots":[]}});
    root.save("preferences", &saved).unwrap();
    for broken in [
        json!({"privacy":{"enabled":true,"organizations":["work",null],"bots":[]}}),
        json!({"privacy":{"enabled":true,"organizations":[],"bots":[7]}}),
        json!({"privacy":{"enabled":true,"organizations":"work","bots":[]}}),
        json!({"privacy":{"enabled":true,"organizations":[],"bots":null}}),
    ] {
        assert!(root.save("preferences", &broken).is_err(), "{broken}");
        assert_eq!(root.read("preferences").unwrap(), Some(saved.clone()));
    }
    for allowed in [
        json!({"theme":"dark"}),
        json!({"privacy":{"enabled":false}}),
    ] {
        root.save("preferences", &allowed).unwrap();
        assert_eq!(root.read("preferences").unwrap(), Some(allowed));
    }
    root.save("onboarding", &json!({"privacy":{"bots":[null]}}))
        .unwrap();
}
