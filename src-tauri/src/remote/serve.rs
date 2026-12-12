use crate::process_guard::ChildGuard;
use serde_json::Value;
use std::{
    ffi::OsStr,
    io::Read,
    os::unix::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

type Result<T> = std::result::Result<T, String>;
fn configs(v: &Value) -> impl Iterator<Item = &Value> {
    std::iter::once(v).chain(
        v.get("Foreground")
            .and_then(Value::as_object)
            .into_iter()
            .flat_map(|m| m.values()),
    )
}
pub fn choose_port(config: &Value, dns: &str) -> Result<u16> {
    if !config.is_null() && !config.is_object() {
        return Err("Unrecognized Tailscale Serve configuration".into());
    }
    (8443..=8463u16)
        .find(|p| {
            let key = format!("{dns}:{p}");
            configs(config).all(|c| {
                c["TCP"][p.to_string()].is_null()
                    && c["Web"][&key].is_null()
                    && c["AllowFunnel"][&key] != true
            })
        })
        .ok_or("No free private Tailscale Serve port".into())
}
pub fn private_route(config: &Value, key: &str, target: &str) -> bool {
    if configs(config).any(|c| c["AllowFunnel"][key] == true) {
        return false;
    }
    let mut handlers = configs(config).filter_map(|c| c["Web"][key]["Handlers"].as_object());
    handlers
        .next()
        .is_some_and(|h| h.len() == 1 && h.get("/").is_some_and(|v| v["Proxy"] == target))
        && handlers.next().is_none()
}
fn cli() -> &'static OsStr {
    let app = Path::new("/Applications/Tailscale.app/Contents/MacOS/Tailscale");
    if app.is_file() {
        app.as_os_str()
    } else {
        OsStr::new("tailscale")
    }
}
fn status(binary: &OsStr, args: &[&str]) -> Result<Value> {
    let mut child = ChildGuard::new(
        Command::new(binary)
            .args(args)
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
            .map_err(|e| e.to_string())?;
        serde_json::from_slice::<Value>(&bytes).map_err(|_| "Invalid Tailscale status".to_owned())
    });
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        match child.try_wait() {
            Ok(Some(exit)) if exit.success() => {
                let _ = child.disarm();
                return reader.join().map_err(|_| "Tailscale status interrupted")?;
            }
            Ok(Some(_)) => {
                let _ = child.disarm();
                return Err("Tailscale status failed; check the local Tailscale app".into());
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(40)),
            _ => {
                return Err("Timed out reading Tailscale status".into());
            }
        }
    }
}
pub struct Proxy {
    pub origin: String,
    child: Option<ChildGuard>,
}
impl Proxy {
    pub fn active(&mut self) -> bool {
        self.child
            .as_mut()
            .is_none_or(|child| child.try_wait().is_ok_and(|s| s.is_none()))
    }
    pub fn loopback(port: u16) -> Self {
        Self {
            origin: format!("http://127.0.0.1:{port}"),
            child: None,
        }
    }
    pub fn open(port: u16) -> Result<Self> {
        Self::with_cli(cli(), port)
    }
    pub(super) fn with_cli(binary: &OsStr, port: u16) -> Result<Self> {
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
        let external = choose_port(&status(binary, &["serve", "status", "--json"])?, name)?;
        let key = format!("{name}:{external}");
        let target = format!("http://127.0.0.1:{port}");
        let child = ChildGuard::new(
            Command::new(binary)
                .args(["serve", &format!("--https={external}"), &target])
                .process_group(0)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|_| "Could not start Tailscale Serve".to_owned())?,
        );
        let mut proxy = Self {
            origin: format!("https://{key}"),
            child: Some(child),
        };
        for _ in 0..12 {
            if !proxy.active() {
                return Err(
                    "Tailscale Serve stopped. Check HTTPS and Serve access in Tailscale.".into(),
                );
            }
            if private_route(
                &status(binary, &["serve", "status", "--json"])?,
                &key,
                &target,
            ) {
                return Ok(proxy);
            }
            thread::sleep(Duration::from_millis(150));
        }
        Err("Private Tailscale Serve route could not be verified".into())
    }
}
