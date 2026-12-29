#[cfg(test)]
#[path = "poppy_tests.rs"]
pub(super) mod tests;
use super::store;
use axum::http::HeaderMap;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, io::Read, net::IpAddr, sync::Mutex, time::Duration};
use url::Url;

type Result<T> = std::result::Result<T, String>;
macro_rules! ensure {
    ($condition:expr) => {
        if !($condition) {
            return Err("Invalid Poppy data".into());
        }
    };
}
pub(super) const SESSION: &str = "poppy-session+jwt";
const DELEGATION: &str = "poppy-delegation+jwt";
pub(super) fn digest(s: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(s.as_bytes()))
}

fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            !v.is_private()
                && !v.is_loopback()
                && !v.is_link_local()
                && !v.is_multicast()
                && !v.is_documentation()
                && !matches!(
                    v.octets(),
                    [0 | 224..=255, ..] | [100, 64..=127, ..] | [198, 18 | 19, ..] | [192, 0, 0, _]
                )
        }
        IpAddr::V6(v) => {
            v.segments()[0] & 0xe000 == 0x2000
                && !matches!(v.segments(), [0x2002, ..] | [0x2001, 0 | 0xdb8, ..])
        }
    }
}
pub(super) fn valid_issuer(s: &str) -> bool {
    guard(s).is_ok()
}
fn guard(s: &str) -> Result<Url> {
    let u = Url::parse(s).map_err(crate::err)?;
    ensure!(
        u.scheme() == "https"
            && u.has_host()
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && !s.contains('@')
            && !s.contains('\\')
            && !s.chars().any(char::is_whitespace)
    );
    match u.host() {
        Some(url::Host::Ipv4(v)) => ensure!(public(v.into())),
        Some(url::Host::Ipv6(v)) => ensure!(public(v.into())),
        Some(url::Host::Domain(d)) => ensure!(d.trim_end_matches('.') != "localhost"),
        None => return Err("Missing host".into()),
    }
    Ok(u)
}

fn fetch(s: &str) -> Result<Value> {
    let url = guard(s)?;
    let host = url.host_str().ok_or("Missing host")?;
    let addresses = url.socket_addrs(|| Some(443)).map_err(crate::err)?;
    ensure!(!addresses.is_empty() && addresses.iter().all(|a| public(a.ip())));
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .resolve_to_addrs(host, &addresses)
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(crate::err)?;
    let response = client.get(url).send().map_err(crate::err)?;
    ensure!(response.status().is_success());
    let mut bytes = Vec::new();
    response
        .take(65537)
        .read_to_end(&mut bytes)
        .map_err(crate::err)?;
    ensure!(bytes.len() <= 65536);
    serde_json::from_slice(&bytes).map_err(crate::err)
}
pub(super) trait KeyResolver: Send + Sync {
    fn keys(&self, issuer: &str, now: i64) -> Result<Vec<Value>>;
}
#[derive(Default)]
pub(super) struct HttpKeyResolver(Mutex<HashMap<String, (i64, Vec<Value>)>>);
impl KeyResolver for HttpKeyResolver {
    fn keys(&self, issuer: &str, now: i64) -> Result<Vec<Value>> {
        if let Some((_, keys)) = self
            .0
            .lock()
            .unwrap()
            .get(issuer)
            .filter(|(until, _)| *until > now)
        {
            return Ok(keys.clone());
        }
        let meta = fetch(issuer)?;
        ensure!(meta["client_id"] == issuer);
        let set = match meta.get("jwks") {
            Some(v) => v.clone(),
            None => fetch(field(&meta, "jwks_uri")?)?,
        };
        let keys: Vec<_> = set["keys"]
            .as_array()
            .ok_or("Missing keys")?
            .iter()
            .filter(|v| point(v).is_ok())
            .cloned()
            .collect();
        ensure!(!keys.is_empty());
        let mut cache = self.0.lock().unwrap();
        cache.retain(|_, (until, _)| *until > now);
        if cache.len() < 128 {
            cache.insert(issuer.to_owned(), (now + 300, keys.clone()));
        }
        Ok(keys)
    }
}
fn field<'a>(v: &'a Value, name: &str) -> Result<&'a str> {
    v[name]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Missing {name}"))
}
fn decode(s: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(s).map_err(crate::err)
}
fn point(v: &Value) -> Result<[u8; 65]> {
    ensure!(
        v["kty"] == "EC"
            && v["crv"] == "P-256"
            && v.get("d").is_none()
            && v.get("alg").is_none_or(|a| a == "ES256")
            && v.get("use").is_none_or(|a| a == "sig")
    );
    let mut key = [4; 65];
    for (name, part) in ["x", "y"].into_iter().zip(key[1..].chunks_mut(32)) {
        let bytes = decode(field(v, name)?)?;
        ensure!(bytes.len() == 32);
        part.copy_from_slice(&bytes);
    }
    Ok(key)
}

struct Jwt<'a> {
    header: Value,
    claims: Value,
    input: &'a str,
    signature: Vec<u8>,
}
impl<'a> Jwt<'a> {
    fn parse(raw: &'a str, typ: &str) -> Result<Self> {
        ensure!(raw.len() <= 32768);
        let (input, sig) = raw.rsplit_once('.').ok_or("Missing signature")?;
        let (head, payload) = input.split_once('.').ok_or("Missing payload")?;
        let header: Value = serde_json::from_slice(&decode(head)?).map_err(crate::err)?;
        ensure!(
            header["alg"] == "ES256"
                && header["typ"] == typ
                && header.get("crit").is_none()
                && header.get("b64").is_none()
        );
        Ok(Self {
            header,
            claims: serde_json::from_slice(&decode(payload)?).map_err(crate::err)?,
            input,
            signature: decode(sig)?,
        })
    }
    fn verify(&self, keys: &[Value]) -> Result<()> {
        use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};
        let kid = self.header.get("kid");
        ensure!(keys
            .iter()
            .any(|k| kid.is_none_or(|id| id.is_string() && id == &k["kid"])
                && point(k).is_ok_and(|p| UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, p)
                    .verify(self.input.as_bytes(), &self.signature)
                    .is_ok())));
        Ok(())
    }
    fn window(&self, now: i64, max: i64) -> Result<i64> {
        let start = self.claims["iat"].as_i64().ok_or("Missing iat")?;
        let end = self.claims["exp"].as_i64().ok_or("Missing exp")?;
        ensure!(
            start <= now.saturating_add(60)
                && end > now.saturating_sub(60)
                && end > start
                && end.saturating_sub(start) <= max
        );
        Ok(end)
    }
}
#[derive(Default)]
pub(super) struct ReplayCache(Mutex<HashMap<(String, String), i64>>);
pub(super) fn verify_session(
    raw: &str,
    resolver: &dyn KeyResolver,
    replay: &ReplayCache,
    now: i64,
    method: &str,
    target: &str,
    bearer: Option<&str>,
) -> Result<String> {
    let jwt = Jwt::parse(raw, SESSION)?;
    let v = &jwt.claims;
    let iss = field(v, "iss")?;
    guard(iss)?;
    let end = jwt.window(now, 300)?;
    let id = field(v, "jti")?;
    let url = Url::parse(target).map_err(crate::err)?;
    let origin = url.origin().ascii_serialization();
    ensure!(
        url.scheme() == "https"
            && url.fragment().is_none()
            && id.len() <= 128
            && method == method.to_ascii_uppercase()
            && v["htm"] == method
            && v["htu"] == target
            && (v["aud"] == origin || v["aud"] == &origin[8..])
    );
    if let Some(token) = bearer {
        ensure!(v["ath"] == digest(token));
    }
    let keys = resolver.keys(iss, now)?;
    match (jwt.header.get("poppy_dlg"), v.get("poppy_dlg")) {
        (None, None) => jwt.verify(&keys)?,
        (Some(raw), None) | (None, Some(raw)) => {
            let dlg = Jwt::parse(raw.as_str().ok_or("Invalid delegation")?, DELEGATION)?;
            dlg.window(now, 86400)?;
            ensure!(dlg.claims["iss"] == iss);
            dlg.verify(&keys)?;
            jwt.verify(std::slice::from_ref(&dlg.claims["cnf"]["jwk"]))?;
        }
        _ => return Err("Ambiguous delegation".into()),
    }
    let mut seen = replay.0.lock().unwrap();
    seen.retain(|_, until| *until > now);
    let key = (iss.to_owned(), id.to_owned());
    ensure!(seen.len() < 4096 && !seen.contains_key(&key));
    seen.insert(key, end.saturating_add(60));
    Ok(iss.into())
}

pub(super) struct ApprovalReceipt {
    pub operation_id: String,
    pub revision: String,
    pub approver: String,
    pub approved_at: i64,
    pub input_type: String,
    pub reference: Option<String>,
}
pub(super) fn parse_approval(header: &str) -> Result<ApprovalReceipt> {
    let mut rest = header.trim_matches([' ', '\t']);
    let mut fields = HashMap::new();
    let mut timestamp = None;
    loop {
        let (name, value) = rest.split_once('=').ok_or("Missing value")?;
        if name == "approved_at" {
            let (number, tail) =
                value.split_at(value.find([',', ' ', '\t']).unwrap_or(value.len()));
            let digits = number.strip_prefix('-').unwrap_or(number);
            ensure!(
                timestamp.is_none()
                    && (1..=15).contains(&digits.len())
                    && digits.bytes().all(|b| b.is_ascii_digit())
            );
            timestamp = Some(number.parse().map_err(crate::err)?);
            rest = tail;
        } else {
            ensure!(matches!(
                name,
                "operation_id" | "revision" | "approver" | "input_type" | "reference"
            ));
            let mut chars = value.strip_prefix('"').ok_or("Expected string")?.chars();
            let mut s = String::new();
            loop {
                match chars.next() {
                    Some('"') => break,
                    Some('\\') => match chars.next() {
                        Some(c @ ('"' | '\\')) => s.push(c),
                        _ => return Err("Invalid escape".into()),
                    },
                    Some(c @ ' '..='~') => s.push(c),
                    _ => return Err("Invalid string".into()),
                }
            }
            ensure!(fields.insert(name, s).is_none());
            rest = chars.as_str();
        }
        rest = rest.trim_start_matches([' ', '\t']);
        if rest.is_empty() {
            break;
        }
        rest = rest
            .strip_prefix(',')
            .ok_or("Invalid separator")?
            .trim_start_matches([' ', '\t']);
    }
    let mut required = |name: &str| fields.remove(name).ok_or("Missing approval field");
    let operation_id = required("operation_id")?;
    let revision = required("revision")?;
    let approver = required("approver")?;
    let input_type = required("input_type")?;
    ensure!(!operation_id.is_empty() && !revision.is_empty() && approver == "user");
    Ok(ApprovalReceipt {
        operation_id,
        revision,
        approver,
        input_type,
        approved_at: timestamp.ok_or("Missing time")?,
        reference: fields.remove("reference"),
    })
}

pub(super) fn session_header(headers: &HeaderMap) -> Result<Option<&str>> {
    ensure!(headers.get_all("poppy-session").iter().count() <= 1);
    headers
        .get("poppy-session")
        .map(|v| v.to_str().map_err(crate::err))
        .transpose()
}

pub(super) fn authenticate_external(
    db: &mut rusqlite::Connection,
    headers: &HeaderMap,
    method: &str,
    target: &str,
    resolver: &dyn KeyResolver,
    replay: &ReplayCache,
    now: i64,
) -> Result<store::ExternalDevice> {
    ensure!(headers.get_all("authorization").iter().count() == 1);
    let bearer = headers["authorization"]
        .to_str()
        .map_err(crate::err)?
        .strip_prefix("Bearer ")
        .ok_or("Missing bearer")?;
    let issuer = session_header(headers)?
        .map(|s| verify_session(s, resolver, replay, now, method, target, Some(bearer)))
        .transpose()?;
    store::verify_external_token(db, bearer, issuer.as_deref(), now)
}
pub(super) fn approval_challenge(operation_id: &str, revision: &str, summary: &str) -> Value {
    json!({"error":"approval_required","operation_id":operation_id,"revision":revision,"summary":summary})
}
