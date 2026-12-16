use super::manifest::{Bundle, Manifest};
use serde::{de::DeserializeOwned, Serialize};
use std::{
    collections::BTreeMap,
    net::{IpAddr, ToSocketAddrs},
    path::Path,
    process::Command,
};
use url::Url;

#[derive(Serialize)]
pub struct InstallPreview {
    pub origin: String,
    pub commit: Option<String>,
    pub bundle: Bundle,
}

pub fn remote(raw: &str) -> Result<String, String> {
    let url = Url::parse(raw).map_err(|_| "Invalid Git URL")?;
    if raw.len() > 1024
        || url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() == "/"
    {
        return Err("Enter the HTTPS URL of a Git repository without credentials".into());
    }
    Ok(url.to_string())
}

fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let _slot = crate::git_pool::acquire();
    let out = Command::new("/usr/bin/git")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env_remove("GIT_CONFIG_PARAMETERS")
        .env_remove("GIT_CONFIG_COUNT")
        .env_remove("GIT_ASKPASS")
        .env_remove("SSH_ASKPASS")
        .env_remove("ALL_PROXY")
        .env_remove("all_proxy")
        .env_remove("https_proxy")
        .env_remove("HTTPS_PROXY")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .arg("-C")
        .arg(dir)
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "http.proxy=",
            "-c",
            "credential.helper=osxkeychain",
            "-c",
            "http.lowSpeedLimit=1024",
            "-c",
            "http.lowSpeedTime=20",
            "-c",
            "http.followRedirects=false",
            "-c",
            "protocol.allow=never",
            "-c",
            "protocol.https.allow=always",
            "-c",
            "fetch.recurseSubmodules=false",
        ])
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("Git could not read this revision. Check the repository URL, access and package entry files.".into());
    }
    Ok(out.stdout)
}
fn git_text(dir: &Path, args: &[&str]) -> Result<String, String> {
    String::from_utf8(git(dir, args)?).map_err(|_| "Invalid Git response".into())
}

fn document<T: DeserializeOwned>(
    repo: &Path,
    commit: &str,
    path: &str,
    remaining: &mut usize,
) -> Result<T, String> {
    let tree = git_text(repo, &["ls-tree", commit, "--", path])?;
    let (metadata, found) = tree
        .trim_end()
        .split_once('\t')
        .ok_or_else(|| format!("Missing package entry: {path}"))?;
    let fields: Vec<_> = metadata.split_whitespace().collect();
    if found != path
        || fields.len() != 3
        || !matches!(fields[0], "100644" | "100755")
        || fields[1] != "blob"
    {
        return Err(format!("Expected a regular file: {path}"));
    }
    let oid = fields[2];
    let size: usize = git_text(repo, &["cat-file", "-s", oid])?
        .trim()
        .parse()
        .map_err(|_| "Invalid Git object size")?;
    *remaining = remaining
        .checked_sub(size)
        .ok_or("The package exceeds 1 MB")?;
    serde_json::from_slice(&git(repo, &["cat-file", "blob", oid])?)
        .map_err(|e| format!("{path}: {e}"))
}
pub fn validate_subpath(raw: &str) -> Result<String, String> {
    if raw.len() > 256
        || raw.split('/').any(|part| {
            matches!(part, "" | "." | "..")
                || !part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        })
    {
        return Err("Invalid package subpath.".into());
    }
    Ok(raw.to_owned())
}
pub fn at_commit(repo: &Path, commit: &str) -> Result<Bundle, String> {
    at_commit_at(repo, commit, None)
}
pub fn at_commit_at(repo: &Path, commit: &str, subpath: Option<&str>) -> Result<Bundle, String> {
    if !matches!(commit.len(), 40 | 64) || !commit.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Expected a Git commit ID".into());
    }
    let prefix = subpath
        .map(validate_subpath)
        .transpose()?
        .map(|path| format!("{path}/"))
        .unwrap_or_default();
    let mut remaining = 1_000_000;
    let manifest: Manifest = document(
        repo,
        commit,
        &format!("{prefix}artifact.json"),
        &mut remaining,
    )?;
    manifest.validate()?;
    let mut files = BTreeMap::new();
    for path in manifest.references() {
        if !files.contains_key(path) {
            files.insert(
                path.to_owned(),
                document(repo, commit, &format!("{prefix}{path}"), &mut remaining)?,
            );
        }
    }
    let bundle = Bundle { manifest, files };
    bundle.validate()?;
    Ok(bundle)
}
pub fn preview(raw: &str) -> Result<InstallPreview, String> {
    preview_ref(raw, None)
}
pub fn preview_ref(raw: &str, revision: Option<&str>) -> Result<InstallPreview, String> {
    preview_ref_at(raw, revision, None)
}
pub fn preview_ref_at(
    raw: &str,
    revision: Option<&str>,
    subpath: Option<&str>,
) -> Result<InstallPreview, String> {
    if let Some(path) = subpath {
        validate_subpath(path)?;
    }
    if revision
        .is_some_and(|s| !matches!(s.len(), 40 | 64) || !s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("Invalid release commit.".into());
    }
    let url = remote(raw)?;
    let parsed = Url::parse(&url).map_err(|_| "Invalid repository address")?;
    let host = parsed
        .host_str()
        .ok_or("Missing repository host")?
        .trim_matches(['[', ']']);
    let port = parsed.port_or_known_default().ok_or("Missing HTTPS port")?;
    let ips = (host, port)
        .to_socket_addrs()
        .map_err(|_| "Repository hostname lookup failed")?
        .map(|a| a.ip())
        .collect::<Vec<_>>();
    if ips.is_empty() || ips.iter().any(|ip| !super::execution::public_host(*ip)) {
        return Err("Use a public HTTPS repository endpoint.".into());
    }
    let addr = match ips[0] {
        IpAddr::V4(v) => v.to_string(),
        IpAddr::V6(v) => format!("[{v}]"),
    };
    let pinned = format!("http.curloptResolve={host}:{port}:{addr}");
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    git(folder.path(), &["init", "--bare", "--template=", "."])?;
    git(
        folder.path(),
        &[
            "-c",
            &pinned,
            "fetch",
            "--depth=1",
            "--no-tags",
            "--no-recurse-submodules",
            "--",
            &url,
            revision.unwrap_or("HEAD"),
        ],
    )?;
    let commit = git_text(
        folder.path(),
        &["rev-parse", "--verify", "FETCH_HEAD^{commit}"],
    )?
    .trim()
    .to_owned();
    let bundle = at_commit_at(folder.path(), &commit, subpath)?;
    Ok(InstallPreview {
        origin: format!("git:{url}"),
        bundle,
        commit: Some(commit),
    })
}
