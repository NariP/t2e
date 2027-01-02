use super::*;
use ring::{
    rand::SystemRandom,
    signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING},
};
use serde_json::{json, Value};
pub(in crate::remote) const ISS: &str = "https://agent.example/client";
pub(in crate::remote) struct Key(EcdsaKeyPair);
impl Key {
    pub(in crate::remote) fn new() -> Self {
        let alg = &ECDSA_P256_SHA256_FIXED_SIGNING;
        let rng = SystemRandom::new();
        let doc = EcdsaKeyPair::generate_pkcs8(alg, &rng).unwrap();
        Self(EcdsaKeyPair::from_pkcs8(alg, doc.as_ref(), &rng).unwrap())
    }
    fn jwk(&self) -> Value {
        let p = self.0.public_key().as_ref();
        json!({"kty":"EC","crv":"P-256","x":URL_SAFE_NO_PAD.encode(&p[1..33]),"y":URL_SAFE_NO_PAD.encode(&p[33..])})
    }
    pub(in crate::remote) fn sign(&self, typ: &str, v: Value) -> String {
        let body = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(json!({"typ":typ,"alg":"ES256"}).to_string()),
            URL_SAFE_NO_PAD.encode(v.to_string())
        );
        format!(
            "{body}.{}",
            URL_SAFE_NO_PAD.encode(
                self.0
                    .sign(&SystemRandom::new(), body.as_bytes())
                    .unwrap()
                    .as_ref()
            )
        )
    }
}
impl KeyResolver for Key {
    fn keys(&self, iss: &str, _: i64) -> Result<Vec<Value>> {
        if iss != ISS {
            return Err("Unknown issuer".into());
        }
        Ok(vec![self.jwk()])
    }
}
pub(in crate::remote) fn claims() -> Value {
    json!({"iss":ISS,"aud":"server.example","htm":"POST","htu":"https://server.example/oauth/token","iat":1000,"exp":1100,"jti":"one","ath":digest("secret")})
}
#[test]
fn direct_session_claims_and_replay() {
    let key = Key::new();
    let cache = ReplayCache::default();
    let check = |s: &str| {
        verify_session(
            s,
            &key,
            &cache,
            1000,
            "POST",
            "https://server.example/oauth/token",
            Some("secret"),
        )
    };
    for patch in [
        json!({"iat":800,"exp":940}),
        json!({"iat":1061}),
        json!({"exp":1301}),
        json!({"aud":"other"}),
        json!({"htm":"GET"}),
        json!({"htu":"https://server.example/"}),
        json!({"ath":"bad"}),
        json!({"ath":null}),
    ] {
        let mut v = claims();
        v.as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        assert!(check(&key.sign(SESSION, v)).is_err(), "{patch}");
    }
    let mut s = key.sign(SESSION, claims()).into_bytes();
    let i = s.len() - 10;
    s[i] = if s[i] == 65 { 66 } else { 65 };
    assert!(check(std::str::from_utf8(&s).unwrap()).is_err());
    let jwt = key.sign(SESSION, claims());
    assert_eq!(check(&jwt).unwrap(), ISS);
    assert!(check(&jwt).is_err());
}
#[test]
fn delegated_session_chain() {
    let root = Key::new();
    let child = Key::new();
    for (iss, exp, key, ok) in [
        (ISS, 940, &child, false),
        ("https://other.example", 1100, &child, false),
        (ISS, 1100, &root, false),
        (ISS, 1100, &child, true),
    ] {
        let mut v = claims();
        v["poppy_dlg"] = json!(root.sign(
            DELEGATION,
            json!({"iss":iss,"iat":900,"exp":exp,"cnf":{"jwk":child.jwk()}})
        ));
        assert_eq!(
            verify_session(
                &key.sign(SESSION, v),
                &root,
                &ReplayCache::default(),
                1000,
                "POST",
                "https://server.example/oauth/token",
                None
            )
            .is_ok(),
            ok
        );
    }
}
#[test]
fn approval_dictionary() {
    let s =
        r#"operation_id="a,b", revision="2", approver="user", approved_at=123, input_type="tap""#;
    for bad in [
        s.replace("user", "agent"),
        s.replace("operation_id=\"a,b\", ", ""),
        s.replace("revision=\"2\", ", ""),
        format!("{s}, revision=\"x\""),
        format!("{s},"),
        format!("{s}, unknown=2"),
    ] {
        assert!(parse_approval(&bad).is_err());
    }
    let r = parse_approval(s).unwrap();
    assert_eq!(
        approval_challenge(&r.operation_id, &r.revision, "send")["operation_id"],
        "a,b"
    );
}
#[test]
fn rejects_unsafe_metadata_urls() {
    for url in [
        "http://a.example",
        "https://u@a.example",
        "https://a.example?q",
        "https://a.example#x",
        "https://127.0.0.1",
        "https://10.0.0.1",
        "https://[::1]",
        "https://169.254.169.254",
    ] {
        assert!(guard(url).is_err());
    }
    assert!(guard(ISS).is_ok());
}
