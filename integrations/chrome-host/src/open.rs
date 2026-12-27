use super::{exchange, hash, now, random_string, read_frame, wire_error, write_frame, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Read, Write},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
const PROFILE_UNAVAILABLE: &str = "Open or resume the paired Chrome profile, then try again";
pub(super) type Channel = Arc<Mutex<UnixStream>>;
type ChannelKey = (PathBuf, String);
type Answer = (String, mpsc::SyncSender<(bool, Option<String>)>);
#[derive(Default)]
struct Channels {
    profiles: HashMap<ChannelKey, Channel>,
    pending: HashMap<(PathBuf, String), Answer>,
    wakes: HashMap<ChannelKey, Vec<(String, Instant)>>,
}
const WAKE_MARK: &str = "#t2e-wake-";
const WAKE_KEEP: Duration = Duration::from_secs(60);
fn channels() -> &'static Mutex<Channels> {
    static CHANNELS: OnceLock<Mutex<Channels>> = OnceLock::new();
    CHANNELS.get_or_init(Default::default)
}
fn locked() -> Result<std::sync::MutexGuard<'static, Channels>> {
    channels()
        .lock()
        .map_err(|_| "Browser channel unavailable".into())
}
fn token(body: &Value) -> Result<&str> {
    body["token"]
        .as_str()
        .ok_or("Missing browser profile token".into())
}
fn active(root: &Path, secret: &str) -> Result<()> {
    let reply = exchange(
        root,
        json!({"action":"status","protocol":1,"token":secret}),
        now(),
    )?;
    if reply["status"] != "paired" {
        return Err("Chrome profile is paused".into());
    }
    Ok(())
}
fn wake_marker(number: &str) -> String {
    format!("data:text/html,%3Ctitle%3ET2E%20Browser%3C%2Ftitle%3E{WAKE_MARK}{number}")
}
fn is_wake_marker(url: &str) -> bool {
    url.split_once(WAKE_MARK).is_some_and(|(page, number)| {
        wake_marker("") == format!("{page}{WAKE_MARK}")
            && number.len() == 32
            && number.bytes().all(|b| b.is_ascii_hexdigit())
    })
}
pub(super) fn wake_mark(key: &ChannelKey) -> Result<String> {
    let number = random_string(16)?;
    let mut registry = locked()?;
    let marks = registry.wakes.entry(key.clone()).or_default();
    marks.retain(|(_, at)| at.elapsed() < WAKE_KEEP);
    marks.truncate(7);
    marks.push((number.clone(), Instant::now()));
    Ok(wake_marker(&number))
}
pub(super) fn listening(key: &ChannelKey) -> Result<bool> {
    Ok(locked()?.profiles.contains_key(key))
}
pub(super) fn gone(key: &ChannelKey, channel: &Channel) {
    if let Ok(mut registry) = locked() {
        let same = registry
            .profiles
            .get(key)
            .is_some_and(|current| Arc::ptr_eq(current, channel));
        if same {
            registry.profiles.remove(key);
        }
    }
}
pub(super) fn forget(root: &Path, digest: &str, code: &str) -> Result<()> {
    let key = (root.to_owned(), digest.to_owned());
    if code == "revoked" {
        super::relay::forget(&key);
    }
    super::control::close(&key);
    let channel = {
        let mut shared = locked()?;
        shared
            .pending
            .retain(|(path, _), (token, _)| path != root || token != digest);
        shared.profiles.remove(&key)
    };
    if let Some(channel) = channel {
        if let Ok(mut stream) = channel.lock() {
            let _ = write_frame(&mut *stream, &json!({"ok":false,"code":code}));
            let _ = stream.shutdown(std::net::Shutdown::Both);
        }
    }
    Ok(())
}
pub fn serve_one(root: &Path, mut stream: UnixStream) -> Result<()> {
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .map_err(|e| e.to_string())?;
    let input = match read_frame(&mut stream) {
        Ok(v) => v,
        Err(e) => return write_frame(&mut stream, &wire_error(&e)),
    };
    let action = input["action"].as_str().unwrap_or_default();
    if input["protocol"] == 1 && action == "listenOpen" {
        let response: Result<()> = (|| {
            let secret = token(&input)?;
            let mut registry = locked()?;
            active(root, secret)?;
            let key = (root.to_owned(), hash(secret));
            let channel = Arc::new(Mutex::new(stream.try_clone().map_err(|e| e.to_string())?));
            let controllable = input["control"].as_u64() == Some(super::control::VERSION);
            let mut reply = json!({"ok":true,"listening":true});
            let woken: Vec<String> = registry
                .wakes
                .remove(&key)
                .unwrap_or_default()
                .into_iter()
                .filter(|(_, at)| at.elapsed() < WAKE_KEEP)
                .map(|(number, _)| number)
                .collect();
            if !woken.is_empty() {
                reply["wake"] = json!(woken);
            }
            if controllable {
                reply["control"] = json!(super::control::VERSION);
            }
            write_frame(&mut stream, &reply)?;
            if controllable {
                super::control::listen(key.clone(), channel.clone())?;
            } else {
                super::control::close(&key);
            }
            registry.profiles.insert(key, channel);
            Ok(())
        })();
        return match response {
            Ok(()) => Ok(()),
            Err(e) => write_frame(&mut stream, &wire_error(&e)),
        };
    }
    let response = if input["protocol"] == 1 && action == "ackOpen" {
        (|| {
            let secret = token(&input)?;
            active(root, secret)?;
            let request = input["request"].as_str().ok_or("Missing tab request")?;
            let opened = input["opened"].as_bool().ok_or("Missing tab result")?;
            let mut registry = locked()?;
            let key = (root.to_owned(), request.to_owned());
            if registry
                .pending
                .get(&key)
                .is_none_or(|(expected, _)| expected != &hash(secret))
            {
                return Err("Unknown tab request".into());
            }
            let (_, sender) = registry.pending.remove(&key).ok_or("Unknown tab request")?;
            let reason = input["reason"].as_str().map(str::to_owned);
            sender
                .try_send((opened, reason))
                .map_err(|_| "Tab request expired")?;
            Ok(json!({"ok":true}))
        })()
    } else {
        exchange(root, input.clone(), now())
    };
    write_frame(&mut stream, &response.unwrap_or_else(|e| wire_error(&e)))
}
pub fn open_url(
    root: &Path,
    organization: &str,
    profile: Option<&str>,
    raw: &str,
    timeout: Duration,
) -> Result<()> {
    open_in_group(root, organization, profile, raw, None, timeout)
}
pub fn valid_profile_directory(name: &str) -> bool {
    name == "Default"
        || name
            .strip_prefix("Profile ")
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

#[cfg(not(target_os = "macos"))]
pub(super) fn launch_profile(_: &str, _: &[String]) -> Result<()> {
    Err(PROFILE_UNAVAILABLE.into())
}

#[cfg(not(target_os = "macos"))]
pub(super) fn wake_profile(_: &str, _: &str) -> Result<()> {
    Err(PROFILE_UNAVAILABLE.into())
}

#[cfg(target_os = "macos")]
pub(super) fn launch_profile(profile: &str, urls: &[String]) -> Result<()> {
    let isolated = std::env::var_os("T2E_PROFILE_ROOT").is_some();
    run_open(profile, launch_args(profile, urls, isolated)?)
}

#[cfg(target_os = "macos")]
pub(super) fn wake_profile(profile: &str, marker: &str) -> Result<()> {
    let isolated = std::env::var_os("T2E_PROFILE_ROOT").is_some();
    run_open(profile, wake_args(profile, marker, isolated)?)
}

#[cfg(target_os = "macos")]
fn run_open(profile: &str, args: Vec<String>) -> Result<()> {
    use std::{env, process::Command, thread};

    let home = env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or(PROFILE_UNAVAILABLE)?;
    let directory = home
        .join("Library/Application Support/Google/Chrome")
        .join(profile);
    if !directory.is_dir() {
        return Err(PROFILE_UNAVAILABLE.into());
    }
    let mut child = Command::new("/usr/bin/open")
        .args(args)
        .spawn()
        .map_err(super::message)?;
    for _ in 0..20 {
        thread::sleep(Duration::from_millis(50));
        if let Some(status) = child.try_wait().map_err(super::message)? {
            return if status.success() {
                Ok(())
            } else {
                Err(PROFILE_UNAVAILABLE.into())
            };
        }
    }
    thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(any(test, target_os = "macos"))]
fn launch_args(profile: &str, urls: &[String], isolated: bool) -> Result<Vec<String>> {
    if isolated || !valid_profile_directory(profile) {
        return Err(PROFILE_UNAVAILABLE.into());
    }
    let mut args = vec!["-n".to_owned()];
    if urls.is_empty() {
        args.push("-g".into());
    }
    args.extend([
        "-a".into(),
        "/Applications/Google Chrome.app".into(),
        "--args".into(),
        format!("--profile-directory={profile}"),
    ]);
    args.extend_from_slice(urls);
    Ok(args)
}

#[cfg(any(test, target_os = "macos"))]
fn wake_args(profile: &str, marker: &str, isolated: bool) -> Result<Vec<String>> {
    if !is_wake_marker(marker) {
        return Err(PROFILE_UNAVAILABLE.into());
    }
    let mut args = launch_args(profile, &[], isolated)?;
    args.push(marker.to_owned());
    Ok(args)
}

pub fn open_in_group(
    root: &Path,
    organization: &str,
    profile: Option<&str>,
    raw: &str,
    group: Option<(&str, &str)>,
    timeout: Duration,
) -> Result<()> {
    open_in_group_with(
        root,
        organization,
        profile,
        raw,
        group,
        timeout,
        |selected_profile, target_url| {
            if group.is_some() {
                wake_profile(selected_profile, target_url)
            } else {
                launch_profile(selected_profile, &[target_url.to_owned()])
            }
        },
    )
}

pub fn open_in_group_with<F>(
    root: &Path,
    organization: &str,
    profile: Option<&str>,
    raw: &str,
    group: Option<(&str, &str)>,
    timeout: Duration,
    launch: F,
) -> Result<()>
where
    F: FnOnce(&str, &str) -> Result<()>,
{
    if group.is_some_and(|(key, title)| {
        key.len() != 64
            || !key.bytes().all(|b| b.is_ascii_hexdigit())
            || title.trim().is_empty()
            || title.chars().count() > 64
    }) {
        return Err("Invalid conversation group".into());
    }
    let url = super::links::web_url(raw)?;
    let (digest, selected_profile) = super::links::destination(root, organization, profile)?;
    let Some((group_key, title)) = group else {
        return launch(&selected_profile, url.as_str());
    };
    let key = (root.to_owned(), digest.clone());
    let id = random_string(16)?;
    let ref_id = (root.to_owned(), id.clone());
    let event = json!({"type":"openUrl","request":id,"url":url.as_str(),"group":{"key":group_key,"title":title}});
    let mut wake = Some(launch);
    let deadline = std::time::Instant::now() + timeout.saturating_mul(5);
    let receiver = loop {
        let mut registry = locked()?;
        if let Some(channel) = registry.profiles.get(&key).cloned() {
            if registry.pending.len() >= 32 {
                return Err("Too many pending tab requests".into());
            }
            let (sender, receiver) = mpsc::sync_channel(1);
            registry
                .pending
                .insert(ref_id.clone(), (digest.clone(), sender));
            drop(registry);
            let sent = channel
                .lock()
                .map_err(|_| "Browser channel unavailable")
                .and_then(|mut stream| {
                    write_frame(&mut *stream, &event).map_err(|_| "Browser connection closed")
                });
            if sent.is_ok() {
                break receiver;
            }
            let mut registry = locked()?;
            registry.pending.remove(&ref_id);
            if registry
                .profiles
                .get(&key)
                .is_some_and(|current| Arc::ptr_eq(current, &channel))
            {
                registry.profiles.remove(&key);
            }
            continue;
        }
        drop(registry);
        if let Some(start) = wake.take() {
            start(&selected_profile, &wake_mark(&key)?)?;
        } else {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                return Err("The task tab did not open because the Chrome extension is disconnected. Check the profile and extension connection.".into());
            }
            std::thread::sleep(remaining.min(Duration::from_millis(100)));
        }
        if super::links::destination(root, organization, Some(&selected_profile))?.0 != digest {
            return Err("Chrome pairing changed. Choose the profile again.".into());
        }
    };
    let answer = receiver.recv_timeout(timeout);
    locked()?.pending.remove(&ref_id);
    match answer {
        Ok((true, _)) => super::review::offer(
            root,
            &key.1,
            &id,
            group_key,
            &url.origin().ascii_serialization(),
            now(),
        ),
        Ok((false, reason)) if reason.as_deref() == Some("tab_groups_permission_required") => Err(
            "Enable conversation tab groups in the T2E Chrome extension popup, then try again."
                .into(),
        ),
        Ok((false, _)) => Err("The paired browser declined this tab".into()),
        Err(_) => Err(
            "Chrome did not confirm the new tab. Check the selected profile before retrying."
                .into(),
        ),
    }
}
pub fn forward_native(
    root: &Path,
    origin: &str,
    mut input: impl Read + Send + 'static,
    output: &mut impl Write,
) -> Result<()> {
    if origin != format!("chrome-extension://{}/", super::identity().extension_id) {
        return Err("Browser origin is not registered".into());
    }
    let request = read_frame(&mut input)?;
    let mut stream = UnixStream::connect(super::socket(root)?)
        .map_err(|_| "Open T2E to connect this profile")?;
    stream
        .set_write_timeout(Some(Duration::from_secs(4)))
        .map_err(|e| e.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(4)))
        .map_err(|e| e.to_string())?;
    write_frame(&mut stream, &request)?;
    let first = read_frame(&mut stream)?;
    write_frame(output, &first)?;
    if request["action"] == "listenOpen" && first["listening"] == true {
        stream.set_read_timeout(None).map_err(|e| e.to_string())?;
        if first["control"].as_u64() == Some(super::control::VERSION) {
            super::control::forward(input, &stream)?;
        }
        while let Ok(event) = super::read_limited(&mut stream, super::control::FRAME) {
            super::write_limited(output, &event, super::control::FRAME)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_profile_blocks_both_foreground_and_background_launch_args() {
        assert!(launch_args("Default", &[], true).is_err());
        assert!(launch_args("Profile 2", &["https://example.invalid/".into()], true).is_err());
        assert!(launch_args("../Default", &[], false).is_err());
    }

    #[test]
    fn a_wake_stays_in_the_background_and_carries_only_its_marker() {
        let marker = wake_marker("ab".repeat(16).as_str());
        assert!(marker.starts_with("data:text/html,"));
        assert!(marker.ends_with(&format!("#t2e-wake-{}", "ab".repeat(16))));
        assert_eq!(
            wake_args("Profile 3", &marker, false).unwrap(),
            [
                "-n",
                "-g",
                "-a",
                "/Applications/Google Chrome.app",
                "--args",
                "--profile-directory=Profile 3",
                marker.as_str()
            ]
        );
        assert!(wake_args("Profile 3", &marker, true).is_err());
        assert!(wake_args("Profile 3", "https://example.invalid/", false).is_err());
    }

    #[test]
    fn foreground_urls_and_background_wake_are_mutually_exclusive() {
        assert_eq!(
            launch_args("Profile 21", &["https://example.invalid/".into()], false).unwrap(),
            [
                "-n",
                "-a",
                "/Applications/Google Chrome.app",
                "--args",
                "--profile-directory=Profile 21",
                "https://example.invalid/"
            ]
        );
        assert_eq!(
            launch_args("Default", &[], false).unwrap(),
            [
                "-n",
                "-g",
                "-a",
                "/Applications/Google Chrome.app",
                "--args",
                "--profile-directory=Default"
            ]
        );
    }
}
