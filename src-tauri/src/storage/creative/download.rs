use super::{err, Download, ProfileRoot, Result};
use std::{
    fs::File,
    io::{Read, Seek, Write},
    net::{IpAddr, ToSocketAddrs},
    process::{Command, Stdio},
};
use url::Url;
pub(super) const MAX: u64 = 256 * 1024 * 1024;
pub(super) fn fetch(root: &ProfileRoot, wanted: &Download) -> Result<File> {
    match &wanted.server {
        Some(server) => {
            let file = tempfile::tempfile().map_err(err)?;
            let out = file.try_clone().map_err(err)?;
            crate::artifacts::fetch_result(root, server, &wanted.url, out)?;
            Ok(file)
        }
        None => fetch_public(&wanted.url),
    }
}
fn fetch_public(location: &str) -> Result<File> {
    let url = Url::parse(location).map_err(|_| "Invalid generation result URL")?;
    if url.scheme() != "https"
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || location.len() > 16_384
        || location.contains(['"', '\\'])
        || location.chars().any(char::is_control)
    {
        return Err("Generation results require a public HTTPS URL".into());
    }
    let host = url.host_str().ok_or("Missing result host")?;
    let ips: Vec<_> = (host, 443)
        .to_socket_addrs()
        .map_err(|_| "Could not resolve the result service")?
        .map(|addr| addr.ip())
        .collect();
    if ips.is_empty() || !ips.iter().copied().all(crate::artifacts::public_host) {
        return Err("Results must come from a public download service".into());
    }
    let ip = match ips[0] {
        IpAddr::V4(n) => n.to_string(),
        IpAddr::V6(n) => format!("[{n}]"),
    };
    let f = tempfile::tempfile().map_err(err)?;
    let mut cmd = Command::new("/usr/bin/curl");
    cmd.args([
        "--disable",
        "--globoff",
        "--noproxy",
        "*",
        "--proto",
        "=https",
        "--connect-timeout",
        "5",
        "--max-time",
        "120",
        "--max-filesize",
        &MAX.to_string(),
        "--silent",
        "--fail",
        "--config",
        "-",
    ]);
    if host.parse::<IpAddr>().is_err() {
        cmd.args(["--resolve", &format!("{host}:443:{ip}")]);
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(f.try_clone().map_err(err)?)
        .stderr(Stdio::null())
        .spawn()
        .map_err(err)?;
    let supplied = child
        .stdin
        .take()
        .ok_or("Missing download input")?
        .write_all(format!("url = \"{}\"\n", url.as_str()).as_bytes());
    if supplied.is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Could not start result download".into());
    }
    if !child.wait().map_err(err)?.success() {
        return Err("The generation result download failed".into());
    }
    Ok(f)
}
pub(super) fn extension(file: &mut File, kind: &str) -> Result<&'static str> {
    let size = file.metadata().map_err(err)?.len();
    if size == 0 || size > MAX {
        return Err("Unexpected generation output size".into());
    }
    file.rewind().map_err(err)?;
    let mut data = vec![];
    file.take(32).read_to_end(&mut data).map_err(err)?;
    file.rewind().map_err(err)?;
    let result = match kind {
        "image" if data.starts_with(b"\x89PNG\r\n\x1a\n") => Some("png"),
        "image" if data.starts_with(&[255, 216, 255]) => Some("jpg"),
        "image" if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") => Some("webp"),
        "video" if data.get(4..8) == Some(b"ftyp") => Some("mp4"),
        "video" if data.starts_with(&[26, 69, 223, 163]) => Some("webm"),
        "audio" if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WAVE") => Some("wav"),
        "audio"
            if data.starts_with(b"ID3")
                || data.first() == Some(&255) && data.get(1).is_some_and(|c| *c & 0xe0 == 0xe0) =>
        {
            Some("mp3")
        }
        "audio" if data.get(4..8) == Some(b"ftyp") => Some("m4a"),
        "audio" if data.starts_with(b"fLaC") => Some("flac"),
        _ => None,
    };
    result.ok_or_else(|| "The result does not match the requested media format".into())
}
