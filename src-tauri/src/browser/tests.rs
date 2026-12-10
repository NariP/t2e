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
fn browser_publish_receipt_preserves_uncertain_delivery_and_never_repeats_a_ticket() {
    use std::cell::Cell;
    let root = tempfile::tempdir().unwrap();
    let db = crate::workspace::model::database(root.path()).unwrap();
    let ticket = Uuid::new_v4();
    let count = Cell::new(0);
    let attempt = || {
        count.set(count.get() + 1);
        Err("Tab navigated before acknowledgement".into())
    };
    for _ in 0..2 {
        let value =
            page::publish(&db, "acme", ticket, "https://site.example.test", attempt).unwrap();
        assert_eq!(value["state"], "uncertain");
    }
    assert_eq!(count.get(), 1);
    assert_eq!(
        page::receipts(&db, "acme")
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(page::receipts(&db, "other")
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());
    let next = Uuid::new_v4();
    assert_eq!(
        page::publish(&db, "acme", next, "https://site.example.test", || Ok(
            json!({"ok":true,"submitted":true})
        ))
        .unwrap()["state"],
        "dispatched"
    );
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
