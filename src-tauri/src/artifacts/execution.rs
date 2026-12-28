use super::{
    dirs, dispatch,
    manifest::{
        Action, Auth, Bundle, Content, InputKind, Operation, Place, Provider, ResponseFormat,
    },
    Context, Request,
};
use serde::Deserialize;
use serde_json::Value;
use std::{
    fs::OpenOptions,
    io::{Read, Write},
    net::{IpAddr, ToSocketAddrs},
    os::unix::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
};
use url::Url;
use uuid::Uuid;

#[derive(Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Allow,
    Risky,
    Ask,
}
impl Mode {
    fn for_thread(db: &rusqlite::Connection, thread: &str) -> Result<Self, String> {
        if crate::inbox::alerts::requires_confirmation(db, thread)? {
            return Ok(Self::Ask);
        }
        let saved: String = db
            .query_row(
                "SELECT coalesce((SELECT mode FROM permissions WHERE thread_id=?1),'risky')",
                [thread],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        match saved.as_str() {
            "allow" => Ok(Self::Allow),
            "risky" => Ok(Self::Risky),
            "ask" => Ok(Self::Ask),
            _ => Err("Invalid conversation permission.".into()),
        }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Call {
    id: Uuid,
    revision: u64,
    action: String,
    request_id: Uuid,
    #[serde(default)]
    thread_id: Option<String>,
    context: Context,
    mode: Mode,
    confirmed: bool,
    #[serde(default)]
    account: Option<String>,
    #[serde(default)]
    body: Option<Value>,
}
pub const UNCONFIRMED: &str = " Delivery is unconfirmed.";
pub fn unconfirmed(reason: impl std::fmt::Display) -> String {
    format!("{reason}{UNCONFIRMED}")
}
pub const NEEDS_CONFIRMATION: &str = "This action needs confirmation in the current conversation";
#[derive(Clone)]
pub struct HttpAction {
    pub own_server: bool,
    pub oracle_cli: bool,
    pub public_no_credentials: bool,
    pub url: Url,
    pub organization: String,
    pub connector_id: String,
    pub account: Option<String>,
    pub requires_auth: bool,
    pub method: &'static str,
    pub etag: Option<String>,
    pub body: Option<Value>,
    pub auth: Auth,
    pub response: ResponseFormat,
    pub headers: Vec<(&'static str, &'static str)>,
}

pub fn execute(
    root: &Path,
    call: Call,
    mut send: impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let entry = dispatch(
        root,
        Request::Get {
            id: call.id,
            context: Some(call.context.clone()),
        },
    )?;
    if entry["revision"].as_u64() != Some(call.revision) {
        return Err("The connector changed. Review its actions again.".into());
    }
    let bundle: Bundle =
        serde_json::from_value(entry["bundle"].clone()).map_err(|e| e.to_string())?;
    let Content::Connector {
        base_url,
        actions,
        requires_auth,
        provider,
        service,
        auth,
        engine,
        ..
    } = bundle.manifest.content
    else {
        return Err("Choose a connector".into());
    };
    let action = actions
        .iter()
        .find(|a| a.id == call.action)
        .ok_or("Unknown connector action")?;
    let originating = if let Some(thread) = call.thread_id.as_deref() {
        let db = crate::workspace::model::database(root)?;
        crate::today::proposals::validate_context(
            &db,
            &call.context.org,
            thread,
            call.context.project_id.as_deref(),
        )?;
        Some((db, call.context.org.clone(), thread))
    } else {
        None
    };
    let effective_mode = if let Some((db, _, thread)) = &originating {
        call.mode.max(Mode::for_thread(db, thread)?)
    } else {
        call.mode
    };
    let confirm = match effective_mode {
        Mode::Ask => true,
        Mode::Risky => {
            let send_reply = matches!(
                &provider,
                Some(Provider::Slack | Provider::Notion | Provider::Figma | Provider::GoogleGmail)
            ) && action.id == "reply"
                && action.operation == Operation::Create;
            let remembered = if let Some((db, _, thread)) = &originating {
                send_reply && crate::today::bots::may_skip_ask(db, thread, "send")?
            } else {
                false
            };
            action.operation != Operation::Read && !remembered
        }
        Mode::Allow => false,
    };
    if confirm && !call.confirmed {
        return Err(NEEDS_CONFIRMATION.into());
    }
    let service = service
        .as_deref()
        .map(crate::artifacts::services::by_id)
        .transpose()?;
    let generic = provider.is_none() && service.is_none();
    if generic
        && action.inputs.is_empty()
        && action.operation == Operation::Read
        && call.body.is_some()
    {
        return Err("Read actions have no request body".into());
    }
    if let Some(body) = &call.body {
        let limit = if matches!(provider, Some(Provider::Generation)) {
            12 * 1024 * 1024
        } else {
            64_000
        };
        if serde_json::to_vec(body).map_err(|e| e.to_string())?.len() > limit {
            return Err("The request body exceeds this connector’s size limit".into());
        }
    }
    let (url, body) = if generic {
        endpoint(&base_url, action, call.body)?
    } else {
        (
            Url::parse(&base_url)
                .and_then(|u| u.join(&action.path))
                .map_err(|_| "Invalid endpoint")?,
            call.body,
        )
    };
    let method = match action.operation {
        Operation::Read => "GET",
        Operation::Create => "POST",
        Operation::Update => "PATCH",
        Operation::Delete => "DELETE",
    };
    let folder = dirs(root, Path::new("connector-runs"), true)?;
    let file = folder.join(call.request_id.to_string());
    let mut receipt = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(file)
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                "This request was already attempted. Review its result before submitting again."
                    .to_string()
            } else {
                e.to_string()
            }
        })?;
    writeln!(receipt, "started {}", call.id)
        .and_then(|()| receipt.sync_all())
        .map_err(|e| e.to_string())?;
    let mut plan = HttpAction {
        own_server: false,
        oracle_cli: matches!(&provider, Some(Provider::Deployment))
            && super::deployment::uses_cli(&url),
        public_no_credentials: service.is_some_and(|s| !s.requires_auth()),
        url,
        organization: call.context.org,
        connector_id: call.id.to_string(),
        account: call.account,
        requires_auth,
        method,
        body,
        etag: None,
        auth,
        response: action.response.clone(),
        headers: vec![],
    };
    let result = match provider {
        Some(Provider::RecordLookup) => {
            let input = plan.body.take().ok_or("A record reference is required.")?;
            let key = input["reference"]
                .as_str()
                .filter(|s| super::manifest::identifier(s))
                .ok_or("Choose a valid record reference.")?;
            plan.url.query_pairs_mut().append_pair("reference", key);
            send(&plan)
        }
        Some(Provider::CloudResources) => super::resources::run(plan, &action.id, &mut send),
        Some(Provider::Generation) => {
            super::generation::run(engine.as_deref(), plan, &action.id, &mut send)
        }
        Some(Provider::Deployment) => super::deployment::run(plan, &action.id, &mut send),
        Some(Provider::GithubPulls) => {
            let args = plan.body.take().unwrap_or(Value::Null);
            super::github::run(&plan, &action.id, &args, &mut send)
        }
        None => match service {
            Some(declaration) => {
                crate::artifacts::services::run(declaration, plan, &action.id, &mut send)
            }
            None => send(&plan),
        },
        Some(Provider::Telegram) => {
            plan.method = "MTPROTO";
            send(&plan)
        }
        Some(Provider::GoogleCalendar) => {
            let args = plan.body.take().unwrap_or(Value::Null);
            super::calendar::run(&plan, &action.id, &args, call.request_id, &mut send)
        }
        Some(Provider::GoogleGmail) => {
            let args = plan.body.take().unwrap_or(Value::Null);
            super::gmail::run_for_profile(root, &plan, &action.id, &args, &mut send)
        }
        Some(adapter @ (Provider::Slack | Provider::Notion | Provider::Figma)) => {
            let args = plan.body.take().unwrap_or(Value::Null);
            super::comments::run(&adapter, &plan, &action.id, &args, &mut send)
        }
    };
    let state = if result.is_ok() {
        "complete"
    } else {
        "failed-or-unknown"
    };
    writeln!(receipt, "{state}")
        .and_then(|()| receipt.sync_all())
        .map_err(|e| e.to_string())?;
    if result.is_ok() {
        if let Some((db, org, thread)) = originating {
            let _ = crate::today::proposals::record(
                &db,
                &org,
                thread,
                &call.id.to_string(),
                &action.id,
                chrono::Utc::now().timestamp(),
            );
        }
    }
    result
}
fn endpoint(
    base: &str,
    action: &Action,
    body: Option<Value>,
) -> Result<(Url, Option<Value>), String> {
    let mut url = Url::parse(base).map_err(|_| "Invalid endpoint")?;
    if action.inputs.is_empty() {
        let url = url.join(&action.path).map_err(|_| "Invalid endpoint")?;
        return Ok((url, body));
    }
    let mut given = match body {
        None | Some(Value::Null) => serde_json::Map::new(),
        Some(Value::Object(map)) => map,
        Some(_) => return Err("Send the action inputs as one object".into()),
    };
    let mut values = vec![];
    for input in &action.inputs {
        let value = match given.remove(&input.name).filter(|v| !v.is_null()) {
            Some(v) => v,
            None => match &input.default {
                Some(v) => v.clone(),
                None if input.required => return Err(format!("{} is required", input.name)),
                None => continue,
            },
        };
        let bad = || format!("{} is not a valid value", input.name);
        let text = |v: &str| {
            !v.is_empty()
                && v.len() <= input.max_length.unwrap_or(500)
                && !v.chars().any(char::is_control)
        };
        let rendered = match input.kind {
            InputKind::Integer => {
                let n = value.as_i64().ok_or_else(bad)?;
                if input.min.is_some_and(|m| n < m) || input.max.is_some_and(|m| n > m) {
                    return Err(format!("{} is out of range", input.name));
                }
                n.to_string()
            }
            InputKind::String => value
                .as_str()
                .filter(|v| text(v))
                .ok_or_else(bad)?
                .to_owned(),
            InputKind::Date => value
                .as_str()
                .and_then(|v| chrono::NaiveDate::parse_from_str(v, "%Y-%m-%d").ok())
                .ok_or_else(bad)?
                .to_string(),
            InputKind::StringList => {
                let items = value
                    .as_array()
                    .filter(|a| !a.is_empty() && a.len() <= 100)
                    .ok_or_else(bad)?;
                if !items.iter().all(|i| i.as_str().is_some_and(text)) {
                    return Err(bad());
                }
                value.to_string()
            }
        };
        if input.place == Place::Path
            && (rendered.contains('/') || rendered == "." || rendered == "..")
        {
            return Err(bad());
        }
        values.push((input, rendered));
    }
    if let Some(span) = &action.span {
        let day = |n: &str| {
            values
                .iter()
                .find(|(i, _)| i.name == n)
                .and_then(|(_, v)| chrono::NaiveDate::parse_from_str(v, "%Y-%m-%d").ok())
        };
        if let (Some(from), Some(to)) = (day(&span.from), day(&span.to)) {
            if !(0..=i64::from(span.max_days)).contains(&(to - from).num_days()) {
                return Err(format!(
                    "Choose up to {} days, ending after the start",
                    span.max_days
                ));
            }
        }
    }
    if action.operation == Operation::Read && !given.is_empty() {
        return Err("This action has no input named that".into());
    }
    {
        let mut segments = url.path_segments_mut().map_err(|_| "Invalid endpoint")?;
        segments.pop_if_empty();
        for part in action.path.split('/').filter(|p| !p.is_empty()) {
            let name = part.strip_prefix('{').and_then(|p| p.strip_suffix('}'));
            match name.and_then(|n| {
                values
                    .iter()
                    .find(|(i, _)| i.place == Place::Path && i.param() == n)
            }) {
                Some((_, value)) => segments.push(value),
                None => segments.push(part),
            };
        }
    }
    {
        let mut pairs = url.query_pairs_mut();
        for (input, value) in values.iter().filter(|(i, _)| i.place == Place::Query) {
            pairs.append_pair(input.param(), value);
        }
    }
    if url.query() == Some("") {
        url.set_query(None);
    }
    let rest = (!given.is_empty()).then_some(Value::Object(given));
    Ok((url, rest))
}
pub fn basic(raw: &[u8]) -> Result<zeroize::Zeroizing<String>, String> {
    use base64::Engine;
    let value = std::str::from_utf8(raw).map_err(|_| "Invalid service account")?;
    let (user, secret) = value
        .split_once(':')
        .ok_or("Save the account as username:secret")?;
    if user.is_empty()
        || secret.is_empty()
        || value.len() > 4096
        || !value.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err("Invalid service account".into());
    }
    Ok(zeroize::Zeroizing::new(
        base64::engine::general_purpose::STANDARD.encode(raw),
    ))
}
pub fn parse(format: &ResponseFormat, body: &str) -> Result<Value, String> {
    if *format == ResponseFormat::Json {
        return serde_json::from_str(body).map_err(|_| "Expected a JSON response".into());
    }
    let mut items = vec![];
    for line in body.lines().filter(|l| !l.trim().is_empty()) {
        if items.len() >= 1000 {
            return Err("More than 1000 lines returned. Narrow the request.".into());
        }
        items
            .push(serde_json::from_str::<Value>(line).map_err(|_| "Invalid line in the response")?);
    }
    Ok(serde_json::json!({ "items": items }))
}
pub fn public_host(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !matches!(a, 0 | 10 | 127 | 224..=255)
                && !matches!(
                    (a, b),
                    (100, 64..=127) | (169, 254) | (172, 16..=31) | (192, 168) | (198, 18..=19)
                )
                && !matches!(
                    (a, b, c),
                    (192, 0, 0 | 2) | (192, 88, 99) | (198, 51, 100) | (203, 0, 113)
                )
        }
        IpAddr::V6(v) => {
            let s = v.segments();
            s[0] & 0xe000 == 0x2000
                && s[0] != 0x2002
                && !(s[0] == 0x2001 && (s[1] <= 0x1ff || s[1] == 0xdb8))
                && !(s[0] == 0x3fff && s[1] & 0xf000 == 0)
        }
    }
}
fn own_network(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, ..] = v.octets();
            v.is_loopback() || v.is_private() || (a == 100 && (64..=127).contains(&b))
        }
        IpAddr::V6(v) => v.is_loopback() || v.segments()[0] & 0xfe00 == 0xfc00,
    }
}
fn protocols(action: &HttpAction) -> &'static str {
    if action.own_server {
        "=http,https"
    } else {
        "=https"
    }
}
fn reachable(action: &HttpAction, host: &str, port: u16) -> Result<String, String> {
    let resolved = (host, port)
        .to_socket_addrs()
        .map_err(|_| "Connector hostname lookup failed")?
        .map(|addr| addr.ip())
        .collect::<Vec<_>>();
    let allowed = |ip: IpAddr| {
        if action.url.scheme() == "http" {
            action.own_server && own_network(ip)
        } else {
            action.own_server && own_network(ip) || public_host(ip)
        }
    };
    if resolved.is_empty() || !resolved.iter().copied().all(allowed) {
        return Err(if action.own_server {
            "Use HTTPS for a server outside your own network".into()
        } else {
            "The connector must resolve to a public HTTPS endpoint".into()
        });
    }
    Ok(match resolved[0] {
        IpAddr::V4(v) => v.to_string(),
        IpAddr::V6(v) => format!("[{v}]"),
    })
}
#[cfg(test)]
pub(super) fn can_reach(action: &HttpAction) -> bool {
    let host = action.url.host_str().unwrap_or_default();
    reachable(
        action,
        host,
        action.url.port_or_known_default().unwrap_or(0),
    )
    .is_ok()
}
pub const RESULT_LIMIT: u64 = 256 * 1024 * 1024;
pub fn download(
    action: &HttpAction,
    bearer: Option<&str>,
    out: std::fs::File,
) -> Result<(), String> {
    let config = request_config(action, bearer)?;
    let host = action
        .url
        .host_str()
        .ok_or("Missing result host")?
        .trim_matches(['[', ']']);
    let port = action
        .url
        .port_or_known_default()
        .ok_or("Missing result port")?;
    let addr = reachable(action, host, port)?;
    let mut cmd = Command::new("/usr/bin/curl");
    cmd.args([
        "--disable",
        "--globoff",
        "--noproxy",
        "*",
        "--proto",
        protocols(action),
        "--connect-timeout",
        "5",
        "--max-time",
        "120",
        "--max-filesize",
        &RESULT_LIMIT.to_string(),
        "--silent",
        "--fail",
        "--url",
        action.url.as_str(),
        "--write-out",
        "%{stderr}%{response_code}",
        "--config",
        "-",
    ]);
    if host.parse::<IpAddr>().is_err() {
        cmd.args(["--resolve", &format!("{host}:{port}:{addr}")]);
    }
    let mut child = crate::process_guard::ChildGuard::new(
        cmd.process_group(0)
            .stdin(Stdio::piped())
            .stdout(out)
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?,
    );
    let supplied = child
        .stdin
        .take()
        .ok_or("Missing download input")?
        .write_all(config.as_bytes());
    let mut code = String::new();
    if let Some(mut stderr) = child.stderr.take() {
        let _ = stderr.by_ref().take(64).read_to_string(&mut code);
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let _ = child.disarm();
    if supplied.is_err() || !status.success() || !code.starts_with('2') {
        return Err("The generation result download failed".into());
    }
    Ok(())
}
pub fn send_http(action: &HttpAction, bearer: Option<&str>) -> Result<Value, String> {
    send_authenticated(action, bearer, &[])
}
pub(super) fn request_config(
    action: &HttpAction,
    bearer: Option<&str>,
) -> Result<zeroize::Zeroizing<String>, String> {
    let mut config = zeroize::Zeroizing::new(String::new());
    if let Some(token) = bearer {
        if token.is_empty()
            || token.len() > 16384
            || !token.bytes().all(|b| {
                b.is_ascii_alphanumeric()
                    || matches!(b, b'+' | b'/' | b'=' | b'-' | b'_' | b'.' | b'~')
            })
        {
            return Err("Invalid bearer credential format".into());
        }
        config.push_str("header = \"");
        match &action.auth {
            Auth::Bearer => config.push_str("Authorization: Bearer "),
            Auth::Basic => config.push_str("Authorization: Basic "),
            Auth::Header { header } => {
                config.push_str(header);
                config.push_str(": ");
            }
        }
        config.push_str(token);
        config.push_str("\"\n");
    }
    if let Some(body) = &action.body {
        let json = serde_json::to_string(body).map_err(|e| e.to_string())?;
        config.push_str("data-binary = \"");
        for c in json.chars() {
            if c == '\\' || c == '\"' {
                config.push('\\');
            }
            config.push(c);
        }
        config.push_str("\"\n");
    }
    Ok(config)
}
pub fn send_authenticated(
    action: &HttpAction,
    bearer: Option<&str>,
    sensitive: &[&str],
) -> Result<Value, String> {
    let config = request_config(action, bearer)?;
    let host = action
        .url
        .host_str()
        .ok_or("Missing connector host")?
        .trim_matches(['[', ']']);
    if cfg!(test) || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        let loopback = matches!(host, "localhost" | "127.0.0.1" | "::1");
        if !loopback {
            return Err("External HTTP requests are blocked in test/isolated profiles.".into());
        }
    }
    let port = action
        .url
        .port_or_known_default()
        .ok_or("Missing HTTPS port")?;
    let addr = reachable(action, host, port)?;
    let mut cmd = Command::new("/usr/bin/curl");
    cmd.args([
        "--disable",
        "--globoff",
        "--proto",
        protocols(action),
        "--noproxy",
        "*",
        "--silent",
        "--connect-timeout",
        "5",
        "--max-time",
        "20",
        "--max-filesize",
        "1000000",
        "--header",
        "Accept: application/json",
        "--request",
        action.method,
    ]);
    if host.parse::<IpAddr>().is_err() {
        cmd.args(["--resolve", &format!("{host}:{port}:{addr}")]);
    }
    cmd.args([
        "--write-out",
        "\n%{response_code}",
        "--url",
        action.url.as_str(),
    ]);
    if action.body.is_some() {
        cmd.args(["--header", "Content-Type: application/json"]);
    }
    for (name, value) in &action.headers {
        cmd.args(["--header", &format!("{name}: {value}")]);
    }
    if let Some(etag) = &action.etag {
        cmd.args(["--header", &format!("If-Match: {etag}")]);
    }
    cmd.args(["--config", "-"]).process_group(0);
    let mut child = crate::process_guard::ChildGuard::new(
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?,
    );
    let mut stdin = child.stdin.take().ok_or("Connector input unavailable")?;
    if stdin.write_all(config.as_bytes()).is_err() {
        drop(stdin);
        return Err("Could not send request data".into());
    }
    drop(stdin);
    let mut bytes = Vec::new();
    let mut stdout = child.stdout.take().ok_or("Connector output unavailable")?;
    let read = stdout.by_ref().take(1_000_011).read_to_end(&mut bytes);
    drop(stdout);
    if read.is_err() || bytes.len() > 1_000_010 {
        return Err(unconfirmed(
            "Connector response exceeded the size limit or could not be read.",
        ));
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let _ = child.disarm();
    if !status.success() {
        return Err(match status.code() {
            Some(5 | 6 | 7 | 35 | 60) => "Could not connect to the service".into(),
            _ => unconfirmed("Connector request failed or exceeded its deadline."),
        });
    }
    let response = std::str::from_utf8(&bytes).map_err(|_| "Expected a JSON response")?;
    let (body, code) = response.rsplit_once('\n').ok_or("Missing HTTP status")?;
    if !code.starts_with('2') {
        let reason = match code {
            "401" | "403" => "Reconnect an account with the required permissions",
            "409" => "This resource already exists; check its current state",
            "412" => "The item changed. Fetch its current ETag before editing",
            "429" => "The service rate limit was reached",
            _ => "The service rejected the request",
        };
        let error = format!("{reason} (HTTP {code})");
        return Err(if code.starts_with('4') {
            error
        } else {
            unconfirmed(format!("{error}."))
        });
    }
    if body.trim().is_empty() {
        return Ok(Value::Null);
    }
    if let Some(token) = bearer {
        if body.contains(token) || sensitive.iter().any(|s| body.contains(s)) {
            return Err(unconfirmed(
                "The service echoed a credential; its response was discarded.",
            ));
        }
    }
    parse(&action.response, body).map_err(|error| unconfirmed(format!("{error}.")))
}
