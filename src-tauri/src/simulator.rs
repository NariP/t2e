use crate::{artifacts, profile::ProfileRoot};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    os::unix::{net::UnixStream, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        mpsc::{self, Receiver},
        Arc, Mutex, OnceLock,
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

static RESOURCES: OnceLock<PathBuf> = OnceLock::new();

pub fn use_resources(dir: PathBuf) {
    let _ = RESOURCES.set(dir);
}

#[derive(Default)]
struct SimulatorState {
    host: Option<Host>,
    grants: HashMap<(String, String), PathBuf>,
}

#[derive(Clone, Default)]
pub struct Simulator(Arc<Mutex<SimulatorState>>);

impl Simulator {
    pub fn shared() -> &'static Self {
        static SHARED: OnceLock<Simulator> = OnceLock::new();
        SHARED.get_or_init(Simulator::default)
    }
    pub fn shutdown(&self) {
        if let Ok(mut state) = self.0.lock() {
            state.host.take();
            state.grants.clear();
        }
    }
}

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
        let mut child = crate::process_guard::ChildGuard::new(
            Command::new(node)
                .arg(resources.join("host.mjs"))
                .process_group(0)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .spawn()
                .map_err(|e| e.to_string())?,
        );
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
        let input = child.stdin.take();
        let child = child
            .disarm()
            .ok_or("Could not initialize simulator host")?;
        Ok(Self {
            input,
            child,
            replies,
        })
    }
}

fn simulator_folder(app: Option<&AppHandle>) -> Result<PathBuf, String> {
    if let Some(dir) = RESOURCES.get() {
        if dir.join("host.mjs").is_file() {
            return Ok(dir.clone());
        }
    }
    if let Some(app) = app {
        let folder = app
            .path()
            .resource_dir()
            .map_err(|e| e.to_string())?
            .join("simulator");
        if folder.join("host.mjs").is_file() {
            return Ok(folder);
        }
    }
    #[cfg(debug_assertions)]
    {
        Ok(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.out/simulator"))
    }
    #[cfg(not(debug_assertions))]
    {
        Err("Simulator resources are unavailable.".into())
    }
}

fn check_available(root: &Path) -> Result<(), String> {
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err("Device access is disabled in an isolated profile.".into());
    }
    artifacts::require_installed(root, &bundle(), "simulator")
}

fn send_human(sim: &Simulator, app: Option<&AppHandle>, request: Value) -> Result<Value, String> {
    let timeout = Duration::from_secs(if request["action"] == "connect" {
        150
    } else {
        20
    });
    send_with_timeout(sim, app, request, timeout)
}

fn send_with_timeout(
    sim: &Simulator,
    app: Option<&AppHandle>,
    mut request: Value,
    timeout: Duration,
) -> Result<Value, String> {
    let call_id = uuid::Uuid::new_v4().to_string();
    request
        .as_object_mut()
        .ok_or("Invalid simulator request")?
        .insert("callId".into(), json!(call_id));
    let mut slot = sim.0.lock().map_err(|_| "Simulator is unavailable.")?;
    if slot.host.is_none() && request["action"] == "sessions" {
        return Ok(json!([]));
    }
    if slot.host.is_none() {
        let folder = simulator_folder(app)?;
        slot.host = Some(Host::start(&folder)?);
    }
    let bytes = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
    if bytes.len() > 64000 {
        return Err("Simulator request is too long".into());
    }
    let response = (|| -> Result<Value, String> {
        let host = slot.host.as_mut().ok_or("Simulator could not start")?;
        let input = host.input.as_mut().ok_or("Simulator closed")?;
        input
            .write_all(&bytes)
            .and_then(|_| input.write_all(b"\n"))
            .and_then(|_| input.flush())
            .map_err(|e| e.to_string())?;
        let reply = host
            .replies
            .recv_timeout(timeout)
            .map_err(|_| "Simulator did not respond")??;
        if reply["callId"] != call_id {
            return Err("Unexpected simulator response".into());
        }
        Ok(reply)
    })();
    match response {
        Ok(v) if v.get("ok").is_some() => {
            let ok = v["ok"].clone();
            if let (Some(scope), Some(id)) = (request["scope"].as_str(), request["id"].as_str()) {
                match request["action"].as_str() {
                    Some("handoff") => {
                        if let Some(grant) = ok["grant"].as_str() {
                            slot.grants
                                .insert((scope.to_owned(), id.to_owned()), PathBuf::from(grant));
                        }
                    }
                    Some("takeBack") | Some("disconnect") => {
                        slot.grants.remove(&(scope.to_owned(), id.to_owned()));
                    }
                    _ => {}
                }
            }
            Ok(ok)
        }
        Ok(v) => Err(v["error"]
            .as_str()
            .unwrap_or("Simulator request failed")
            .to_string()),
        Err(e) => {
            slot.host = None;
            slot.grants.clear();
            Err(e)
        }
    }
}

pub(crate) fn request_human(root: &Path, request: Value) -> Result<Value, String> {
    check_available(root)?;
    send_human(Simulator::shared(), None, request)
}

pub(crate) fn request_agent(
    root: &Path,
    scope: &str,
    id: &str,
    request: Value,
) -> Result<Value, String> {
    check_available(root)?;
    let grant_path = {
        let slot = Simulator::shared()
            .0
            .lock()
            .map_err(|_| "Simulator is unavailable.")?;
        slot.grants
            .get(&(scope.to_owned(), id.to_owned()))
            .cloned()
            .ok_or("Grant agent control in the simulator panel before controlling this device.")?
    };
    let grant_bytes = std::fs::read(&grant_path)
        .map_err(|_| "Simulator handoff grant is unavailable; grant control again.".to_owned())?;
    let grant: Value =
        serde_json::from_slice(&grant_bytes).map_err(|_| "Invalid simulator grant".to_owned())?;
    let socket_path = grant["socket"].as_str().ok_or("Invalid simulator socket")?;
    let key = grant["key"].as_str().ok_or("Invalid simulator key")?;
    let line_bytes =
        serde_json::to_vec(&json!({"key": key, "request": request})).map_err(|e| e.to_string())?;
    if line_bytes.len() > 65536 {
        return Err("Simulator request is too long".into());
    }
    let mut stream = UnixStream::connect(socket_path).map_err(|_| {
        if let Ok(mut slot) = Simulator::shared().0.lock() {
            slot.grants.remove(&(scope.to_owned(), id.to_owned()));
        }
        "Simulator is unavailable.".to_owned()
    })?;
    let timeout = Some(Duration::from_secs(15));
    stream
        .set_read_timeout(timeout)
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(timeout)
        .map_err(|e| e.to_string())?;
    stream
        .write_all(&line_bytes)
        .and_then(|_| stream.write_all(b"\n"))
        .and_then(|_| stream.flush())
        .map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(stream);
    let mut reply = String::new();
    match (&mut reader).take(16 * 1024 * 1024).read_line(&mut reply) {
        Ok(0) | Err(_) => return Err("Simulator did not respond".into()),
        Ok(_) if !reply.ends_with('\n') => return Err("Simulator response exceeds limit".into()),
        Ok(_) => {}
    }
    let parsed: Value = serde_json::from_str(&reply).map_err(|_| "Invalid simulator response")?;
    if parsed.get("ok").is_some() {
        Ok(parsed["ok"].clone())
    } else {
        Err(parsed["error"]
            .as_str()
            .unwrap_or("Simulator request failed")
            .to_string())
    }
}

#[tauri::command]
pub async fn simulator_control(
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    request: Value,
) -> Result<Value, String> {
    let root = root.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        check_available(&root)?;
        send_human(&app.state::<Simulator>(), Some(&app), request)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn p78_failed_transport_retires_host_and_grants() {
        for (input, stale) in [(false, false), (true, false), (true, true)] {
            let mut child = Command::new("/bin/cat")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .spawn()
                .unwrap();
            let pipe = child.stdin.take().filter(|_| input);
            let (tx, replies) = mpsc::channel();
            if stale {
                tx.send(Ok(json!({"callId":"old","ok":1}))).unwrap();
            }
            let sim = Simulator::default();
            {
                let mut state = sim.0.lock().unwrap();
                state.host = Some(Host {
                    child,
                    input: pipe,
                    replies,
                });
                state
                    .grants
                    .insert(("th".into(), "session".into()), "fake".into());
            }
            assert!(
                send_with_timeout(&sim, None, json!({"action":"frame"}), Duration::ZERO).is_err()
            );
            drop(tx);
            let state = sim.0.lock().unwrap();
            assert!(state.host.is_none() && state.grants.is_empty());
        }
    }
}
