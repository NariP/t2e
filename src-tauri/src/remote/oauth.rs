#[cfg(test)]
#[path = "oauth_tests.rs"]
mod tests;
use super::{
    poppy::{self, digest, KeyResolver, ReplayCache},
    store,
};
use crate::{language::Language, workspace::model::database};
use axum::{
    extract::{DefaultBodyLimit, Query, State},
    http::{HeaderMap, StatusCode},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{get, post},
    Form, Json, Router,
};
use serde::Deserialize;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use url::Url;
#[derive(Clone)]
pub(super) struct ExternalAuthState {
    root: PathBuf,
    origin: String,
    resolver: Arc<dyn KeyResolver>,
    clock: fn() -> i64,
    replay: Arc<ReplayCache>,
    grants: Arc<GrantStore>,
}
impl ExternalAuthState {
    pub(super) fn authenticate(
        &self,
        db: &mut rusqlite::Connection,
        headers: &HeaderMap,
        method: &str,
        path: &str,
    ) -> Result<store::ExternalDevice, String> {
        poppy::authenticate_external(
            db,
            headers,
            method,
            &format!("{}{path}", self.origin),
            self.resolver.as_ref(),
            &self.replay,
            (self.clock)(),
        )
    }
    pub(super) fn new(
        root: PathBuf,
        origin: String,
        resolver: Arc<dyn KeyResolver>,
        clock: fn() -> i64,
    ) -> Self {
        Self {
            root,
            origin,
            resolver,
            clock,
            replay: Default::default(),
            grants: Default::default(),
        }
    }
}
#[derive(Default)]
struct GrantStore(Mutex<HashMap<String, PendingGrant>>);
struct PendingGrant {
    code_digest: String,
    client_id: String,
    redirect_uri: String,
    code_challenge: String,
    agent_name: String,
    orgs: Vec<String>,
    writable: bool,
    poppy_bound: bool,
    expires: i64,
}
pub(super) fn external_auth_routes(state: ExternalAuthState) -> Router {
    Router::new()
        .route("/oauth/authorize", get(show).post(authorize))
        .route("/oauth/token", post(token))
        .layer(DefaultBodyLimit::max(16384))
        .layer(axum::middleware::map_response(
            |mut response: Response| async move {
                let headers = response.headers_mut();
                headers.insert("cache-control", "no-store".parse().unwrap());
                headers.insert("referrer-policy", "no-referrer".parse().unwrap());
                let policy = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'";
                headers.insert("content-security-policy", policy.parse().unwrap());
                response
            },
        ))
        .with_state(state)
}

#[derive(Deserialize)]
struct Authorization {
    response_type: String,
    client_id: String,
    redirect_uri: String,
    code_challenge: String,
    code_challenge_method: String,
    state: Option<String>,
    scope: Option<String>,
    pairing_code: Option<String>,
    device_label: Option<String>,
}
fn base64url(s: &str) -> bool {
    (43..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
impl Authorization {
    fn validate(&self) -> Result<Url, StatusCode> {
        let url = Url::parse(&self.redirect_uri).map_err(|_| StatusCode::BAD_REQUEST)?;
        let local =
            url.scheme() == "http" && matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
        if self.response_type != "code"
            || self.client_id.trim().is_empty()
            || self.client_id.chars().count() > 512
            || self.code_challenge_method != "S256"
            || !base64url(&self.code_challenge)
            || !url.has_host()
            || (!local && url.scheme() != "https")
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || self.redirect_uri.chars().any(char::is_whitespace)
            || self.redirect_uri.contains('\\')
            || url
                .query_pairs()
                .any(|(k, _)| matches!(k.as_ref(), "state" | "code"))
        {
            return Err(StatusCode::BAD_REQUEST);
        }
        Ok(url)
    }
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
async fn show(
    State(state): State<ExternalAuthState>,
    Query(a): Query<Authorization>,
) -> Result<Html<String>, StatusCode> {
    a.validate()?;
    let lang = Language::read(&state.root);
    let mut hidden = String::new();
    for (name, value) in [
        ("client_id", Some(a.client_id.as_str())),
        ("redirect_uri", Some(&a.redirect_uri)),
        ("response_type", Some(&a.response_type)),
        ("code_challenge", Some(&a.code_challenge)),
        ("code_challenge_method", Some(&a.code_challenge_method)),
        ("state", a.state.as_deref()),
        ("scope", a.scope.as_deref()),
    ] {
        if let Some(v) = value {
            hidden.push_str(&format!(
                r#"<input type="hidden" name="{name}" value="{}">"#,
                escape(v)
            ));
        }
    }
    let title = escape(lang.text("Connect to T2E", "T2E 연결"));
    Ok(Html(format!(
        r#"<!doctype html><html lang="{}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>{title}</title><main><h1>{title}</h1><p dir="auto">{}</p><p>{} <bdi>{}</bdi></p><form method="post" action="/oauth/authorize">{hidden}<p><label>{}<br><input name="pairing_code" required pattern="[0-9 -]{{8,9}}" maxlength="9" inputmode="numeric" autocomplete="one-time-code"></label></p><p><label>{}<br><input name="device_label" maxlength="80"></label></p><button>{}</button></form></main></html>"#,
        lang.code(),
        escape(&a.client_id),
        escape(lang.text("Requested scopes", "요청 권한")),
        escape(a.scope.as_deref().unwrap_or("t2e:read")),
        escape(lang.text(
            "8-digit T2E pairing code (valid for 5 minutes)",
            "T2E 8자리 연결 코드(5분간 유효)"
        )),
        escape(lang.text("Device name (optional)", "기기 이름(선택)")),
        escape(lang.text("Allow access", "접근 허용"))
    )))
}

impl GrantStore {
    fn insert(&self, grant: PendingGrant, now: i64) -> Result<(), StatusCode> {
        let mut grants = self.0.lock().unwrap();
        grants.retain(|_, g| g.expires > now);
        if grants.len() >= 64 {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }
        grants.insert(grant.code_digest.clone(), grant);
        Ok(())
    }
    fn take(&self, code: &str, now: i64) -> Result<PendingGrant, StatusCode> {
        self.0
            .lock()
            .unwrap()
            .remove(&store::hash(code))
            .filter(|g| g.expires > now)
            .ok_or(StatusCode::BAD_REQUEST)
    }
}

impl ExternalAuthState {
    fn proof(
        &self,
        headers: &HeaderMap,
        path: &str,
        client: &str,
        now: i64,
    ) -> Result<bool, StatusCode> {
        if !headers.contains_key("poppy-session") {
            return Ok(false);
        }
        let raw = poppy::session_header(headers)
            .map_err(|_| StatusCode::UNAUTHORIZED)?
            .ok_or(StatusCode::UNAUTHORIZED)?;
        let issuer = poppy::verify_session(
            raw,
            self.resolver.as_ref(),
            &self.replay,
            now,
            "POST",
            &format!("{}{path}", self.origin),
            None,
        )
        .map_err(|_| StatusCode::UNAUTHORIZED)?;
        if issuer != client {
            return Err(StatusCode::UNAUTHORIZED);
        }
        Ok(true)
    }
}
async fn authorize(
    State(state): State<ExternalAuthState>,
    headers: HeaderMap,
    Form(a): Form<Authorization>,
) -> Result<Response, StatusCode> {
    let mut url = a.validate()?;
    if headers
        .get("origin")
        .is_some_and(|o| o != state.origin.as_str())
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let agent_name = a
        .device_label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            url::Url::parse(&a.client_id)
                .ok()
                .and_then(|u| u.host_str().map(String::from))
                .unwrap_or_else(|| a.client_id.chars().take(80).collect())
        });
    if agent_name.chars().count() > 80 {
        return Err(StatusCode::BAD_REQUEST);
    }
    tokio::task::spawn_blocking(move || {
        let now = (state.clock)();
        let mut db = database(&state.root).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let Ok((orgs, writable)) = store::consume_pairing_code(
            &mut db,
            a.pairing_code.as_deref().unwrap_or_default(),
            now,
        ) else {
            let lang = Language::read(&state.root);
            return Ok((
                StatusCode::UNAUTHORIZED,
                Html(format!(
                    "<!doctype html><meta charset=utf-8><p>{}</p>",
                    escape(lang.text(
                        "The pairing code is invalid or expired.",
                        "연결 코드가 올바르지 않거나 만료되었습니다."
                    ))
                )),
            )
                .into_response());
        };
        let poppy_bound = state.proof(&headers, "/oauth/authorize", &a.client_id, now)?
            || (poppy::valid_issuer(&a.client_id)
                && state
                    .resolver
                    .keys(&a.client_id, now)
                    .is_ok_and(|keys| !keys.is_empty()));
        let code = store::random_secret().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        url.query_pairs_mut().append_pair("code", &code);
        if let Some(value) = a.state {
            url.query_pairs_mut().append_pair("state", &value);
        }
        state.grants.insert(
            PendingGrant {
                code_digest: store::hash(&code),
                client_id: a.client_id,
                redirect_uri: a.redirect_uri,
                code_challenge: a.code_challenge,
                agent_name,
                orgs,
                writable,
                poppy_bound,
                expires: now + 60,
            },
            now,
        )?;
        Ok(Redirect::to(url.as_str()).into_response())
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

#[derive(Deserialize)]
struct Exchange {
    grant_type: String,
    client_id: String,
    redirect_uri: String,
    code: String,
    code_verifier: String,
}
async fn token(
    State(state): State<ExternalAuthState>,
    headers: HeaderMap,
    request: axum::extract::Request,
) -> Result<Json<serde_json::Value>, StatusCode> {
    use axum::extract::FromRequest;
    let content = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let a: Exchange = if content.split(';').next() == Some("application/json") {
        Json::from_request(request, &())
            .await
            .map_err(|e| e.status())?
            .0
    } else {
        Form::from_request(request, &())
            .await
            .map_err(|e| e.status())?
            .0
    };
    if a.grant_type != "authorization_code" {
        return Err(StatusCode::BAD_REQUEST);
    }
    let now = (state.clock)();
    let grant = state.grants.take(&a.code, now)?;
    if a.client_id != grant.client_id
        || a.redirect_uri != grant.redirect_uri
        || !(43..=128).contains(&a.code_verifier.len())
        || !a
            .code_verifier
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
        || digest(&a.code_verifier) != grant.code_challenge
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    tokio::task::spawn_blocking(move || {
        let proof = state.proof(&headers, "/oauth/token", &a.client_id, now)?;
        if grant.poppy_bound && !proof {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let mut db = database(&state.root).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let access = store::issue_external_device(
            &mut db,
            &grant.agent_name,
            &grant.orgs,
            grant.writable,
            (grant.poppy_bound || proof).then_some(&a.client_id),
            now,
        )
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let scope = if grant.writable {
            "t2e:read t2e:write"
        } else {
            "t2e:read"
        };
        let body = serde_json::json!({
            "access_token": access,
            "token_type": "Bearer",
            "expires_in": store::TTL,
            "scope": scope
        });
        Ok(Json(body))
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}
