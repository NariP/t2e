use serde_json::Value;
use std::{io::Read, sync::OnceLock};

pub struct Request<'a> {
    pub method: &'a str,
    pub url: &'a str,
    pub bearer: &'a str,
    pub body: Option<&'a Value>,
}
pub struct Reply {
    pub status: u16,
    pub body: Vec<u8>,
}
pub enum Failure {
    Send,
    Read,
    TooLarge,
}
pub type Transport = Box<dyn Fn(&Request) -> Result<Reply, String> + Send + Sync>;
static TRANSPORT: OnceLock<Transport> = OnceLock::new();

pub fn use_transport(transport: Transport) -> Result<(), String> {
    TRANSPORT
        .set(transport)
        .map_err(|_| "The deployment transport is already set.".into())
}

pub(super) fn send(
    client: &reqwest::blocking::Client,
    request: &Request,
    headers: &[(&str, &str)],
    limit: usize,
) -> Result<Reply, Failure> {
    let reply = if let Some(transport) = TRANSPORT.get() {
        transport(request).map_err(|_| Failure::Send)?
    } else {
        if cfg!(test) || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
            let loopback = url::Url::parse(request.url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.trim_matches(['[', ']']).to_owned()))
                .is_some_and(|h| matches!(h.as_str(), "localhost" | "127.0.0.1" | "::1"));
            if !loopback {
                return Err(Failure::Send);
            }
        }
        let mut builder = match request.body {
            Some(body) => client.post(request.url).json(body),
            None => client.get(request.url),
        }
        .bearer_auth(request.bearer);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let response = builder.send().map_err(|_| Failure::Send)?;
        let status = response.status().as_u16();
        let mut body = Vec::new();
        response
            .take(limit as u64 + 1)
            .read_to_end(&mut body)
            .map_err(|_| Failure::Read)?;
        Reply { status, body }
    };
    if reply.body.len() > limit {
        return Err(Failure::TooLarge);
    }
    Ok(reply)
}
