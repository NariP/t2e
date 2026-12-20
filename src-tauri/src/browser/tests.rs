use super::*;
#[test]
fn per_org_store_and_tab_label_never_reuse_the_shell_or_another_org() {
    let root = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let a = scope_id(root.path(), "alpha").unwrap();
    assert_eq!(a, scope_id(root.path(), "alpha").unwrap());
    assert_ne!(a, scope_id(root.path(), "beta").unwrap());
    assert_ne!(a, scope_id(other.path(), "alpha").unwrap());
    assert_ne!(a, ProfileRoot(root.path().into()).webview_id());
    let id = uuid::Uuid::new_v4();
    assert_ne!(
        tab_label(a, id),
        tab_label(scope_id(root.path(), "beta").unwrap(), id)
    );
    assert_ne!(tab_label(a, id), "main");
    for org in ["", " ", "a\0b"] {
        assert!(scope_id(root.path(), org).is_err());
    }
}
#[test]
fn pages_have_only_web_navigation_and_valid_visible_geometry() {
    for raw in [
        "file:///etc/hosts",
        "javascript:alert(1)",
        "data:text/plain,hello",
        "https://user:secret@example.test",
        "tauri://localhost",
        "http://ipc.localhost/a",
        "http://tauri.localhost/",
    ] {
        assert!(web_url(raw).is_err(), "{raw}");
    }
    assert!(web_url("https://example.test/page").is_ok());
    assert!(Bounds {
        x: 240.0,
        y: 160.0,
        width: 300.0,
        height: 200.0
    }
    .rect()
    .is_ok());
    assert!(Bounds {
        x: f64::NAN,
        y: 160.0,
        width: 300.0,
        height: 200.0
    }
    .rect()
    .is_err());
    assert!(Bounds {
        x: 0.0,
        y: 0.0,
        width: 0.0,
        height: 0.0
    }
    .rect()
    .is_err());
}
#[test]
fn only_local_app_document_can_navigate_or_invoke_from_the_shell() {
    for s in ["tauri://localhost/index.html", "http://tauri.localhost/"] {
        assert!(shell_navigation(&url::Url::parse(s).unwrap(), false));
    }
    for s in [
        "https://example.test/",
        "tauri://somewhere-else",
        "http://127.0.0.1:1432/",
        "https://tauri.localhost.evil.test/",
    ] {
        assert!(!shell_navigation(&url::Url::parse(s).unwrap(), true));
    }
    assert!(!shell_navigation(
        &url::Url::parse("http://127.0.0.1:1431").unwrap(),
        false
    ));
    assert!(shell_navigation(
        &url::Url::parse("http://127.0.0.1:1431").unwrap(),
        true
    ));
}

#[test]
fn p78_builtin_actions_exclude_upload_and_publication() {
    for input in [
        json!({"kind":"chooseFile", "started":1}),
        json!({"kind":"publish","started":1,"ticket":Uuid::new_v4()}),
    ] {
        assert!(serde_json::from_value::<page::Action>(input).is_err());
    }
    for input in [
        json!({"kind":"inspect"}),
        json!({"kind":"button","started":1,"label":"Next"}),
        json!({"kind":"search","started":1,"text":"example"}),
        json!({"kind":"scroll","started":1,"direction":"down"}),
        json!({"kind":"link","started":1,"target":"https://example.test"}),
    ] {
        assert!(serde_json::from_value::<page::Action>(input).is_ok());
    }
}

#[test]
fn browser_preserves_legacy_receipts_without_exposing_other_organizations() {
    let root = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(root.path()).unwrap();
    assert_eq!(page::receipts(&db, "acme").unwrap(), json!([]));
    db.execute_batch("CREATE TABLE browser_publications(ticket TEXT PRIMARY KEY,org TEXT NOT NULL,origin TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL DEFAULT(unixepoch()));INSERT INTO browser_publications(ticket,org,origin,state,created) VALUES ('1','acme','https://site.example.test','uncertain',1),('2','acme','https://site.example.test','dispatched',2)").unwrap();
    drop(db);
    let db = crate::workspace::model::database(root.path()).unwrap();
    let old = page::receipts(&db, "acme").unwrap();
    assert_eq!(old[0]["state"], "dispatched");
    assert_eq!(old[1]["state"], "uncertain");
    assert_eq!(page::receipts(&db, "other").unwrap(), json!([]));
}
#[test]
fn a_named_login_space_belongs_to_its_organization_whatever_the_add_on() {
    assert_eq!(
        sub_space("player:personal:main").unwrap(),
        Some("personal".to_owned())
    );
    assert_eq!(
        sub_space("notes:team%20a:work").unwrap(),
        Some("team a".to_owned())
    );
    assert_eq!(sub_space("personal").unwrap(), None);
    for bad in [
        "player:personal:",
        "player:a:b:c%3A",
        "Bad!:personal:x",
        "player:x%3Ay:z",
    ] {
        assert!(sub_space(bad).is_err(), "{bad}");
    }
}

#[test]
fn the_built_in_browser_names_the_safari_engine_it_uses() {
    let agent = safari_agent(Some("27.0.1"));
    assert!(
        agent.contains("AppleWebKit/605.1.15") && agent.ends_with("Version/27.0.1 Safari/605.1.15")
    );
    for odd in [None, Some(""), Some("27\r\nX-Other: 1")] {
        assert!(safari_agent(odd).ends_with("Version/26.0 Safari/605.1.15"));
    }
}

#[test]
fn ordinary_tabs_are_silent_until_their_sound_is_turned_on() {
    let label = "sound-test-tab";
    assert!(!super::has_sound("personal", label));
    super::remember_sound(label, true);
    assert!(super::has_sound("personal", label));
    assert!(!super::has_sound("personal", "sound-test-other"));
    super::remember_sound(label, false);
    assert!(!super::has_sound("personal", label));
    assert!(super::has_sound("player:personal:main", label));
}
