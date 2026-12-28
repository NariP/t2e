use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use zeroize::Zeroizing;
fn bridge() -> Result<PathBuf, String> {
    let executable = std::env::current_exe().map_err(|_| "Cannot find the application")?;
    let shipped = executable
        .parent()
        .and_then(Path::parent)
        .map(|p| p.join("Resources/telegram/bridge.cjs"));
    if let Some(path) = shipped.filter(|p| p.is_file()) {
        return Ok(path);
    }
    #[cfg(debug_assertions)]
    {
        let debug = Path::new(env!("CARGO_MANIFEST_DIR")).join("../.out/telegram/bridge.cjs");
        if debug.is_file() {
            return Ok(debug);
        }
    }
    Err("The Telegram service component is missing.".into())
}
pub fn run(operation: &str, connection: &Value, answer: &str) -> Result<Value, String> {
    if cfg!(test) || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("External transport is blocked in isolated profiles.".into());
    }
    let node = crate::onboarding::find_program("node", &[])?;
    let input = Zeroizing::new(
        serde_json::to_vec(&json!({"operation":operation,"connection":connection,"answer":answer}))
            .map_err(|_| "Invalid request")?,
    );
    if input.len() > 64_000 {
        return Err("Telegram request is too large".into());
    }
    let mut command = Command::new(node);
    command.arg(bridge()?).env_clear().current_dir("/");
    exchange(command, &input, Duration::from_secs(40))
}
fn exchange(mut command: Command, input: &[u8], limit: Duration) -> Result<Value, String> {
    use std::os::unix::process::CommandExt;
    let mut child = crate::process_guard::ChildGuard::new(
        command
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Could not launch the Telegram connector")?,
    );
    let mut reader = child
        .stdout
        .take()
        .ok_or("Connector output is unavailable")?;
    let pipe = std::thread::spawn(move || {
        let mut bytes = Zeroizing::new(Vec::new());
        reader
            .by_ref()
            .take(950_001)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let wrote = child
        .stdin
        .take()
        .ok_or("Connector input is unavailable")?
        .write_all(input);
    let deadline = Instant::now() + limit;
    loop {
        if wrote.is_err() || Instant::now() >= deadline {
            drop(child);
            let _ = pipe.join();
            return Err("Telegram request timed out or was interrupted".into());
        }
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => std::thread::sleep(Duration::from_millis(30)),
            Err(_) => return Err("Telegram process stopped unexpectedly".into()),
        }
    }
    child.disarm();
    let bytes = pipe
        .join()
        .map_err(|_| "Telegram response stopped")?
        .map_err(|_| "Could not read Telegram response")?;
    if bytes.len() > 950_000 {
        return Err("Telegram response is too large".into());
    }
    let mut data: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "Invalid response from the local Telegram connector")?;
    if let Some(code) = data["error"].as_str() {
        return Err(match code {
            "PHONE_CODE_INVALID" => "Incorrect verification code.",
            "PHONE_CODE_EXPIRED" => "The verification code expired. Start again.",
            "PASSWORD_INVALID" => "Incorrect password.",
            "API_ID_INVALID" | "APP_INVALID" => "Check the Telegram API ID and hash.",
            "PHONE_NUMBER_INVALID" => "Check the phone number and country code.",
            _ => "Telegram connection failed.",
        }
        .into());
    }
    data.get_mut("result")
        .map(Value::take)
        .ok_or_else(|| "Missing Telegram response".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::process_guard::tests::{alive, gone_soon, read_pid, FAMILY};

    #[test]
    fn a_timed_out_telegram_exchange_stops_the_connector_and_its_grandchild() {
        let temp = tempfile::tempdir().unwrap();
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", FAMILY])
            .env("T2E_GUARD_DIR", temp.path());
        let started = std::thread::spawn({
            let dir = temp.path().to_owned();
            move || read_pid(&dir.join("child"))
        });
        let failed = exchange(command, b"{}", Duration::from_secs(5));
        assert!(failed.unwrap_err().contains("timed out"));
        let child = started.join().unwrap();
        let grandchild = read_pid(&temp.path().join("grandchild"));
        assert!(!alive(child));
        assert!(gone_soon(grandchild));
    }
}
