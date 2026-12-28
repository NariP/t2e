use super::*;
use zeroize::Zeroizing;

struct FixtureKey;
impl vault::WrappingKey for FixtureKey {
    fn load(&self, _: &std::path::Path, _: bool) -> Result<Zeroizing<Vec<u8>>, String> {
        Ok(Zeroizing::new(vec![7; 32]))
    }
}
static FIXTURE_KEY: FixtureKey = FixtureKey;

#[test]
fn an_injected_wrapping_key_opens_the_deployment_vault_even_in_an_isolated_profile() {
    let dir = tempfile::tempdir().unwrap();
    assert!(!live_allowed(true));
    assert!(live_allowed(false));
    vault::write_secret(
        dir.path(),
        &FixtureKey,
        "6f1d1c9e-2b7a-4c55-9d3e-0a1b2c3d4e5f",
        b"synthetic-deploy-key",
    )
    .unwrap();
    use_wrapping_key(&FIXTURE_KEY);
    assert!(live_allowed(true));
    let v = Vault {
        root: dir.path().to_path_buf(),
        organization: "personal".into(),
    };
    assert_eq!(
        &*v.secret("6f1d1c9e-2b7a-4c55-9d3e-0a1b2c3d4e5f").unwrap(),
        b"synthetic-deploy-key"
    );
}

#[test]
fn deployment_messages_follow_the_profile() {
    let dir = tempfile::tempdir().unwrap();
    let root = ProfileRoot(dir.path().to_owned());
    let vault = Vault {
        root: root.0.clone(),
        organization: "personal".into(),
    };
    for (locale, expected) in [
        ("ko", "작업을 실행할 조직을 선택해 주세요."),
        ("en", "Choose an organization to run this task."),
    ] {
        root.write("onboarding", &json!({"language":locale}))
            .unwrap();
        assert_eq!(vault.account("all", "missing").unwrap_err(), expected);
    }
}

#[test]
fn collection_requires_exact_origin_registration_and_account() {
    let api = super::super::cloud_services::service("vercel")
        .unwrap()
        .api_key
        .as_ref()
        .unwrap();
    for manifest in [
        json!({"provider":"deployment"}),
        json!({"provider":"cloudResources"}),
        json!({"service":"vercel-deploy"}),
        json!({"service":"vercel-resources"}),
    ] {
        let mut m = manifest;
        m["baseUrl"] = json!("https://api.vercel.com");
        assert!(api.accepts(&m));
        m["baseUrl"] = json!("https://api.vercel.com.invalid");
        assert!(!api.accepts(&m));
    }
    assert!(!api.accepts(&json!({"baseUrl":api.origin,"service":"other"})));
    assert!(collection_key("vercel", "github", "api-key").is_none());
    assert!(collection_key("vercel", "vercel", "cli").is_none());
}
