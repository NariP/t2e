use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Sender},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};
type Result<T> = std::result::Result<T, String>;
type Pending = Arc<Mutex<HashMap<String, Sender<Result<Value>>>>>;

const LINE: u64 = 1024 * 1024;
const REPLY: Duration = Duration::from_secs(65);
struct Patience {
    ping: Duration,
    exit_checks: u32,
}
const PATIENCE: Patience = Patience {
    ping: Duration::from_secs(2),
    exit_checks: 30,
};
const CLOSED: &str =
    "The browser engine stopped.\nDo not resend the changes you sent.\nCheck the result first.";
const SLOW: &str = "The page action timed out, but the Chrome connection is kept.\nDo not resend change requests.\nCheck the result on a fresh view first.";
const UNRESPONSIVE: &str = "The browser engine stopped responding and will restart.\nDo not resend change requests.\nCheck the result first.";
static ENGINE: OnceLock<PathBuf> = OnceLock::new();

pub fn use_engine(path: PathBuf) {
    let _ = ENGINE.set(path);
}
fn script() -> Result<&'static Path> {
    ENGINE
        .get()
        .map(PathBuf::as_path)
        .filter(|path| path.is_file())
        .ok_or_else(|| {
            "The browser engine is missing from the app. The app needs to be reinstalled.".into()
        })
}

struct Worker {
    child: Mutex<Child>,
    input: Mutex<Option<ChildStdin>>,
    pending: Pending,
    alive: Arc<AtomicBool>,
    patience: Patience,
}

fn workers() -> &'static Mutex<HashMap<String, Arc<Worker>>> {
    static WORKERS: OnceLock<Mutex<HashMap<String, Arc<Worker>>>> = OnceLock::new();
    WORKERS.get_or_init(Default::default)
}

impl Worker {
    fn start(program: &Path, script: &Path, patience: Patience) -> Result<Self> {
        let mut child = Command::new(program)
            .arg(script)
            .env_remove("NODE_OPTIONS")
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Could not start the browser engine.")?;
        let input = child.stdin.take();
        let output = child.stdout.take().ok_or(CLOSED)?;
        let pending = Pending::default();
        let alive = Arc::new(AtomicBool::new(true));
        let (waiting, running) = (pending.clone(), alive.clone());
        std::thread::spawn(move || {
            let mut reader = BufReader::new(output);
            loop {
                let mut line = Vec::new();
                match (&mut reader).take(LINE).read_until(b'\n', &mut line) {
                    Ok(n) if n > 0 && line.ends_with(b"\n") => (),
                    _ => break,
                }
                let Ok(reply) = serde_json::from_slice::<Value>(&line) else {
                    break;
                };
                let sender = reply["id"]
                    .as_str()
                    .and_then(|id| waiting.lock().ok()?.remove(id));
                if let Some(sender) = sender {
                    let _ = sender.send(Ok(reply));
                }
            }
            running.store(false, Ordering::SeqCst);
            if let Ok(mut waiting) = waiting.lock() {
                for (_, sender) in waiting.drain() {
                    let _ = sender.send(Err(CLOSED.into()));
                }
            }
        });
        Ok(Self {
            child: Mutex::new(child),
            input: Mutex::new(input),
            pending,
            alive,
            patience,
        })
    }
    fn exchange(&self, request: &Value, timeout: Duration) -> Result<Option<Value>> {
        let id = uuid::Uuid::new_v4().to_string();
        let mut request = request.clone();
        request["id"] = json!(id);
        let mut line =
            zeroize::Zeroizing::new(serde_json::to_vec(&request).map_err(|e| e.to_string())?);
        if let Some(args) = request.get_mut("args") {
            crate::workspace::tools::login_code::wipe(args);
        }
        if line.len() > 1_000_000 {
            return Err("The browser request is too large. Split it into steps.".into());
        }
        line.push(b'\n');
        let (sender, receiver) = mpsc::channel();
        self.pending
            .lock()
            .map_err(|_| CLOSED)?
            .insert(id.clone(), sender);
        let written = self.input.lock().map_err(|_| CLOSED).and_then(|mut input| {
            let input = input.as_mut().ok_or(CLOSED)?;
            input
                .write_all(&line)
                .and_then(|_| input.flush())
                .map_err(|_| CLOSED)
        });
        let reply = match written {
            Ok(()) => receiver.recv_timeout(timeout).ok().transpose(),
            Err(error) => Err(error.into()),
        };
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&id);
        }
        reply
    }
    fn request(&self, request: &Value, timeout: Duration) -> Result<Value> {
        let Some(reply) = self.exchange(request, timeout)? else {
            let ping = self.exchange(&json!({"control":"ping"}), self.patience.ping);
            if matches!(ping, Ok(Some(_))) {
                return Err(SLOW.into());
            }
            self.stop();
            return Err(UNRESPONSIVE.into());
        };
        if reply["ok"] == true {
            return Ok(reply["value"].clone());
        }
        Err(reply["error"]
            .as_str()
            .unwrap_or("The browser action did not finish.")
            .to_owned())
    }
    fn stop(&self) {
        self.alive.store(false, Ordering::SeqCst);
        if let Ok(mut input) = self.input.lock() {
            input.take();
        }
        let Ok(mut child) = self.child.lock() else {
            return;
        };
        for _ in 0..self.patience.exit_checks {
            if child.try_wait().ok().flatten().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.stop();
    }
}

fn worker(name: &str) -> Result<Arc<Worker>> {
    let mut all = workers().lock().map_err(|_| CLOSED)?;
    if let Some(worker) = all.get(name).filter(|w| w.alive.load(Ordering::SeqCst)) {
        return Ok(worker.clone());
    }
    let node = crate::onboarding::find_program("node", &[])
        .map_err(|_| "Could not start the browser engine because Node.js was not found.")?;
    let worker = Arc::new(Worker::start(&node, script()?, PATIENCE)?);
    all.insert(name.to_owned(), worker.clone());
    Ok(worker)
}

pub fn run(org: &str, request: &Value) -> Result<Value> {
    worker(org)?.request(request, REPLY)
}

pub fn flush(org: &str, request: &Value) -> Result<Value> {
    let running = workers()
        .lock()
        .map_err(|_| CLOSED)?
        .get(org)
        .filter(|w| w.alive.load(Ordering::SeqCst))
        .cloned();
    match running {
        Some(worker) => worker.request(request, Duration::from_secs(4)),
        None => Ok(json!({"adopted":0})),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};

    fn fake(body: &str) -> (tempfile::TempDir, Worker) {
        let patience = Patience {
            ping: crate::test_support::PATIENCE,
            ..PATIENCE
        };
        impatient_fake(body, patience)
    }
    fn impatient_fake(body: &str, patience: Patience) -> (tempfile::TempDir, Worker) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("engine.sh");
        fs::write(&path, format!("#!/bin/sh\n{body}")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        let worker = Worker::start(Path::new("/bin/sh"), &path, patience).unwrap();
        (dir, worker)
    }

    #[test]
    fn a_reply_reaches_its_own_caller_and_an_engine_error_is_told() {
        let (_dir, worker) = fake(
            r#"while IFS= read -r line; do
id=$(printf '%s' "$line" | sed 's/.*"id":"\([^"]*\)".*/\1/')
case "$line" in
*fail*) printf '{"id":"%s","ok":false,"error":"No steps ran"}\n' "$id";;
*) printf '{"id":"%s","ok":true,"value":{"seen":true}}\n' "$id";;
esac
done"#,
        );
        let wait = crate::test_support::PATIENCE;
        assert_eq!(
            worker.request(&json!({"args":{}}), wait).unwrap()["seen"],
            true
        );
        assert_eq!(
            worker.request(&json!({"args":"fail"}), wait).unwrap_err(),
            "No steps ran"
        );
    }

    #[test]
    fn a_slow_page_keeps_the_engine_and_a_stuck_engine_is_retired_without_replay() {
        let (dir, slow) = fake(
            r#"while IFS= read -r line; do
printf 'x' >> "$(dirname "$0")/seen"
id=$(printf '%s' "$line" | sed 's/.*"id":"\([^"]*\)".*/\1/')
case "$line" in *ping*) printf '{"id":"%s","ok":true,"value":{}}\n' "$id";; esac
done"#,
        );
        let no_wait = Duration::ZERO;
        let error = slow.request(&json!({"args":"write"}), no_wait).unwrap_err();
        assert_eq!(error, SLOW);
        assert!(slow.alive.load(Ordering::SeqCst));
        assert_eq!(fs::read_to_string(dir.path().join("seen")).unwrap(), "xx");
        let (_stuck, stuck) = impatient_fake(
            "exec sleep 100",
            Patience {
                ping: no_wait,
                exit_checks: 0,
            },
        );
        assert_eq!(
            stuck
                .request(&json!({"args":"write"}), no_wait)
                .unwrap_err(),
            UNRESPONSIVE
        );
        assert!(!stuck.alive.load(Ordering::SeqCst));
    }

    #[test]
    fn an_engine_that_exits_answers_every_caller_instead_of_waiting() {
        let (_dir, worker) = fake("IFS= read -r line\nexit 1");
        let error = worker
            .request(&json!({"args":"write"}), crate::test_support::PATIENCE)
            .unwrap_err();
        assert_eq!(error, CLOSED);
    }
}
