use super::*;
struct Fake;
impl vault::WrappingKey for Fake {
    fn load(&self, _: &Path, _: bool) -> Result<zeroize::Zeroizing<Vec<u8>>> {
        Ok(zeroize::Zeroizing::new(vec![3; 32]))
    }
}
#[test]
fn user_created_logins_never_return_a_secret_or_cross_the_selected_scheme_host_port_and_org() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    let origin = "https://accounts.example.test";
    let cred = Credential {
        username: "fixture-user".into(),
        password: "fixture-secret".into(),
    };
    let id = save(root, "work", origin, "My account", &cred, &Fake).unwrap();
    let list = labels(root, "work", origin).unwrap();
    assert_eq!(list[0]["label"], "My account");
    assert!(!list.to_string().contains("fixture"));
    for (org, site) in [
        ("other", origin),
        ("work", "https://accounts.example.test:444"),
        ("work", "https://example.test"),
    ] {
        assert!(labels(root, org, site)
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty());
        assert!(read(root, org, site, id, &Fake).is_err());
    }
    assert_eq!(
        read(root, "work", origin, id, &Fake).unwrap().username,
        "fixture-user"
    );
    assert!(!std::fs::read(root.join("vault.sqlite"))
        .unwrap()
        .windows(14)
        .any(|b| b == b"fixture-secret"));
    assert!(forget(root, "other", origin, id).is_err());
    forget(root, "work", origin, id).unwrap();
    assert!(read(root, "work", origin, id, &Fake).is_err());
}

#[test]
fn p78_saved_password_uses_scoped_vault_record() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    let site = "https://example.test";
    let id = Uuid::new_v4();
    let reference = Uuid::new_v4().to_string();
    vault::write_secret(root, &Fake, &reference, b"fixture-password").unwrap();
    let mut a = json!({"owner":"team","scope":["team","shared"],"id":id,"identity":"demo","kind":"password","service":"saved-password","serviceScope":"https://example.test/login","secretRef":reference,"label":"Demo"});
    let profile = ProfileRoot(root.into());
    let store = |a: &Value| {
        profile
            .write("organizations", &json!({"accounts":[a]}))
            .unwrap()
    };
    store(&a);
    for org in ["team", "shared"] {
        assert_eq!(
            labels(root, org, site).unwrap(),
            json!([{"id":id,"label":"Demo"}])
        );
        let c = read(root, org, site, id, &Fake).unwrap();
        assert!(c.username == "demo" && c.password == "fixture-password");
    }
    for (org, origin) in [
        ("other", site),
        ("team", "https://example.test:8080"),
        ("team", "http://example.test"),
    ] {
        assert_eq!(labels(root, org, origin).unwrap(), json!([]));
        assert!(read(root, org, origin, id, &Fake).is_err());
    }
    for (field, value) in [
        ("archived", json!(true)),
        ("needsReconnect", json!(true)),
        ("service", json!("other")),
        ("kind", json!("api-key")),
        ("secretRef", json!(Uuid::new_v4())),
        ("serviceScope", json!("http://example.test")),
        ("serviceScope", json!("https://other.test")),
        ("serviceScope", json!("https://example.test:8443")),
    ] {
        let old = a[field].take();
        a[field] = value;
        store(&a);
        assert_eq!(labels(root, "team", site).unwrap(), json!([]));
        assert!(read(root, "team", site, id, &Fake).is_err());
        a[field] = old;
    }
    store(&a);
    profile
        .write(
            "preferences",
            &json!({"privacy":{"enabled":true,"organizations":["team"]}}),
        )
        .unwrap();
    assert_eq!(labels(root, "shared", site).unwrap(), json!([]));
    assert!(read(root, "shared", site, id, &Fake).is_err());
}
