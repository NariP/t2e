use super::*;
use serde_json::json;

#[test]
fn desktop_authorization_uses_pkce_and_only_accepts_its_own_callback() {
    let client=parse_client(br#"{"installed":{"client_id":"fixture.apps.googleusercontent.com","client_secret":"test","auth_uri":"https://wrong.invalid"}}"#).unwrap();
    let grant = Authorization::new(
        &client,
        "http://127.0.0.1:4123/callback",
        Service::CalendarRead,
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
    assert!(
        parse_client(br#"{"web":{"client_id":"fixture.apps.googleusercontent.com"}}"#).is_err()
    );
}
#[test]
fn token_exchange_checks_scopes_preserves_refresh_and_never_routes_to_a_different_api() {
    let client = Client {
        client_id: "fixture.apps.googleusercontent.com".into(),
        client_secret: "fixture".into(),
    };
    let scope = Service::CalendarRead.scopes();
    let bad = json!({"access_token":"synthetic","refresh_token":"r","token_type":"Bearer","expires_in":3600,"scope":"unrelated"});
    assert!(Capsule::issue(client.clone(), Service::CalendarRead, bad, 100).is_err());
    let mut cap=Capsule::issue(client,Service::CalendarRead,json!({"access_token":"synthetic","refresh_token":"r","token_type":"Bearer","expires_in":60,"scope":scope}),100).unwrap();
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
    for service in [Service::CalendarEdit, Service::Gmail] {
        let desktop=parse_client(br#"{"installed":{"client_id":"test.apps.googleusercontent.com","client_secret":"test-secret"}}"#).unwrap();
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
