#[cfg(test)]
mod tests {
    use super::super::poppy::{
        self,
        tests::{claims, Key, ISS},
    };
    use super::*;
    use axum::{
        body::{to_bytes, Body},
        http::Request,
    };
    use tower::ServiceExt;

    #[tokio::test]
    async fn discovery_only_on_expected_host() {
        let dir = tempfile::tempdir().unwrap();
        let app = router_with(
            dir.path().into(),
            "https://a.ts.net".into(),
            Host::inert(),
            Arc::new(Key::new()),
            || 1000,
        );
        for (method, path, host, status) in [
            ("GET", "/.well-known/poppy.json", "a.ts.net", 200),
            (
                "GET",
                "/.well-known/oauth-authorization-server",
                "a.ts.net:443",
                200,
            ),
            (
                "GET",
                "/.well-known/oauth-protected-resource",
                "a.ts.net",
                200,
            ),
            ("GET", "/.well-known/poppy.json", "other", 403),
            ("GET", "/", "a.ts.net", 404),
            ("GET", "/remote", "a.ts.net", 404),
            ("GET", "/api/rpc", "a.ts.net", 404),
            ("GET", "/oauth/authorize", "a.ts.net", 400),
            ("POST", "/oauth/authorize", "a.ts.net", 415),
            ("POST", "/oauth/token", "a.ts.net", 415),
            ("POST", "/mcp", "a.ts.net", 401),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(path)
                        .header("host", host)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), status, "{method} {path} {host}");
            assert_eq!(res.headers()["cache-control"], "no-store");
            if status == 401 {
                assert!(res.headers()["www-authenticate"]
                    .to_str()
                    .unwrap()
                    .contains("/.well-known/oauth-protected-resource"));
            }
            if status == 200 {
                let bytes = to_bytes(res.into_body(), 8192).await.unwrap();
                let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                match path {
                    "/.well-known/poppy.json" => assert_eq!(value["organization"]["domain"], host),
                    "/.well-known/oauth-authorization-server" => {
                        assert_eq!(value["issuer"], "https://a.ts.net")
                    }
                    _ => assert_eq!(value["resource"], "https://a.ts.net/mcp"),
                }
            }
        }
    }

    #[tokio::test]
    async fn end_to_end_poppy_oauth_mcp_and_approval() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = database(dir.path()).unwrap();
        crate::inbox::model::setup(&db).unwrap();
        db.execute_batch(
            r#"INSERT INTO spaces(id,kind,name,org) VALUES('p','project','P','personal');
INSERT INTO threads(id,space_id,title) VALUES('t','p','Test');
INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('op','t','turn','turn','approval','Continue?','["approve","deny"]','{"runner":"codex","model":"default","effort":"medium"}');"#,
        )
        .unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let host = Host {
            #[cfg(test)]
            answer: None,
            resume: Arc::new(move |s| {
                let _ = tx.send(s);
            }),
            app: None,
        };
        let key = Arc::new(Key::new());
        let app = router_with(
            dir.path().into(),
            "https://server.example".into(),
            host,
            key.clone(),
            || 1000,
        );
        let (code, _) = store::issue(&mut db, "personal", true, 999).unwrap();
        let formatted_code = format!("{} {}", &code[..4], &code[4..]);
        let verifier = "abcdefghijklmnopqrstuvwxyz1234567890ABCDEFG";
        let query = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs([
                ("response_type", "code"),
                ("client_id", ISS),
                ("redirect_uri", "http://localhost:9000/cb"),
                ("code_challenge", &poppy::digest(verifier)),
                ("code_challenge_method", "S256"),
                ("state", "s1"),
            ])
            .finish();
        let auth_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/oauth/authorize")
                    .header("host", "server.example")
                    .header("content-type", "application/x-www-form-urlencoded")
                    .body(Body::from(format!(
                        "{query}&pairing_code={}",
                        url::form_urlencoded::byte_serialize(formatted_code.as_bytes())
                            .collect::<String>()
                    )))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(auth_res.status(), 303);
        let location = url::Url::parse(auth_res.headers()["location"].to_str().unwrap()).unwrap();
        let auth_code = location
            .query_pairs()
            .find(|(k, _)| k == "code")
            .unwrap()
            .1
            .into_owned();
        let token_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/oauth/token")
                    .header("host", "server.example")
                    .header("content-type", "application/x-www-form-urlencoded")
                    .header("poppy-session", key.sign(poppy::SESSION, claims()))
                    .body(Body::from(format!(
                        "{query}&grant_type=authorization_code&code={auth_code}&code_verifier={verifier}"
                    )))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(token_res.status(), 200);
        let token_json: serde_json::Value =
            serde_json::from_slice(&to_bytes(token_res.into_body(), 16384).await.unwrap()).unwrap();
        let token = token_json["access_token"].as_str().unwrap().to_owned();
        assert!(token.starts_with("t2e_p1_"));

        let mcp_call = |jti: &str, approval: Option<String>, body: serde_json::Value| {
            let mut proof = claims();
            proof["htu"] = json!("https://server.example/mcp");
            proof["ath"] = json!(poppy::digest(&token));
            proof["jti"] = json!(jti);
            let mut builder = Request::builder()
                .method("POST")
                .uri("/mcp")
                .header("host", "server.example")
                .header("content-type", "application/json")
                .header("authorization", format!("Bearer {token}"))
                .header("poppy-session", key.sign(poppy::SESSION, proof));
            if let Some(header) = approval {
                builder = builder.header("poppy-approval", header);
            }
            app.clone()
                .oneshot(builder.body(Body::from(body.to_string())).unwrap())
        };

        let projects_res = mcp_call(
            "m1",
            None,
            json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"projects_list","arguments":{}}}),
        )
        .await
        .unwrap();
        assert_eq!(projects_res.status(), 200);

        let send_res = mcp_call(
            "m2",
            None,
            json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"project_send","arguments":{"projectId":"p","prompt":"hello","requestId":"r1"}}}),
        )
        .await
        .unwrap();
        assert_eq!(send_res.status(), 200);
        let send_body: serde_json::Value =
            serde_json::from_slice(&to_bytes(send_res.into_body(), 16384).await.unwrap()).unwrap();
        let created_id = send_body["result"]["structuredContent"]["sessionId"]
            .as_str()
            .unwrap();
        let mode: String = db
            .query_row(
                "SELECT mode FROM permissions WHERE thread_id=?",
                [created_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(mode, "risky");
        assert_eq!(rx.try_recv().unwrap(), created_id);

        let challenge_res = mcp_call(
            "m3",
            None,
            json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"approval_decide","arguments":{"sessionId":"t","operationId":"op","allow":true}}}),
        )
        .await
        .unwrap();
        assert_eq!(challenge_res.status(), 403);
        let challenge: serde_json::Value =
            serde_json::from_slice(&to_bytes(challenge_res.into_body(), 16384).await.unwrap())
                .unwrap();
        assert_eq!(challenge["error"], "approval_required");
        let rev = challenge["revision"].as_str().unwrap();
        let approval_header = format!(
            "operation_id=\"op\", revision=\"{rev}\", approver=\"user\", approved_at=1000, input_type=\"tap\""
        );
        let approved_res = mcp_call(
            "m4",
            Some(approval_header),
            json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"approval_decide","arguments":{"sessionId":"t","operationId":"op","allow":true}}}),
        )
        .await
        .unwrap();
        assert_eq!(approved_res.status(), 200);
        assert_eq!(rx.try_recv().unwrap(), "t");
    }
}

use super::{
    bind_local, database, mcp, oauth, poppy, preference, serve, store, watch, Active, Host,
    Sessions, HEALTH_INTERVAL,
};
use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

#[derive(Clone)]
struct McpState {
    root: PathBuf,
    origin: String,
    host: Host,
    auth: oauth::ExternalAuthState,
}

async fn mcp_endpoint(
    State(state): State<McpState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let mut approval_headers = headers.get_all("poppy-approval").iter();
    let approval = match (approval_headers.next(), approval_headers.next()) {
        (None, _) => None,
        (Some(_), Some(_)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error":"invalid_poppy_approval"})),
            )
                .into_response();
        }
        (Some(raw), None) => match raw
            .to_str()
            .ok()
            .and_then(|s| poppy::parse_approval(s).ok())
        {
            Some(parsed) => Some(parsed),
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"error":"invalid_poppy_approval"})),
                )
                    .into_response();
            }
        },
    };
    let origin = state.origin.clone();
    let root = state.root.clone();
    let auth = state.auth.clone();
    let auth_result = tokio::task::spawn_blocking(move || {
        let mut db = database(&root).map_err(|_| "db")?;
        auth.authenticate(&mut db, &headers, "POST", "/mcp")
            .map_err(|_| "unauthorized")
    })
    .await;
    let device = match auth_result {
        Ok(Ok(device)) => device,
        _ => {
            let mut res = (
                StatusCode::UNAUTHORIZED,
                Json(json!({"error":"unauthorized"})),
            )
                .into_response();
            let challenge = format!(
                "Bearer resource_metadata=\"{origin}/.well-known/oauth-protected-resource\""
            );
            if let Ok(value) = axum::http::HeaderValue::from_str(&challenge) {
                res.headers_mut()
                    .insert(axum::http::header::WWW_AUTHENTICATE, value);
            }
            return res;
        }
    };
    let payload: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}})),
            )
                .into_response();
        }
    };
    let caller = mcp::McpCaller {
        device_id: device.id,
        orgs: device.orgs,
        writable: device.writable,
        approval,
    };
    let root = state.root;
    let host = state.host;
    match tokio::task::spawn_blocking(move || mcp::handle(&root, &host, &caller, &payload)).await {
        Ok(outcome) => mcp::route_response(outcome),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error":"internal_error"})),
        )
            .into_response(),
    }
}

fn router(root: PathBuf, origin: String, host: Host) -> Router {
    router_with(
        root,
        origin,
        host,
        Arc::new(poppy::HttpKeyResolver::default()),
        store::unix_now,
    )
}

fn router_with(
    root: PathBuf,
    origin: String,
    host: Host,
    resolver: Arc<dyn poppy::KeyResolver>,
    clock: fn() -> i64,
) -> Router {
    let host_name = origin.split_once("://").unwrap().1.to_owned();
    let tls = origin.starts_with("https://");
    let authorize = format!("{origin}/oauth/authorize");
    let token = format!("{origin}/oauth/token");
    let resource = format!("{origin}/mcp");
    let scopes = ["t2e:read", "t2e:write"];
    let poppy_doc = json!({
        "protocol_version":"1.0",
        "organization":{"name":"My T2E","domain":host_name.split(':').next()},
        "auth":{"authorization_endpoint":authorize,"token_endpoint":token,"scopes_supported":scopes},
        "apis":[{"type":"mcp","url":resource,"description":"Projects, bots, Today and inbox tools scoped to approved organizations."}]
    });
    let server = json!({"issuer":origin,"scopes_supported":scopes,"authorization_endpoint":authorize,"token_endpoint":token,"response_types_supported":["code"],"grant_types_supported":["authorization_code"],"code_challenge_methods_supported":["S256"],"token_endpoint_auth_methods_supported":["none"]});
    let protected = json!({"resource":resource,"scopes_supported":scopes,"authorization_servers":[origin],"bearer_methods_supported":["header"]});
    let auth = oauth::ExternalAuthState::new(root.clone(), origin.clone(), resolver, clock);
    let mcp_state = McpState {
        root,
        origin,
        host,
        auth: auth.clone(),
    };
    Router::new()
        .route(
            "/.well-known/poppy.json",
            get(async move || Json(poppy_doc)),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(async move || Json(server)),
        )
        .route(
            "/.well-known/oauth-protected-resource",
            get(async move || Json(protected)),
        )
        .merge(oauth::external_auth_routes(auth))
        .route(
            "/mcp",
            post(mcp_endpoint)
                .layer(DefaultBodyLimit::max(256 * 1024))
                .with_state(mcp_state),
        )
        .layer(middleware::from_fn(move |request: Request, next: Next| {
            let mut hosts = request.headers().get_all("host").iter();
            let valid = hosts.next().and_then(|h| h.to_str().ok()).is_some_and(|h| {
                h.eq_ignore_ascii_case(&host_name)
                    || (tls
                        && h.strip_suffix(":443")
                            .is_some_and(|v| v.eq_ignore_ascii_case(&host_name)))
            }) && hosts.next().is_none();
            async move {
                let mut res = if valid {
                    next.run(request).await
                } else {
                    StatusCode::FORBIDDEN.into_response()
                };
                for (key, value) in [
                    ("x-content-type-options", "nosniff"),
                    ("referrer-policy", "no-referrer"),
                    ("cache-control", "no-store"),
                ] {
                    res.headers_mut()
                        .insert(key, axum::http::HeaderValue::from_static(value));
                }
                res
            }
        }))
}

pub(super) fn connect(
    host: Host,
    root: &Path,
    db: &rusqlite::Connection,
    binary: Option<&OsStr>,
) -> Result<Active, String> {
    let saved = preference::external(db)?.2;
    let socket = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, saved.unwrap_or(0)))
        .or_else(|_| bind_local(None))?;
    socket.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = socket.local_addr().map_err(|e| e.to_string())?.port();
    preference::funnel_port(db, port)?;
    let proxy = Arc::new(match binary {
        Some(cli) => serve::Proxy::funnel(cli, port)?,
        None => serve::Proxy::loopback(port),
    });
    let app = router(root.to_owned(), proxy.origin.clone(), host);
    let tauri::async_runtime::JoinHandle::Tokio(task) = tauri::async_runtime::spawn(async move {
        if let Ok(listener) = tokio::net::TcpListener::from_std(socket) {
            let _ = axum::serve(listener, app).await;
        }
    });
    let health = binary.map(|_| watch(proxy.clone(), HEALTH_INTERVAL));
    Ok(Active {
        proxy,
        task,
        health,
        previews: Default::default(),
    })
}

#[cfg(test)]
pub(super) fn restore_once(
    root: &Path,
    lock: &Mutex<Sessions>,
    binary: &OsStr,
) -> Result<bool, String> {
    restore_once_with(None, root, lock, binary)
}

pub(super) fn restore_once_with(
    host: Option<Host>,
    root: &Path,
    lock: &Mutex<Sessions>,
    binary: &OsStr,
) -> Result<bool, String> {
    let db = database(root)?;
    let mut sessions = lock.lock().map_err(|_| "Remote session unavailable.")?;
    if sessions.external.is_some() || !preference::external(&db)?.0 {
        return Ok(true);
    }
    if sessions.phone.is_none() {
        store::invalidate_codes(&db)?;
    }
    match connect(host.unwrap_or_else(Host::inert), root, &db, Some(binary)) {
        Ok(active) => {
            sessions.external = Some(active);
            preference::set_external(&db, true, true)?;
            Ok(true)
        }
        Err(error) => {
            preference::external_failure(&db, &error)?;
            Ok(false)
        }
    }
}
