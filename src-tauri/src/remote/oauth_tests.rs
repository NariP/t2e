use super::super::poppy::tests::{claims, Key, ISS};
use super::*;
use axum::{
    body::{to_bytes, Body},
    http::Request,
};
use tower::ServiceExt;
const VERIFIER: &str = "abcdefghijklmnopqrstuvwxyz1234567890ABCDEFG";
async fn flow(client: &str, fault: &str) {
    let dir = tempfile::tempdir().unwrap();
    let mut db = database(dir.path()).unwrap();
    let key = Arc::new(Key::new());
    let state = ExternalAuthState::new(
        dir.path().into(),
        "https://server.example".into(),
        key.clone(),
        || 1000,
    );
    let app = external_auth_routes(state.clone());
    let query = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs([
            ("response_type", "code"),
            ("client_id", client),
            ("redirect_uri", "http://localhost:9000/cb"),
            ("code_challenge", &digest(VERIFIER)),
            ("code_challenge_method", "S256"),
            ("state", "a&b"),
        ])
        .finish();
    let call = |method: &str, path: String, body: String, proof: Option<String>| {
        let mut req = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/x-www-form-urlencoded");
        if let Some(s) = proof {
            req = req.header("Poppy-Session", s);
        }
        app.clone().oneshot(req.body(Body::from(body)).unwrap())
    };
    let get = |q: String| call("GET", format!("/oauth/authorize?{q}"), String::new(), None);
    assert_eq!(
        get(query.replace("S256", "plain")).await.unwrap().status(),
        400
    );
    let page = get(query.clone()).await.unwrap();
    assert_eq!(page.status(), 200);
    let html =
        String::from_utf8(to_bytes(page.into_body(), 16384).await.unwrap().to_vec()).unwrap();
    if client == "<script>" {
        assert!(html.contains("&lt;script&gt;") && !html.contains("<script>"));
    }
    let (code, _) = store::issue(
        &mut db,
        "personal",
        true,
        if fault == "expired" { 700 } else { 999 },
    )
    .unwrap();
    let pairing = if fault == "invalid" { "bad" } else { &code };
    let res = call(
        "POST",
        "/oauth/authorize".into(),
        format!("{query}&pairing_code={pairing}"),
        None,
    )
    .await
    .unwrap();
    let count = |db: &rusqlite::Connection| {
        db.query_row("SELECT count(*) FROM remote_devices", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    assert_eq!(count(&db), 0);
    if matches!(fault, "expired" | "invalid") {
        assert_eq!(res.status(), 401);
        return;
    }
    assert_eq!(res.status(), 303);
    let location = url::Url::parse(res.headers()["location"].to_str().unwrap()).unwrap();
    let args = location
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(args["state"], "a&b");
    let body = format!(
        "{query}&grant_type=authorization_code&code={}&code_verifier={VERIFIER}",
        args["code"]
    );
    let exchange = |s| {
        call(
            "POST",
            "/oauth/token".into(),
            s,
            (client == ISS && fault != "missing").then(|| key.sign(poppy::SESSION, claims())),
        )
    };
    let mut body = body;
    if fault == "redirect" {
        body = body.replace("9000", "9001");
    }
    if fault == "pkce" {
        body.push('x');
    }
    let result = exchange(body.clone()).await.unwrap();
    assert_eq!(exchange(body).await.unwrap().status(), 400);
    if !fault.is_empty() {
        assert_eq!(result.status(), if fault == "missing" { 401 } else { 400 });
        assert_eq!(count(&db), 0);
        return;
    }
    assert_eq!(result.status(), 200);
    let data: serde_json::Value =
        serde_json::from_slice(&to_bytes(result.into_body(), 16384).await.unwrap()).unwrap();
    let token = data["access_token"].as_str().unwrap();
    assert!(token.starts_with(if client == ISS { "t2e_p1_" } else { "t2e_m1_" }));
    if client == ISS {
        for issuer in [None, Some("https://other.example")] {
            assert!(store::verify_external_token(&mut db, token, issuer, 1001).is_err());
        }
    }
    assert!(
        store::verify_external_token(&mut db, token, (client == ISS).then_some(client), 1001)
            .unwrap()
            .writable
    );
    assert_eq!(count(&db), 1);
    let mut headers = HeaderMap::new();
    headers.insert("authorization", format!("Bearer {token}").parse().unwrap());
    if client == ISS {
        assert!(state
            .authenticate(&mut db, &headers, "POST", "/mcp")
            .is_err());
        let mut proof = claims();
        proof["htu"] = serde_json::json!("https://server.example/mcp");
        proof["ath"] = serde_json::json!(digest(token));
        proof["jti"] = serde_json::json!("request");
        headers.insert(
            "poppy-session",
            key.sign(poppy::SESSION, proof).parse().unwrap(),
        );
    }
    let device = state
        .authenticate(&mut db, &headers, "POST", "/mcp")
        .unwrap();
    assert_eq!(device.orgs, ["personal"]);
    store::revoke(&mut db, &device.id).unwrap();
    assert!(
        store::verify_external_token(&mut db, token, (client == ISS).then_some(client), 1002)
            .is_err()
    );
}
#[tokio::test]
async fn standard_and_bound_grants() {
    flow("<script>", "").await;
    flow(ISS, "").await;
}
#[tokio::test]
async fn rejected_grants_create_no_devices() {
    for fault in ["invalid", "expired", "pkce", "redirect", "missing"] {
        flow(ISS, fault).await;
    }
}
