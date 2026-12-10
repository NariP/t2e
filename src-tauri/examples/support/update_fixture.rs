use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use t2e::{
    profile::ProfileRoot,
    storage::release::{self, Delivery, Release},
};
struct Fixture<'a>(&'a Path);
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn version(dir: &Path) -> Result<String, String> {
    let plist = dir.join("UpdateFixture.app/Contents/Info.plist");
    let result = Command::new("/usr/libexec/PlistBuddy")
        .args(["-c", "Print :CFBundleShortVersionString"])
        .arg(plist)
        .output()
        .map_err(error)?;
    if !result.status.success() {
        return Err("Missing test app version".into());
    }
    Ok(String::from_utf8_lossy(&result.stdout).trim().into())
}
fn command(bin: &str, args: &[&Path]) -> Result<(), String> {
    let status = Command::new(bin).args(args).output().map_err(error)?;
    if !status.status.success() {
        return Err(format!("Fixture command failed: {bin}"));
    }
    Ok(())
}
impl Delivery for Fixture<'_> {
    type Package = PathBuf;
    fn verified_manifest(&mut self) -> Result<Release, String> {
        t2e::storage::verify_manifest(
            &self.0.join("test-public.pem"),
            &self.0.join("feed/release.json.sig"),
            &self.0.join("feed/release.json"),
        )
    }
    fn verify_package(&mut self, offer: &Release) -> Result<PathBuf, String> {
        if offer.url != "https://updates.example.invalid/t2e.pkg" {
            return Err("Unexpected fixture host".into());
        }
        let pkg = self.0.join("t2e.pkg");
        t2e::storage::verify_digest(&pkg, &offer.sha256)?;
        Ok(pkg)
    }
    fn start(&mut self, pkg: PathBuf) -> Result<(), String> {
        let staging = tempfile::tempdir_in(self.0).map_err(error)?;
        let expanded = staging.path().join("extracted");
        command(
            "/usr/sbin/pkgutil",
            &[Path::new("--expand-full"), &pkg, &expanded],
        )?;
        let payload = expanded.join("Payload");
        let bundle = payload.join("UpdateFixture.app");
        command(
            "/usr/bin/codesign",
            &[Path::new("--verify"), Path::new("--strict"), &bundle],
        )?;
        let next = version(&payload)?;
        if next != "0.2.0" {
            return Err("Unexpected fixture version".into());
        }
        let current = self.0.join("installed/UpdateFixture.app");
        let previous = staging.path().join("previous.app");
        fs::rename(&current, &previous).map_err(error)?;
        if let Err(e) = fs::rename(bundle, &current) {
            fs::rename(previous, current).map_err(error)?;
            return Err(error(e));
        }
        fs::write(self.0.join("apply-receipt"), next).map_err(error)
    }
}
#[tauri::command(async)]
pub fn release_status(root: tauri::State<ProfileRoot>) -> Result<Option<String>, String> {
    if !root.0.join("update-fixture").is_file() {
        return Ok(None);
    }
    release::available(&mut Fixture(&root.0), &version(&root.0.join("installed"))?)
}
#[tauri::command(async)]
pub fn release_install(root: tauri::State<ProfileRoot>, version: String) -> Result<(), String> {
    if !root.0.join("update-fixture").is_file() {
        return Err("No synthetic update fixture".into());
    }
    let current = self::version(&root.0.join("installed"))?;
    release::install(&mut Fixture(&root.0), &current, &version)
}
