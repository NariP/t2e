use rustix::fs::{renameat_with, RenameFlags, CWD};
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{fs, path::Path, process::Command};
use t2e::profile::ProfileRoot;
use tauri_plugin_updater::{target, RemoteRelease, RemoteReleaseInner};

const APP: &str = "UpdateFixture.app";
const ARCHIVE: &str = "UpdateFixture.app.tar.gz";

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Deserialize)]
struct BundleInfo {
    #[serde(rename = "CFBundleIdentifier")]
    identifier: String,
    #[serde(rename = "CFBundleShortVersionString")]
    version: Version,
}

fn bundle_version(bundle: &Path) -> Result<Version, String> {
    let info: BundleInfo = plist::from_file(bundle.join("Contents/Info.plist")).map_err(error)?;
    if info.identifier != "invalid.test.t2e-update" {
        return Err("Unexpected fixture app".into());
    }
    Ok(info.version)
}

struct Offer {
    version: Version,
    digest: String,
}

fn available(root: &Path) -> Result<Option<Offer>, String> {
    if !root.join("update-fixture").is_file() {
        return Ok(None);
    }
    let bytes = fs::read(root.join("feed/latest.json")).map_err(error)?;
    let release: RemoteRelease = serde_json::from_slice(&bytes).map_err(error)?;
    let RemoteReleaseInner::Static { mut platforms } = release.data else {
        return Err("Expected a static Tauri update feed".into());
    };
    let platform = target().ok_or("Unsupported fixture platform")?;
    let artifact = platforms
        .remove(&platform)
        .ok_or("Missing fixture platform")?;
    if artifact.url.as_str() != format!("https://updates.example.invalid/{ARCHIVE}") {
        return Err("Unexpected fixture URL".into());
    }
    let current = bundle_version(&root.join("installed").join(APP))?;
    Ok(release
        .version
        .cmp_precedence(&current)
        .is_gt()
        .then_some(Offer {
            version: release.version,
            digest: artifact.signature,
        }))
}

fn run(command: &mut Command) -> Result<(), String> {
    let output = command.output().map_err(error)?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn release_status(root: tauri::State<ProfileRoot>) -> Result<Option<String>, String> {
    Ok(available(&root.0)?.map(|offer| offer.version.to_string()))
}

#[tauri::command(async)]
pub fn release_install(root: tauri::State<ProfileRoot>, version: String) -> Result<(), String> {
    let root = &root.0;
    let offer = available(root)?
        .filter(|offer| offer.version.to_string() == version)
        .ok_or("The available version changed. Check again.")?;
    let bytes = fs::read(root.join(ARCHIVE)).map_err(error)?;
    if format!("{:x}", Sha256::digest(&bytes)) != offer.digest {
        return Err("Update archive digest mismatch".into());
    }
    let staging = tempfile::tempdir_in(root).map_err(error)?;
    let verified = staging.path().join(ARCHIVE);
    fs::write(&verified, bytes).map_err(error)?;
    run(Command::new("/usr/bin/tar")
        .arg("-xzf")
        .arg(verified)
        .arg("-C")
        .arg(staging.path()))?;
    let bundle = staging.path().join(APP);
    run(Command::new("/usr/bin/codesign")
        .args(["--verify", "--strict"])
        .arg(&bundle))?;
    if bundle_version(&bundle)? != offer.version {
        return Err("Unexpected fixture version".into());
    }
    let current = root.join("installed").join(APP);
    renameat_with(CWD, &bundle, CWD, &current, RenameFlags::EXCHANGE).map_err(error)?;
    fs::write(root.join("apply-receipt"), version).map_err(error)
}
