use super::{error, Result, INTERVAL};
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Write},
    path::Path,
    process::Command,
};
const LABEL: &str = "app.t2e.desktop.collector";
fn manifest(exe: &Path, label: &str) -> Result<Vec<u8>> {
    let path = exe
        .to_str()
        .filter(|_| exe.is_absolute())
        .ok_or("Invalid application path")?;
    let data = BTreeMap::from([
        ("Label", serde_json::json!(label)),
        (
            "ProgramArguments",
            serde_json::json!([path, "--collect-notifications"]),
        ),
        ("StartInterval", serde_json::json!(INTERVAL)),
        ("RunAtLoad", serde_json::json!(true)),
        ("ProcessType", serde_json::json!("Background")),
        ("LimitLoadToSessionType", serde_json::json!("Aqua")),
    ]);
    let mut output = vec![];
    plist::to_writer_xml(&mut output, &data).map_err(error)?;
    Ok(output)
}
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let dir = path.parent().ok_or("LaunchAgent directory is missing")?;
    let mut pending = tempfile::NamedTempFile::new_in(dir).map_err(error)?;
    pending.write_all(bytes).map_err(error)?;
    pending.as_file().sync_all().map_err(error)?;
    pending.persist(path).map_err(error)?;
    Ok(())
}
fn command(args: &[&str]) -> Result<bool> {
    let output = Command::new("/bin/launchctl")
        .args(args)
        .output()
        .map_err(error)?;
    Ok(output.status.success())
}
pub(super) fn configure(on: bool, home: &Path, exe: &Path) -> Result<()> {
    let id = Command::new("/usr/bin/id")
        .arg("-u")
        .output()
        .map_err(error)?;
    let uid = String::from_utf8(id.stdout)
        .map_err(error)?
        .trim()
        .parse::<u32>()
        .map_err(error)?;
    update(on, home, exe, &format!("gui/{uid}"), command)
}
fn update(
    on: bool,
    home: &Path,
    exe: &Path,
    domain: &str,
    mut run: impl FnMut(&[&str]) -> Result<bool>,
) -> Result<()> {
    let bundle = crate::dev::bundle_identifier_for(exe);
    let label = format!("{bundle}.collector");
    let folder = home.join("Library/LaunchAgents");
    register(on, &folder, exe, domain, &label, &mut run)?;
    if label != LABEL {
        let legacy = folder.join(format!("{LABEL}.plist"));
        if fs::symlink_metadata(&legacy).is_ok_and(|m| m.is_file()) {
            let data: plist::Value = plist::from_file(&legacy).map_err(error)?;
            let program = data
                .as_dictionary()
                .and_then(|d| d.get("ProgramArguments"))
                .and_then(|value| value.as_array())
                .and_then(|a| a.first())
                .and_then(|v| v.as_string());
            if program.is_some_and(|p| crate::dev::bundle_identifier_for(Path::new(p)) == bundle) {
                register(false, &folder, exe, domain, LABEL, &mut run)?;
            }
        }
    }
    Ok(())
}
fn register(
    on: bool,
    folder: &Path,
    exe: &Path,
    domain: &str,
    label: &str,
    run: &mut impl FnMut(&[&str]) -> Result<bool>,
) -> Result<()> {
    let path = folder.join(format!("{label}.plist"));
    let name = path.to_str().ok_or("Invalid LaunchAgent file path")?;
    let job = format!("{domain}/{label}");
    let old = match fs::symlink_metadata(&path) {
        Ok(info) if info.is_file() => {
            let bytes = fs::read(&path).map_err(error)?;
            let config: plist::Value = plist::from_bytes(&bytes).map_err(error)?;
            let data = config
                .as_dictionary()
                .ok_or("Unrecognized LaunchAgent file")?;
            let args = data.get("ProgramArguments").and_then(|v| v.as_array());
            if data.get("Label").and_then(|v| v.as_string()) != Some(label)
                || !args.is_some_and(|a| {
                    a.len() == 2 && a[1].as_string() == Some("--collect-notifications")
                })
            {
                return Err("An unrelated LaunchAgent is using this file".into());
            }
            Some(bytes)
        }
        Ok(_) => return Err("This LaunchAgent file is not a regular file".into()),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(error(e)),
    };
    let active = run(&["print", &job])?;
    let desired = manifest(exe, label)?;
    if on && active && old.as_ref() == Some(&desired) {
        return Ok(());
    }
    if active && !run(&["bootout", &job])? {
        return Err("Could not stop the existing collector".into());
    }
    if !on {
        if old.is_some() {
            fs::remove_file(path).map_err(error)?;
        }
        return Ok(());
    }
    fs::create_dir_all(folder).map_err(error)?;
    write_atomic(&path, &desired)?;
    if matches!(run(&["bootstrap", domain, name]), Ok(true)) {
        return Ok(());
    }
    match old {
        Some(bytes) => {
            write_atomic(&path, &bytes)?;
            if active {
                let _ = run(&["bootstrap", domain, name]);
            }
        }
        None => fs::remove_file(path).map_err(error)?,
    }
    Err(
        "macOS could not register background collection. Check Login Items in System Settings."
            .into(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn register_once_remove_and_restore_failed_registration() {
        let home = tempfile::tempdir().unwrap();
        let path = home
            .path()
            .join("Library/LaunchAgents")
            .join(format!("{LABEL}.plist"));
        let exe = Path::new("/Applications/T & E.app/Contents/MacOS/t2e");
        let mut ops = vec![];
        update(true, home.path(), exe, "gui/123", |args| {
            ops.push(args[0].to_string());
            Ok(args[0] != "print")
        })
        .unwrap();
        assert_eq!(ops, ["print", "bootstrap"]);
        let old = fs::read(&path).unwrap();
        let manifest: plist::Value = plist::from_bytes(&old).unwrap();
        let data = manifest.as_dictionary().unwrap();
        assert_eq!(data["StartInterval"].as_unsigned_integer(), Some(180));
        assert_eq!(
            data["ProgramArguments"].as_array().unwrap()[0].as_string(),
            exe.to_str()
        );
        update(true, home.path(), exe, "gui/123", |args| {
            assert_eq!(args[0], "print");
            Ok(true)
        })
        .unwrap();
        assert!(update(
            true,
            home.path(),
            Path::new("/moved/t2e"),
            "gui/123",
            |args| Ok(args[0] != "bootstrap")
        )
        .is_err());
        assert_eq!(old, fs::read(&path).unwrap());
        update(false, home.path(), exe, "gui/123", |_| Ok(true)).unwrap();
        assert!(!path.exists());
    }
}

#[cfg(test)]
#[test]
fn p78_a14_bundles_do_not_replace_each_other() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("Library/LaunchAgents");
    let dev = home.path().join("Dev.app/Contents");
    fs::create_dir_all(dev.join("MacOS")).unwrap();
    fs::write(
        dev.join("Info.plist"),
        "<key>CFBundleIdentifier</key><string>app.t2e.desktop.dev</string>",
    )
    .unwrap();
    let exe = dev.join("MacOS/t2e");
    let legacy = dir.join("app.t2e.desktop.collector.plist");
    let separate = dir.join("app.t2e.desktop.dev.collector.plist");
    let release = Path::new("/Applications/Example.app/Contents/MacOS/t2e");
    update(true, home.path(), release, "gui/123", |a| {
        Ok(a[0] != "print")
    })
    .unwrap();
    let saved = fs::read(&legacy).unwrap();
    update(true, home.path(), &exe, "gui/123", |a| Ok(a[0] != "print")).unwrap();
    assert!(separate.exists());
    assert_eq!(fs::read(&legacy).unwrap(), saved);
    update(false, home.path(), &exe, "gui/123", |_| Ok(true)).unwrap();
    assert!(!separate.exists());
    let old = String::from_utf8(saved)
        .unwrap()
        .replace(release.to_str().unwrap(), exe.to_str().unwrap());
    fs::write(&legacy, old).unwrap();
    update(true, home.path(), &exe, "gui/123", |a| Ok(a[0] != "print")).unwrap();
    assert!(separate.exists() && !legacy.exists());
}
