use crate::process_guard::ChildGuard;
use serde_json::Value;
use std::{
    ffi::{OsStr, OsString},
    io::Read,
    os::unix::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, Instant},
};

type Result<T> = std::result::Result<T, String>;
const PORTS: std::ops::RangeInclusive<u16> = 8443..=8463;
fn configs(v: &Value) -> impl Iterator<Item = &Value> {
    std::iter::once(v).chain(
        v.get("Foreground")
            .and_then(Value::as_object)
            .into_iter()
            .flat_map(|m| m.values()),
    )
}
fn public(config: &Value, key: &str) -> bool {
    configs(config).any(|c| c["AllowFunnel"][key] == true)
}
fn free(config: &Value, dns: &str, port: u16) -> bool {
    let key = format!("{dns}:{port}");
    configs(config).all(|c| {
        c["TCP"][port.to_string()].is_null()
            && c["Web"][&key].is_null()
            && c["AllowFunnel"][&key] != true
    })
}
fn https_only(config: &Value, port: u16) -> bool {
    configs(config).all(|c| {
        let tcp = &c["TCP"][port.to_string()];
        tcp.is_null() || (tcp["HTTPS"] == true && tcp["TCPForward"].is_null())
    })
}
fn ours(config: &Value, dns: &str, port: u16, targets: &[&str]) -> bool {
    let key = format!("{dns}:{port}");
    https_only(config, port) && targets.iter().any(|t| private_route(config, &key, t))
}
fn vacant(config: &Value, key: &str, port: u16) -> bool {
    !public(config, key)
        && https_only(config, port)
        && configs(config).all(|c| c["Web"][key].is_null())
}
pub fn choose_port(
    config: &Value,
    dns: &str,
    preferred: Option<u16>,
    targets: &[&str],
) -> Result<u16> {
    if !config.is_null() && !config.is_object() {
        return Err("Unrecognized Tailscale Serve configuration".into());
    }
    if let Some(port) = preferred.filter(|p| PORTS.contains(p)) {
        let key = format!("{dns}:{port}");
        if !public(config, &key) && (free(config, dns, port) || ours(config, dns, port, targets)) {
            return Ok(port);
        }
    }
    PORTS
        .clone()
        .find(|p| free(config, dns, *p))
        .ok_or("No free private Tailscale Serve port".into())
}
pub fn private_route(config: &Value, key: &str, target: &str) -> bool {
    if public(config, key) {
        return false;
    }
    let mut handlers = configs(config).filter_map(|c| c["Web"][key]["Handlers"].as_object());
    handlers
        .next()
        .is_some_and(|h| h.len() == 1 && h.get("/").is_some_and(|v| v["Proxy"] == target))
        && handlers.next().is_none()
}
pub fn cli() -> &'static OsStr {
    let app = Path::new("/Applications/Tailscale.app/Contents/MacOS/Tailscale");
    if app.is_file() {
        app.as_os_str()
    } else {
        OsStr::new("tailscale")
    }
}
fn run(binary: &OsStr, args: &[&str], limit: Duration) -> Result<Vec<u8>> {
    let mut child = ChildGuard::new(
        Command::new(binary)
            .args(args)
            .env("TAILSCALE_BE_CLI", "1")
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Install and sign in to Tailscale on this Mac".to_owned())?,
    );
    let stdout = child.stdout.take().ok_or("Tailscale output unavailable")?;
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout
            .take(2 * 1024 * 1024)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
            .map_err(|e| e.to_string())
    });
    let deadline = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(exit)) if exit.success() => {
                let _ = child.disarm();
                return reader.join().map_err(|_| "Tailscale output interrupted")?;
            }
            Ok(Some(_)) => {
                let _ = child.disarm();
                return Err("Tailscale command failed; check the local Tailscale app".into());
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(40)),
            _ => return Err("Timed out waiting for Tailscale".into()),
        }
    }
}
pub(super) fn status(binary: &OsStr, args: &[&str]) -> Result<Value> {
    let bytes = run(binary, args, Duration::from_secs(4))?;
    serde_json::from_slice(&bytes).map_err(|_| "Invalid Tailscale status".to_owned())
}
fn dns_name(binary: &OsStr) -> Result<String> {
    let state = status(binary, &["status", "--json"])?;
    let name = state["Self"]["DNSName"]
        .as_str()
        .unwrap_or_default()
        .trim_end_matches('.');
    if state["BackendState"] != "Running"
        || !name.ends_with(".ts.net")
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    {
        return Err("Connect to a tailnet with MagicDNS enabled".into());
    }
    Ok(name.to_owned())
}
struct Route {
    binary: OsString,
    dns: String,
    external: u16,
    target: String,
}
impl Route {
    fn key(&self) -> String {
        format!("{}:{}", self.dns, self.external)
    }
    fn config(&self) -> Result<Value> {
        status(&self.binary, &["serve", "status", "--json"])
    }
    fn register(&self) -> Result<()> {
        let https = format!("--https={}", self.external);
        run(
            &self.binary,
            &[self.service(), "--bg", &https, &self.target],
            Duration::from_secs(10),
        )
        .map_err(|_| "Tailscale Serve failed. Check HTTPS and Serve access in Tailscale.")?;
        for _ in 0..12 {
            if self.owned(&self.config()?)? {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(150));
        }
        Err("Private Tailscale Serve route could not be verified".into())
    }
}
pub struct Proxy {
    pub origin: String,
    pub external: Option<u16>,
    route: Option<Route>,
    fault: Mutex<Option<String>>,
    closed: AtomicBool,
    op: Mutex<()>,
}
impl Proxy {
    pub fn loopback(port: u16) -> Self {
        Self::new(format!("http://127.0.0.1:{port}"), None)
    }
    fn new(origin: String, route: Option<Route>) -> Self {
        Self {
            origin,
            external: route.as_ref().map(|r| r.external),
            route,
            fault: Mutex::new(None),
            closed: AtomicBool::new(false),
            op: Mutex::new(()),
        }
    }
    pub(super) fn with_cli(
        binary: &OsStr,
        local: u16,
        previous: (Option<u16>, Option<u16>),
    ) -> Result<Self> {
        let dns = dns_name(binary)?;
        let target = format!("http://127.0.0.1:{local}");
        let old = previous.0.map(|p| format!("http://127.0.0.1:{p}"));
        let targets: Vec<&str> = std::iter::once(target.as_str())
            .chain(old.as_deref())
            .collect();
        let config = status(binary, &["serve", "status", "--json"])?;
        let external = choose_port(&config, &dns, previous.1, &targets)?;
        let route = Route {
            binary: binary.to_owned(),
            dns,
            external,
            target,
        };
        if !private_route(&config, &route.key(), &route.target) {
            route.register()?;
        }
        Ok(Self::new(format!("https://{}", route.key()), Some(route)))
    }
    pub fn fault(&self) -> Option<String> {
        self.fault.lock().ok().and_then(|f| f.clone())
    }
    pub fn ensure(&self) -> Result<bool> {
        let Some(route) = &self.route else {
            return Ok(false);
        };
        let _op = self.op.lock().map_err(|_| "Remote route unavailable")?;
        if self.closed.load(Ordering::SeqCst) {
            return Ok(false);
        }
        let result = (|| {
            let config = route.config()?;
            if route.owned(&config)? {
                return Ok(false);
            }
            if route.external != 443 && !vacant(&config, &route.key(), route.external) {
                return Err("The private Tailscale port is now used by another route".to_owned());
            }
            if dns_name(&route.binary)? != route.dns && route.external == 443 {
                return Err(FUNNEL_ERROR.into());
            }
            route.register().map(|_| true)
        })();
        if let Ok(mut fault) = self.fault.lock() {
            *fault = result.as_ref().err().cloned();
        }
        result
    }
    pub fn close(&self) -> Result<()> {
        let Some(route) = &self.route else {
            return Ok(());
        };
        let _op = self.op.lock().map_err(|_| "Remote route unavailable")?;
        self.closed.store(true, Ordering::SeqCst);
        if !route.owned(&route.config()?).unwrap_or(false) {
            return Ok(());
        }
        let https = format!("--https={}", route.external);
        run(
            &route.binary,
            &[route.service(), &https, "off"],
            Duration::from_secs(10),
        )
        .map(|_| ())
    }
}

pub(super) fn funnel_owned(config: &Value, dns: &str, target: &str) -> Result<bool> {
    let key = format!("{dns}:443");
    let conflict = "Port 443 on Tailscale is already used by another service.";
    let mut occupied = false;
    for c in configs(config) {
        if !c.is_object() && !c.is_null() {
            return Err(conflict.into());
        }
        for section in ["Web", "AllowFunnel"] {
            if let Some(entries) = c[section].as_object() {
                if entries.keys().any(|k| k.ends_with(":443") && k != &key) {
                    return Err(conflict.into());
                }
            } else if !c[section].is_null() {
                return Err(conflict.into());
            }
        }
        if !c["TCP"].is_null() && !c["TCP"].is_object() {
            return Err(conflict.into());
        }
        if !c["Web"][&key].is_null() || !c["TCP"]["443"].is_null() || c["AllowFunnel"][&key] == true
        {
            let matches = c["Web"][&key]["Handlers"]
                .as_object()
                .is_some_and(|h| h.len() == 1 && h.get("/").is_some_and(|v| v["Proxy"] == target));
            if occupied || !https_only(c, 443) || c["AllowFunnel"][&key] != true || !matches {
                return Err(conflict.into());
            }
            occupied = true;
        }
    }
    Ok(occupied)
}

const FUNNEL_ERROR: &str =
    "Tailscale Funnel failed. Turn on Funnel in your Tailscale settings and try again.";
impl Route {
    fn service(&self) -> &'static str {
        if self.external == 443 {
            "funnel"
        } else {
            "serve"
        }
    }
    fn owned(&self, config: &Value) -> Result<bool> {
        if self.external == 443 {
            funnel_owned(config, &self.dns, &self.target)
        } else {
            Ok(private_route(config, &self.key(), &self.target))
        }
    }
}

impl Proxy {
    pub(super) fn funnel(binary: &OsStr, local: u16) -> Result<Self> {
        let route = Route {
            binary: binary.into(),
            dns: dns_name(binary).map_err(|_| FUNNEL_ERROR)?,
            external: 443,
            target: format!("http://127.0.0.1:{local}"),
        };
        if !route.owned(&route.config().map_err(|_| FUNNEL_ERROR)?)? {
            route.register().map_err(|_| FUNNEL_ERROR)?;
        }
        Ok(Self::new(format!("https://{}", route.dns), Some(route)))
    }
}
