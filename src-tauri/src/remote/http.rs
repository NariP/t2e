use super::store;
use crate::workspace::model::database;
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;

#[derive(Clone)]
struct Context {
    root: PathBuf,
    origin: String,
    previews: super::previews::Shared,
    host: super::Host,
    assets: Option<super::assets::Loader>,
}
fn deny(code: StatusCode, error: &str) -> Response {
    (code, Json(json!({"error":error}))).into_response()
}
async fn protect(State(c): State<Context>, req: Request, next: Next) -> Response {
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok());
    let expected = c.origin.strip_prefix("https://").or_else(|| {
        c.origin
            .strip_prefix("http://")
            .filter(|h| h.starts_with("127.0.0.1:"))
    });
    let origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok());
    let is_preview = req.uri().path().starts_with("/api/preview/");
    let mut response = if host.is_none()
        || host != expected
        || (req.method() != Method::GET && origin != Some(c.origin.as_str()))
    {
        deny(StatusCode::FORBIDDEN, "Use the T2E device URL")
    } else {
        next.run(req).await
    };
    let h = response.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(header::CONTENT_SECURITY_POLICY,HeaderValue::from_static("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"));
    if is_preview {
        h.insert(
            header::CONTENT_SECURITY_POLICY,
            if h.get(header::CONTENT_TYPE).is_some_and(|v|v=="application/pdf") {
                HeaderValue::from_static("default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'")
            }else{HeaderValue::from_static("sandbox; default-src 'none'; frame-ancestors 'none'")},
        );
    }
    response
}
fn session(value: Value, token: &str) -> Response {
    with_cookie(Json(value).into_response(), token)
}
fn with_cookie(mut reply: Response, token: &str) -> Response {
    let header = format!(
        "t2e_phone={token}; SameSite=Strict; HttpOnly; Secure; Path=/api; Max-Age={}",
        if token.is_empty() { 0 } else { store::TTL }
    );
    if let Ok(cookie) = HeaderValue::from_str(&header) {
        reply.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    reply
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    code: String,
    name: String,
}
async fn pair(State(c): State<Context>, Json(p): Json<Pair>) -> Response {
    match tokio::task::spawn_blocking(move || {
        store::pair(&mut database(&c.root)?, &p.code, &p.name, store::unix_now())
    })
    .await
    {
        Ok(Ok(token)) => session(json!({"paired":true}), &token),
        _ => deny(StatusCode::UNAUTHORIZED, "Invalid or expired pairing code"),
    }
}
fn device_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            v.split(';')
                .find_map(|pair| pair.trim().strip_prefix("t2e_phone="))
        })
        .map(str::to_owned)
}
async fn preview(
    State(c): State<Context>,
    axum::extract::Path(id): axum::extract::Path<uuid::Uuid>,
    axum::extract::RawQuery(query): axum::extract::RawQuery,
    headers: HeaderMap,
) -> Response {
    let Some(token) = device_token(&headers) else {
        return deny(StatusCode::UNAUTHORIZED, "Pair this phone");
    };
    let secret = token.clone();
    let result = tokio::task::spawn_blocking(move || {
        let identity = store::access(
            &mut database(&c.root)?,
            &secret,
            store::Command::Identity,
            store::unix_now(),
        )?;
        let orgs = identity["organizations"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(&identity["organization"]));
        let mut bank = c.previews.lock().map_err(|_| "Preview unavailable")?;
        let now = store::unix_now();
        orgs.iter()
            .filter_map(Value::as_str)
            .find_map(|org| bank.get(&id, org, now).ok())
            .ok_or_else(|| "Preview unavailable".to_string())
    })
    .await;
    match result {
        Ok(Ok(payload)) => {
            let mut response = (
                [(header::CONTENT_TYPE, payload.mime)],
                Body::from(axum::body::Bytes::from_owner(payload.bytes)),
            )
                .into_response();
            if payload.mime == "application/pdf" {
                response.headers_mut().insert(
                    header::CONTENT_DISPOSITION,
                    HeaderValue::from_static(if query.as_deref() == Some("download=1") {
                        "attachment; filename=preview.pdf"
                    } else {
                        "inline; filename=preview.pdf"
                    }),
                );
            }
            with_cookie(response, &token)
        }
        Ok(Err(e)) if e == "Device disconnected" => {
            deny(StatusCode::UNAUTHORIZED, "Device disconnected")
        }
        _ => deny(StatusCode::NOT_FOUND, "Preview unavailable"),
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReleaseDecision {
    id: uuid::Uuid,
    approve: bool,
}
async fn release(
    State(c): State<Context>,
    headers: HeaderMap,
    Json(decision): Json<ReleaseDecision>,
) -> Response {
    let Some(token) = device_token(&headers) else {
        return deny(StatusCode::UNAUTHORIZED, "Pair this phone");
    };
    let secret = token.clone();
    match tokio::task::spawn_blocking(move || {
        let outcome = super::deploy::resolve(&c.root, &secret, decision.id, decision.approve);
        if outcome.is_err() {
            let mut db = database(&c.root)?;
            store::access(&mut db, &secret, store::Command::Threads, store::unix_now())?;
        }
        outcome
    })
    .await
    {
        Ok(Ok(data)) => session(data, &token),
        Ok(Err(error)) if error == "Device disconnected" => {
            deny(StatusCode::UNAUTHORIZED, "Device disconnected")
        }
        _ => deny(
            StatusCode::FORBIDDEN,
            "This device cannot confirm this ticket. Refresh deployment approvals.",
        ),
    }
}
async fn command(
    State(c): State<Context>,
    headers: HeaderMap,
    Json(cmd): Json<store::Command>,
) -> Response {
    let Some(token) = device_token(&headers) else {
        return deny(StatusCode::UNAUTHORIZED, "Pair this phone");
    };
    let secret = token.clone();
    match tokio::task::spawn_blocking(move || {
        let listing = matches!(cmd, store::Command::Threads);
        let deployments = matches!(cmd, store::Command::Deployments);
        let decision = match &cmd {store::Command::Answer{thread,id,..}=>Some((thread.clone(),id.clone())),_=>None};
        let mut db = database(&c.root)?;
        let mut data = store::access(&mut db, &secret, cmd, store::unix_now())?;
        if let Some((thread,id))=decision {
            let ready:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM thread_decisions d JOIN followups f ON d.resume=f.request AND d.thread=f.thread WHERE d.thread=? AND d.id=? AND d.state='answered' AND f.state='ready')",rusqlite::params![thread,id],|r|r.get(0)).map_err(|e|e.to_string())?;
            if ready {(c.host.resume)(thread);}
        }
        if deployments {
            super::deploy::require(&c.root)?;
        }
        if listing {
            data["deploymentApprovals"] =
                json!(data["writable"] == true && super::deploy::require(&c.root).is_ok());
        }
        Ok::<_, String>(data)
    })
    .await
    {
        Ok(Ok(value)) => session(value, &token),
        Ok(Err(error)) if error == "Device disconnected" => {
            deny(StatusCode::UNAUTHORIZED, "Device disconnected")
        }
        _ => deny(
            StatusCode::FORBIDDEN,
            "This action is unavailable for this device",
        ),
    }
}
async fn logout(State(c): State<Context>, headers: HeaderMap) -> Response {
    let Some(token) = device_token(&headers) else {
        return deny(StatusCode::UNAUTHORIZED, "Pair this phone");
    };
    match tokio::task::spawn_blocking(move || store::logout(&database(&c.root)?, &token)).await {
        Ok(Ok(())) => session(json!({"loggedOut":true}), ""),
        _ => deny(StatusCode::INTERNAL_SERVER_ERROR, "Logout failed"),
    }
}
pub(super) fn phone_reason(error: &str) -> Option<&str> {
    let korean = error.chars().any(|c| ('가'..='힣').contains(&c));
    let private = error.contains(['/', '\\', '~', '@', '='])
        || error
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
            .any(|word| word.len() >= 16);
    (korean && !private && error.chars().count() <= 200).then_some(error)
}
fn rpc_failure(error: &str) -> Response {
    match error {
        "Read-only device"
        | "Outside device scope"
        | "Hidden space"
        | "Choose a visible organization."
        | "Choose a visible bot."
        | "Select a file inside the connected project."
        | "Unsupported record"
        | "Wrong source"
        | "Wrong project"
        | "Wrong organization"
        | "Wrong parent"
        | "Wrong session"
        | "Unsupported command"
        | "Unknown command"
        | "봇 제안은 모든 조직을 공유한 기기에서만 볼 수 있어요." => deny(
            StatusCode::FORBIDDEN,
            "This action is unavailable for this device",
        ),
        "다른 화면에서 대기 메시지를 변경했어요."
        | "다른 대기 메시지에 사용된 요청 ID입니다."
        | "대기 메시지 저장 실패"
        | "다른 화면에서 변경된 기록입니다. 다시 확인해 주세요."
        | "Wait for the active run or maintenance to finish before importing or cleaning up."
        | "This request was already submitted. Check its conversation history."
        | "Selected attachment is unavailable in this conversation"
        | "This cleanup review is no longer available. Review it again."
        | "Storage changed. Review the selection again."
        | "Unsupported preview format"
        | "This request already has a recorded or interrupted attempt."
        | "Choose a visible suggestion."
        | "Choose a pending suggestion."
        | "Routine unavailable in this organization."
        | "The bot changed since this proposal. Review a new proposal."
        | "Connector draft not found."
        | "Package draft not found."
        | "This draft was discarded."
        | "This draft is already saved."
        | "This draft is already registered."
        | "Invalid request"
        | "Choose a project"
        | "Unknown project"
        | "Unknown conversation"
        | "Choose one organization"
        | "Expired review"
        | "Review unavailable"
        | "Too many pending reviews"
        | "Choose at most 12 conversations."
        | "Choose a regular file of at most 8 MiB"
        | "Preview limit reached. Revoke an active link or wait for expiry"
        | "Desktop unavailable"
        | "Enter between 1 and 256 characters." => deny(StatusCode::BAD_REQUEST, error),
        _ => deny(
            StatusCode::BAD_REQUEST,
            phone_reason(error).unwrap_or("요청을 처리하지 못했어요."),
        ),
    }
}
async fn rpc(
    State(c): State<Context>,
    headers: HeaderMap,
    body: Result<Json<super::rpc::Request>, axum::extract::rejection::JsonRejection>,
) -> Response {
    let Some(token) = device_token(&headers) else {
        return deny(StatusCode::UNAUTHORIZED, "Pair this phone");
    };
    let secret = token.clone();
    match tokio::task::spawn_blocking(move || {
        let mut db = database(&c.root)?;
        store::schema(&db)?;
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let device = store::authenticate(&tx, &secret, store::unix_now())?;
        tx.commit().map_err(|e| e.to_string())?;
        let Json(request) = body.map_err(|_| "Invalid request")?;
        super::rpc::dispatch(
            &c.root,
            &mut db,
            &device,
            &c.host,
            &c.previews,
            &c.origin,
            request,
        )
    })
    .await
    {
        Ok(Ok(result)) => session(json!({"result":result}), &token),
        Ok(Err(error)) if error == "Device disconnected" => {
            deny(StatusCode::UNAUTHORIZED, "Pair this phone")
        }
        Ok(Err(error)) => rpc_failure(&error),
        Err(_) => deny(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Remote service unavailable",
        ),
    }
}
async fn asset(State(c): State<Context>, uri: axum::http::Uri) -> Response {
    let Some(loader) = c.assets else {
        return StatusCode::NOT_FOUND.into_response();
    };
    tokio::task::spawn_blocking(move || {
        let path = match uri.path() {
            "/remote/" => "/remote",
            path => path,
        };
        super::assets::serve(&loader, path)
    })
    .await
    .ok()
    .flatten()
    .unwrap_or_else(|| StatusCode::NOT_FOUND.into_response())
}
#[cfg(test)]
fn file(content_type: &'static str, bytes: &'static [u8]) -> Response {
    ([(header::CONTENT_TYPE, content_type)], Body::from(bytes)).into_response()
}
#[cfg(test)]
pub fn router(root: PathBuf, origin: String) -> Router {
    with_previews(root, origin, Default::default())
}
#[cfg(test)]
pub(super) fn with_previews(
    root: PathBuf,
    origin: String,
    previews: super::previews::Shared,
) -> Router {
    with_resume(root, origin, previews, std::sync::Arc::new(|_| {}))
}
#[cfg(test)]
pub(super) fn with_resume(
    root: PathBuf,
    origin: String,
    previews: super::previews::Shared,
    resume: std::sync::Arc<dyn Fn(String) + Send + Sync>,
) -> Router {
    with_host(
        root,
        origin,
        previews,
        super::Host {
            app: None,
            resume,
            answer: None,
        },
    )
}
#[cfg(test)]
pub(super) fn with_host(
    root: PathBuf,
    origin: String,
    previews: super::previews::Shared,
    host: super::Host,
) -> Router {
    let ctx = Context {
        root,
        origin,
        previews,
        host,
        assets: None,
    };
    routes(legacy(), ctx)
}
pub(super) fn with_assets(
    root: PathBuf,
    origin: String,
    previews: super::previews::Shared,
    assets: super::assets::Loader,
    host: super::Host,
) -> Router {
    let ctx = Context {
        root,
        origin,
        previews,
        assets: Some(assets),
        host,
    };
    routes(
        Router::new()
            .route(
                "/",
                get(|| async { axum::response::Redirect::temporary("/remote") }),
            )
            .fallback(get(asset)),
        ctx,
    )
}
#[cfg(test)]
fn legacy() -> Router<Context> {
    use axum::response::Html;
    Router::new()
        .route(
            "/remote",
            get(|| async { axum::response::Redirect::temporary("/") }),
        )
        .route(
            "/remote/",
            get(|| async { axum::response::Redirect::temporary("/") }),
        )
        .route(
            "/sw.js",
            get(|| async {
                file(
                    "text/javascript; charset=utf-8",
                    include_bytes!("../../../integrations/mobile/sw.js"),
                )
            }),
        )
        .route(
            "/install.mjs",
            get(|| async {
                file(
                    "text/javascript; charset=utf-8",
                    include_bytes!("../../../integrations/mobile/install.mjs"),
                )
            }),
        )
        .route(
            "/",
            get(|| async { Html(include_str!("../../../integrations/mobile/index.html")) }),
        )
        .route(
            "/dictation.mjs",
            get(|| async {
                file(
                    "text/javascript; charset=utf-8",
                    include_bytes!("../../../integrations/mobile/dictation.mjs"),
                )
            }),
        )
        .route(
            "/dashboard.mjs",
            get(|| async {
                file(
                    "text/javascript; charset=utf-8",
                    include_bytes!("../../../integrations/mobile/dashboard.mjs"),
                )
            }),
        )
        .route(
            "/mobile.mjs",
            get(|| async {
                file(
                    "text/javascript; charset=utf-8",
                    include_bytes!("../../../integrations/mobile/app.mjs"),
                )
            }),
        )
        .route(
            "/style.css",
            get(|| async {
                file(
                    "text/css",
                    include_bytes!("../../../integrations/mobile/style.css"),
                )
            }),
        )
        .route(
            "/manifest.webmanifest",
            get(|| async {
                file(
                    "application/manifest+json",
                    include_bytes!("../../../integrations/mobile/manifest.webmanifest"),
                )
            }),
        )
        .route(
            "/icon.png",
            get(|| async {
                file(
                    "image/png",
                    include_bytes!("../../../integrations/chrome-extension/icon.png"),
                )
            }),
        )
        .route(
            "/icon-192.png",
            get(|| async {
                file(
                    "image/png",
                    include_bytes!("../../../integrations/mobile/icon-192.png"),
                )
            }),
        )
        .route(
            "/icon-512.png",
            get(|| async {
                file(
                    "image/png",
                    include_bytes!("../../../integrations/mobile/icon-512.png"),
                )
            }),
        )
}
fn routes(router: Router<Context>, ctx: Context) -> Router {
    router
        .route("/api/preview/{id}", get(preview))
        .route("/api/logout", post(logout))
        .route(
            "/api/rpc",
            post(rpc).layer(DefaultBodyLimit::max(24 * 1024 * 1024)),
        )
        .route("/api/pair", post(pair))
        .route("/api/command", post(command))
        .route("/api/deployments/resolve", post(release))
        .layer(DefaultBodyLimit::max(65536))
        .layer(middleware::from_fn_with_state(ctx.clone(), protect))
        .with_state(ctx)
}
