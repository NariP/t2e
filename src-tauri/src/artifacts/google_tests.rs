use super::*;
use serde_json::json;

#[test]
fn desktop_authorization_uses_pkce_and_only_accepts_its_own_callback() {
    let client=parse_client(super::super::services::desktop_oauth().next().unwrap(),br#"{"installed":{"client_id":"fixture.apps.googleusercontent.com","client_secret":"test","auth_uri":"https://wrong.invalid"}}"#).unwrap();
    let service = Service::try_from("calendarRead".to_owned()).unwrap();
    let grant = Authorization::new(
        &client,
        "http://127.0.0.1:4123/callback",
        service.config,
        service.key,
    )
    .unwrap();
    let pairs = grant
        .url
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(grant.url.host_str(), Some("accounts.google.com"));
    assert_eq!(pairs["code_challenge_method"], "S256");
    assert_eq!(
        pairs["code_challenge"],
        URL_SAFE_NO_PAD.encode(Sha256::digest(grant.verifier.as_bytes()))
    );
    assert!(!grant.url.as_str().contains("client_secret"));
    assert!(grant.callback("/callback?state=other&code=fake").is_err());
    assert!(grant
        .callback(&format!("/other?state={}&code=fixture", grant.state))
        .is_err());
    assert_eq!(
        grant
            .callback(&format!("/callback?state={}&code=fixture", grant.state))
            .unwrap(),
        "fixture"
    );
    assert!(grant
        .callback(&format!(
            "/callback?state={}&state={}&code=fixture",
            grant.state, grant.state
        ))
        .is_err());
    assert!(parse_client(
        super::super::services::desktop_oauth().next().unwrap(),
        br#"{"web":{"client_id":"fixture.apps.googleusercontent.com"}}"#
    )
    .is_err());
}
#[test]
fn token_exchange_checks_scopes_preserves_refresh_and_never_routes_to_a_different_api() {
    let client = Client {
        client_id: "fixture.apps.googleusercontent.com".into(),
        client_secret: "fixture".into(),
    };
    let scope = Service::try_from("calendarRead".to_string())
        .unwrap()
        .scopes();
    let bad = json!({"access_token":"synthetic","refresh_token":"r","token_type":"Bearer","expires_in":3600,"scope":"unrelated"});
    assert!(Capsule::issue(
        client.clone(),
        Service::try_from("calendarRead".to_string()).unwrap(),
        bad,
        100
    )
    .is_err());
    let mut cap=Capsule::issue(client,Service::try_from("calendarRead".to_string()).unwrap(),json!({"access_token":"synthetic","refresh_token":"r","token_type":"Bearer","expires_in":60,"scope":scope}),100).unwrap();
    assert!(cap.allows(
        &Url::parse("https://www.googleapis.com/calendar/v3/calendars/primary/events").unwrap(),
        "GET"
    ));
    for (url, method) in [
        ("https://elsewhere.invalid/calendar/v3/calendars", "GET"),
        (
            "https://www.googleapis.com/gmail/v1/users/me/profile",
            "GET",
        ),
        (
            "https://www.googleapis.com/calendar/v3/calendars/primary/events",
            "POST",
        ),
    ] {
        assert!(!cap.allows(&Url::parse(url).unwrap(), method));
    }
    let mut calls = 0;
    cap.refresh_if_needed(170, |form| {
        calls += 1;
        assert!(form.contains("grant_type=refresh_token") && form.contains("refresh_token=r"));
        Ok(json!({"access_token":"renewed","token_type":"Bearer","expires_in":3600}))
    })
    .unwrap();
    cap.refresh_if_needed(171, |_| panic!("unexpected repeat refresh"))
        .unwrap();
    assert_eq!(calls, 1);
    assert_eq!(cap.access, "renewed");
    assert_eq!(cap.refresh, "r");
}

#[test]
fn imported_desktop_client_exchanges_loopback_codes_for_both_scoped_services() {
    use std::cell::RefCell;
    let stop = AtomicBool::new(false);
    for service in [
        Service::try_from("calendarEdit".to_string()).unwrap(),
        Service::try_from("gmail".to_string()).unwrap(),
        Service::try_from("gmailEdit".to_string()).unwrap(),
    ] {
        let desktop=parse_client(super::super::services::desktop_oauth().next().unwrap(),br#"{"installed":{"client_id":"test.apps.googleusercontent.com","client_secret":"test-secret"}}"#).unwrap();
        let expected = RefCell::new(String::new());
        let cap=sign_in(desktop,service,"127.0.0.1:41231",&stop,|auth|{
            let fields=auth.url.query_pairs().collect::<BTreeMap<_,_>>();
            assert_eq!(fields["scope"],service.scopes());
            assert_eq!(fields["redirect_uri"],"http://127.0.0.1:41231/callback");
            expected.replace(fields["code_challenge"].to_string());
            let bytes=format!("GET /callback?state={}&code=demo-code HTTP/1.1\r\nHost: 127.0.0.1:41231\r\n\r\n",fields["state"]);
            read_callback(&mut bytes.as_bytes(),"127.0.0.1:41231",auth).map(Zeroizing::new)
        },|form|{
            let values=url::form_urlencoded::parse(form.as_bytes()).collect::<BTreeMap<_,_>>();
            assert_eq!(values["code"],"demo-code");
            assert_eq!(*expected.borrow(),URL_SAFE_NO_PAD.encode(Sha256::digest(values["code_verifier"].as_bytes())));
            Ok(json!({"access_token":"fixture-access","refresh_token":"fixture-refresh","expires_in":3600,"token_type":"Bearer","scope":service.scopes()}))
        }).unwrap();
        assert_eq!(cap.service.name(), service.name());
        assert_eq!(cap.refresh, "fixture-refresh");
    }
}

#[test]
fn gmail_edit_requires_both_scopes_and_limits_requests_to_the_current_mailbox() {
    let edit: Service = serde_json::from_value(json!("gmailEdit")).unwrap();
    let read: Service = serde_json::from_value(json!("gmail")).unwrap();
    assert_eq!(serde_json::to_value(edit).unwrap(), "gmailEdit");
    assert_eq!(serde_json::to_value(read).unwrap(), "gmail");
    assert_eq!(
        read.scopes(),
        "https://www.googleapis.com/auth/gmail.readonly"
    );
    assert_eq!(edit.name(), "google-gmail");
    assert_eq!(read.name(), edit.name());
    assert_eq!(
        edit.scopes(),
        "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send"
    );
    let issue = |service, scope: &str| {
        Capsule::issue(
            Client {
                client_id: "fixture".into(),
                client_secret: String::new(),
            },
            service,
            json!({"access_token":"access","refresh_token":"refresh","token_type":"Bearer","expires_in":3600,"scope":scope}),
            100,
        )
    };
    for scope in edit.scopes().split_whitespace() {
        assert!(issue(edit, scope).is_err());
    }
    let readonly = issue(read, read.scopes()).unwrap();
    let writable = issue(edit, edit.scopes()).unwrap();
    let messages = Url::parse("https://www.googleapis.com/gmail/v1/users/me/messages").unwrap();
    assert!(readonly.allows(&messages, "GET"));
    assert!(writable.allows(&messages, "GET"));
    for method in ["POST", "DELETE"] {
        assert!(writable.allows(&messages, method));
        assert!(!readonly.allows(&messages, method));
    }
    assert!(!writable.allows(&messages, "PATCH"));
    for url in [
        "https://other.invalid/gmail/v1/users/me/messages",
        "http://www.googleapis.com/gmail/v1/users/me/messages",
        "https://www.googleapis.com/calendar/v3/calendars",
        "https://www.googleapis.com/gmail/v1/users/other/messages",
    ] {
        for method in ["GET", "POST", "DELETE"] {
            assert!(!writable.allows(&Url::parse(url).unwrap(), method));
        }
    }
}

#[test]
fn pending_google_receipts_read_legacy_org_and_write_canonical_org() {
    let id = Uuid::new_v4();
    let connector = Uuid::new_v4();
    let old = json!({"id": id, "connector": connector, "service": "gmail",
        "label": "Fixture account", "organization": "personal"});
    let mut expected = old.clone();
    expected.as_object_mut().unwrap().remove("organization");
    expected["org"] = json!("personal");
    for saved in [old, expected.clone()] {
        let receipt: Receipt = serde_json::from_value(saved).unwrap();
        let folder = tempfile::tempdir().unwrap();
        begin_receipt(folder.path(), &receipt).unwrap();
        let encoded: Value =
            serde_json::from_slice(&std::fs::read(pending_path(folder.path(), id)).unwrap())
                .unwrap();
        assert_eq!(encoded, expected);
    }
}

#[test]
fn legacy_capsules_refresh_with_original_permissions() {
    {
        let kind = "t2e.google-oauth.v1";
        let mut cap: Capsule = serde_json::from_value(json!({"kind":kind,"client":{"client_id":"demo.apps.googleusercontent.com"},"service":"gmail","access":"old","refresh":"stored","expires_at":10})).unwrap();
        let url = Url::parse("https://www.googleapis.com/gmail/v1/users/me/messages").unwrap();

        assert!(cap.allows(&url, "GET"));
        assert!(!cap.allows(&url, "POST"));
        assert!(!cap.allows(
            &Url::parse("https://www.googleapis.com/calendar/v3/events").unwrap(),
            "GET"
        ));
        assert!(!cap.allows(
            &Url::parse("https://example.invalid/gmail/v1/users/me/messages").unwrap(),
            "GET"
        ));
        assert!(cap
            .refresh_if_needed(20, |form| {
                assert!(form.contains("refresh_token=stored"));
                Ok(json!({"access_token":"fresh","token_type":"Bearer","expires_in":3600}))
            })
            .unwrap());
        assert_eq!(cap.access, "fresh");
        assert_eq!(cap.refresh, "stored");
    }
}

#[test]
fn synthetic_loopback_uses_declared_endpoints_and_permissions() {
    let spec = json!({"kind":"oauth2Loopback","authorizeUrl":"https://login.example.org/start","tokenUrl":"https://login.example.org/exchange","clientIdSuffix":".example.org","pkce":"S256","scopeSets":{"sample":"notes.read"},"allowedOrigins":["https://api.example.org"],"allowedPathPrefixes":["/notes/"],"allowedMethods":{"sample":["GET"]},"legacyCapsuleKind":"sample.v1"});
    let config = serde_json::from_value::<OAuthConfig>(spec).unwrap();
    config
        .validate(&["https://api.example.org".to_owned()])
        .unwrap();
    let grant = Authorization::new(
        &Client {
            client_id: "demo.example.org".into(),
            client_secret: String::new(),
        },
        "http://127.0.0.1:4000/callback",
        &config,
        "sample",
    )
    .unwrap();
    assert_eq!(grant.url.host_str(), Some("login.example.org"));
    assert!(grant
        .url
        .query_pairs()
        .any(|(k, v)| k == "scope" && v == "notes.read"));
    assert!(!config.allows(
        "sample",
        &Url::parse("https://api.example.org/notes/1").unwrap(),
        "POST"
    ));
    assert_eq!(config.token_url, "https://login.example.org/exchange");
    assert!(config.allows(
        "sample",
        &Url::parse("https://api.example.org/notes/1").unwrap(),
        "GET"
    ));
}
