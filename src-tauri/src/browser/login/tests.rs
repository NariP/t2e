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
