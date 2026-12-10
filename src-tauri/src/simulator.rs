use crate::{artifacts, profile::ProfileRoot};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        mpsc::{self, Receiver},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, State};

fn bundle() -> Value {
    let manifest: Value =
        serde_json::from_str(include_str!("../../addons/simulator/artifact.json"))
            .expect("simulator manifest");
    let panel: Value =
        serde_json::from_str(include_str!("../../addons/simulator/panels/devices.json"))
            .expect("simulator panel");
    json!({"manifest":manifest,"files":{"panels/devices.json":panel}})
}

pub fn install(root: &Path) -> Result<(), String> {
    artifacts::handle(
        root,
        json!({"op":"install","origin":"local:bundled/simulator","bundle":bundle(),"context":null}),
    )
    .map(|_| ())
}

#[derive(Default)]
pub struct Simulator(Mutex<Option<Host>>);

struct Host {
    child: Child,
    input: Option<ChildStdin>,
    replies: Receiver<Result<Value, String>>,
}
impl Drop for Host {
    fn drop(&mut self) {
        self.input.take();
        for _ in 0..20 {
            if self.child.try_wait().ok().flatten().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Host {
    fn start(resources: &Path) -> Result<Self, String> {
        let node = crate::onboarding::find_program("node", &[])?;
        let mut child = Command::new(node)
            .arg(resources.join("host.mjs"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .map_err(|e| e.to_string())?;
        let out = child
            .stdout
            .take()
            .ok_or("Could not open simulator output")?;
        let (tx, replies) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(out);
            loop {
                let mut line = String::new();
                match (&mut reader).take(16 * 1024 * 1024).read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) if !line.ends_with('\n') => break,
                    _ => {}
                }
                let v = serde_json::from_str(&line)
                    .map_err(|_| "Invalid simulator response".to_owned());
                if tx.send(v).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            input: child.stdin.take(),
            child,
            replies,
        })
    }
}
#[tauri::command]
pub async fn simulator_control(
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    request: Value,
) -> Result<Value, String> {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Device access is disabled in an isolated profile.".into());
    }
    let root = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        artifacts::require_installed(&root, &bundle(), "simulator")?;
        let folder = app
            .path()
            .resource_dir()
            .map_err(|e| e.to_string())?
            .join("simulator");
        #[cfg(debug_assertions)]
        let folder = if folder.join("host.mjs").is_file() {
            folder
        } else {
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../.out/simulator")
        };
        let state = app.state::<Simulator>();
        let mut slot = state.0.lock().map_err(|_| "Simulator is unavailable.")?;
        if slot.is_none() && request["action"] == "sessions" {
            return Ok(json!([]));
        }
        if slot.is_none() {
            *slot = Some(Host::start(&folder)?);
        }
        let host = slot.as_mut().ok_or("Simulator could not start")?;
        let bytes = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
        if bytes.len() > 64000 {
            return Err("Simulator request is too long".into());
        }
        let response = (|| {
            let input = host.input.as_mut().ok_or("Simulator closed")?;
            input
                .write_all(&bytes)
                .and_then(|_| input.write_all(b"\n"))
                .and_then(|_| input.flush())
                .map_err(|e| e.to_string())?;
            host.replies
                .recv_timeout(Duration::from_secs(if request["action"] == "connect" {
                    150
                } else {
                    20
                }))
                .map_err(|_| "Simulator did not respond".to_string())?
        })();
        match response {
            Ok(v) if v.get("ok").is_some() => Ok(v["ok"].clone()),
            Ok(v) => Err(v["error"]
                .as_str()
                .unwrap_or("Simulator request failed")
                .to_string()),
            Err(e) => {
                *slot = None;
                Err(e)
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
