use super::{rpc::BOT_SUGGESTIONS_NEED_EVERY_ORGANIZATION, store};
use crate::{language::Language, workspace::model::database};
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
    assets: super::assets::Loader,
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
    let is_page = req.uri().path().starts_with("/api/page/");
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
    if is_page {
        h.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(
                "sandbox allow-scripts allow-forms allow-modals; frame-ancestors 'self'",
            ),
        );
        h.insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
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
        let decision = match &cmd {store::Command::Answer{thread_id,decision_id,..}=>Some((thread_id.clone(),decision_id.clone())),_=>None};
        let mut db = database(&c.root)?;
        let data = store::access(&mut db, &secret, cmd, store::unix_now())?;
        if let Some((thread,id))=decision {
            let ready:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM thread_decisions d JOIN followups f ON d.resume=f.request AND d.thread_id=f.thread_id WHERE d.thread_id=? AND d.id=? AND d.state='answered' AND f.state='ready')",rusqlite::params![thread,id],|r|r.get(0)).map_err(|e|e.to_string())?;
            if ready {(c.host.resume)(thread);}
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
fn phone_reason(error: &str, language: Language) -> Option<&str> {
    let korean = error.chars().any(|c| ('가'..='힣').contains(&c));
    let private = error.contains(['/', '\\', '~', '@', '='])
        || error
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
            .any(|word| word.len() >= 16);
    let is_sentence = match language {
        Language::Korean => korean,
        Language::Pack(_) => {
            plain_english_sentence(error)
                || (!error.is_ascii()
                    && !technical_text(error)
                    && error.ends_with(['.', '!', '?', '。', '！', '？', '…', '।', '؟']))
        }
        Language::English => !korean && plain_english_sentence(error),
    };
    (is_sentence && !private && error.chars().count() <= 200).then_some(error)
}
fn technical_text(error: &str) -> bool {
    error.contains(['_', '[', ']', '{', '}', '(', ')', '`', '<', '>']) || error.contains("::")
}
fn plain_english_sentence(error: &str) -> bool {
    error.starts_with(|c: char| c.is_ascii_uppercase())
        && error.ends_with(['.', '!', '?'])
        && !technical_text(error)
}
fn bad_request(error: &str, language: Language) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json({
            let mut body = json!({"error":error,"language":language.code()});
            if let Some(pack) = language.phone_pack(false) {
                body["pack"] = pack;
            }
            body
        }),
    )
        .into_response()
}
fn rpc_failure(error: &str, language: Language) -> Response {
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
        | BOT_SUGGESTIONS_NEED_EVERY_ORGANIZATION => deny(
            StatusCode::FORBIDDEN,
            "This action is unavailable for this device",
        ),
        "Wait for the active run or maintenance to finish before importing or cleaning up."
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
        | "Enter between 1 and 256 characters." => bad_request(error, Language::English),
        _ => bad_request(
            phone_reason(error, language).unwrap_or(language.text(
                "The Mac couldn't handle the request.",
                "요청을 처리하지 못했어요.",
            )),
            language,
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
    let failures = c.root.clone();
    match tokio::task::spawn_blocking(move || {
        let mut db = database(&c.root)?;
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
        Ok(Err(error)) => rpc_failure(&error, Language::read(&failures)),
        Err(_) => deny(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Remote service unavailable",
        ),
    }
}
async fn page(
    axum::extract::Path((token, path)): axum::extract::Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    use crate::organizations::pages::SITES;
    let range = headers
        .get(header::RANGE)
        .and_then(|range| range.to_str().ok())
        .map(str::to_owned);
    let Ok(reply) =
        tokio::task::spawn_blocking(move || SITES.serve(&token, &path, range.as_deref())).await
    else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let mut response = (
        StatusCode::from_u16(reply.status).unwrap_or(StatusCode::NOT_FOUND),
        [
            (header::CONTENT_TYPE, reply.mime),
            (header::ACCEPT_RANGES, "bytes"),
        ],
        reply.body,
    )
        .into_response();
    if let Some(range) = reply
        .range
        .and_then(|range| HeaderValue::from_str(&range).ok())
    {
        response.headers_mut().insert(header::CONTENT_RANGE, range);
    }
    response
}
async fn asset(State(c): State<Context>, uri: axum::http::Uri) -> Response {
    let loader = c.assets.clone();
    tokio::task::spawn_blocking(move || {
        let path = match uri.path() {
            "/remote/" => "/remote",
            path => path,
        };
        super::assets::serve(&loader, path, crate::language::Language::read(&c.root))
    })
    .await
    .ok()
    .flatten()
    .unwrap_or_else(|| StatusCode::NOT_FOUND.into_response())
}
#[cfg(test)]
pub fn router(root: PathBuf, origin: String) -> Router {
    with_assets(
        root,
        origin,
        Default::default(),
        std::sync::Arc::new(|_| None),
        super::Host {
            app: None,
            resume: std::sync::Arc::new(|_| {}),
            answer: None,
        },
    )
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
        assets,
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
fn routes(router: Router<Context>, ctx: Context) -> Router {
    router
        .route("/api/preview/{id}", get(preview))
        .route("/api/page/{token}/{*path}", get(page))
        .route("/api/logout", post(logout))
        .route(
            "/api/rpc",
            post(rpc).layer(DefaultBodyLimit::max(24 * 1024 * 1024)),
        )
        .route("/api/pair", post(pair))
        .route("/api/command", post(command))
        .layer(DefaultBodyLimit::max(65536))
        .layer(middleware::from_fn_with_state(ctx.clone(), protect))
        .with_state(ctx)
}

#[cfg(test)]
#[path = "http_tests.rs"]
mod tests;
