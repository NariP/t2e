use sha2::{Digest, Sha256};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};
pub fn secret_path(root: &Path, org: &str) -> PathBuf {
    root.join(format!("github-{:x}", Sha256::digest(org.as_bytes())))
}
pub fn read_secret(root: &Path, org: &str) -> Result<String, String> {
    let path = secret_path(root, org);
    let meta =
        fs::symlink_metadata(&path).map_err(|_| "Connect a GitHub account on this worker")?;
    if !meta.is_file() || meta.permissions().mode() & 0o077 != 0 || meta.len() > 4096 {
        return Err("Invalid worker credential permissions".into());
    }
    let raw = fs::read_to_string(path).map_err(|_| "Could not read worker credential")?;
    let token = raw.trim();
    if token.is_empty()
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
    {
        return Err("Invalid worker credential".into());
    }
    Ok(token.to_owned())
}
pub fn github_account(
    root: &Path,
    organization: &str,
    send: impl FnOnce(&str) -> Result<serde_json::Value, String>,
) -> Result<String, String> {
    let reply = send(&read_secret(root, organization)?)?;
    reply["login"]
        .as_str()
        .filter(|v| !v.is_empty() && v.len() <= 128)
        .map(str::to_owned)
        .ok_or("GitHub account name missing".into())
}
