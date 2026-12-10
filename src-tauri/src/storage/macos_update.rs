use super::release::{secure_url, Delivery, Release};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tempfile::TempDir;
pub struct MacDistribution {
    feed: String,
    key: String,
    stage: TempDir,
}
type Result<T> = std::result::Result<T, String>;
fn run(program: &str, args: &[&str]) -> Result<()> {
    let status = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!(
            "{} failed ({status})",
            Path::new(program)
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
        ));
    }
    Ok(())
}
fn path_text(path: &Path) -> Result<&str> {
    path.to_str().ok_or_else(|| "Unsupported file path".into())
}
fn fetch(url: &str, dest: &Path, max_size: &str) -> Result<()> {
    if !secure_url(url) {
        return Err("Updates require HTTPS".into());
    }
    run(
        "/usr/bin/curl",
        &[
            "-q",
            "--fail",
            "--silent",
            "--show-error",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--location",
            "--max-redirs",
            "4",
            "--connect-timeout",
            "10",
            "--max-time",
            "120",
            "--max-filesize",
            max_size,
            "--output",
            path_text(dest)?,
            "--",
            url,
        ],
    )
}
impl MacDistribution {
    pub fn configured() -> Result<Option<Self>> {
        match (
            option_env!("T2E_UPDATE_FEED"),
            option_env!("T2E_UPDATE_PUBLIC_KEY"),
        ) {
            (None, None) => Ok(None),
            (Some(feed), Some(key))
                if secure_url(feed) && key.starts_with("-----BEGIN PUBLIC KEY-----") =>
            {
                Ok(Some(Self {
                    feed: feed.into(),
                    key: key.into(),
                    stage: tempfile::tempdir().map_err(|e| e.to_string())?,
                }))
            }
            _ => Err("The update channel is misconfigured".into()),
        }
    }
}
pub fn verify_manifest(pem: &Path, sig: &Path, data: &Path) -> Result<Release> {
    run(
        "/usr/bin/openssl",
        &[
            "dgst",
            "-sha256",
            "-verify",
            path_text(pem)?,
            "-signature",
            path_text(sig)?,
            path_text(data)?,
        ],
    )?;
    serde_json::from_reader(File::open(data).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}
pub fn verify_digest(pkg: &Path, expected: &str) -> Result<()> {
    let mut sha = Sha256::new();
    io::copy(&mut File::open(pkg).map_err(|e| e.to_string())?, &mut sha)
        .map_err(|e| e.to_string())?;
    if !format!("{:x}", sha.finalize()).eq_ignore_ascii_case(expected) {
        return Err("Update package digest mismatch".into());
    }
    Ok(())
}
impl Delivery for MacDistribution {
    type Package = PathBuf;
    fn verified_manifest(&mut self) -> Result<Release> {
        let data = self.stage.path().join("release.json");
        let sig = self.stage.path().join("release.sig");
        let pem = self.stage.path().join("release.pem");
        fetch(&self.feed, &data, "65536")?;
        fetch(&format!("{}.sig", self.feed), &sig, "16384")?;
        fs::write(&pem, &self.key).map_err(|e| e.to_string())?;
        verify_manifest(&pem, &sig, &data)
    }
    fn verify_package(&mut self, offer: &Release) -> Result<PathBuf> {
        let pkg = self.stage.path().join("t2e.pkg");
        fetch(&offer.url, &pkg, "1073741824")?;
        verify_digest(&pkg, &offer.sha256)?;
        run(
            "/usr/sbin/spctl",
            &["--assess", "--type", "install", path_text(&pkg)?],
        )?;
        Ok(pkg)
    }
    fn start(&mut self, pkg: PathBuf) -> Result<()> {
        run("/usr/bin/open", &["-a", "Installer", path_text(&pkg)?])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verifies_signed_feed_and_digest_rejects_tampering_before_install() {
        let root = tempfile::tempdir().unwrap();
        let path = |name: &str| root.path().join(name);
        let key = path("private.pem");
        let pem = path("public.pem");
        let sig = path("feed.sig");
        let data = path("feed");
        let pkg = path("test.pkg");
        let text = |p: &Path| p.to_str().unwrap().to_owned();
        run("/usr/bin/openssl", &["genrsa", "-out", &text(&key), "2048"]).unwrap();
        run(
            "/usr/bin/openssl",
            &["rsa", "-in", &text(&key), "-pubout", "-out", &text(&pem)],
        )
        .unwrap();
        fs::write(&pkg, b"test payload").unwrap();
        let expected = format!("{:x}", Sha256::digest(b"test payload"));
        let body = format!(
            r#"{{"product":"t2e","version":"0.2.0","url":"https://example.test/v0.2.0.pkg","sha256":"{expected}"}}"#
        );
        fs::write(&data, &body).unwrap();
        run(
            "/usr/bin/openssl",
            &[
                "dgst",
                "-sha256",
                "-sign",
                &text(&key),
                "-out",
                &text(&sig),
                &text(&data),
            ],
        )
        .unwrap();
        let release = verify_manifest(&pem, &sig, &data).unwrap();
        assert!(release.newer_than("0.1.0").unwrap());
        verify_digest(&pkg, &release.sha256).unwrap();
        fs::write(&pkg, b"changed").unwrap();
        assert!(verify_digest(&pkg, &release.sha256).is_err());
        fs::write(&data, body.replace("0.2.0", "0.3.0")).unwrap();
        assert!(verify_manifest(&pem, &sig, &data).is_err());
    }
}
