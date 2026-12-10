use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Seek, Write},
    os::unix::process::CommandExt,
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    time::{Duration, Instant},
};
pub(crate) struct Client {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Result<Value, String>>,
    deadline: Instant,
    seq: u32,
}
impl Drop for Client {
    fn drop(&mut self) {
        if let Some(pid) = rustix::process::Pid::from_raw(self.child.id() as i32) {
            let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::KILL);
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
pub(crate) fn subscription_only(cmd: &mut Command) {
    for key in [
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
        "OPENAI_API_BASE",
        "CODEX_API_KEY",
        "ANTHROPIC_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_VERTEX",
        "GOOGLE_GENAI_USE_VERTEXAI",
    ] {
        cmd.env_remove(key);
    }
}
pub(crate) fn status_text(
    cmd: &mut Command,
    include_stderr: bool,
    timeout: Duration,
) -> Result<String, String> {
    subscription_only(cmd);
    let err = |e: std::io::Error| e.to_string();
    let mut buf = tempfile::tempfile().map_err(err)?;
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(buf.try_clone().map_err(err)?)
        .stderr(if include_stderr {
            Stdio::from(buf.try_clone().map_err(err)?)
        } else {
            Stdio::null()
        })
        .spawn()
        .map_err(err)?;
    let start = Instant::now();
    loop {
        if start.elapsed() > timeout || buf.metadata().map_err(err)?.len() > 1024 * 1024 {
            let _ = child.kill();
            let _ = child.wait();
            return Err("The status query exceeded its time or size limit.".into());
        }
        if let Some(status) = child.try_wait().map_err(err)? {
            if !status.success() {
                return Err("This CLI did not return its status.".into());
            }
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    buf.rewind().map_err(err)?;
    let mut text = String::new();
    buf.take(1024 * 1024 + 1)
        .read_to_string(&mut text)
        .map_err(err)?;
    Ok(text)
}
impl Client {
    pub fn start(mut cmd: Command, timeout: Duration) -> Result<Self, String> {
        subscription_only(&mut cmd);
        let mut child = cmd
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let stdin = child.stdin.take().ok_or("Runner input unavailable.")?;
        let stdout = child.stdout.take().ok_or("Runner output unavailable.")?;
        let (tx, rx) = mpsc::sync_channel(4);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = Vec::new();
            let mut total = 0;
            loop {
                line.clear();
                match (&mut reader)
                    .take(2 * 1024 * 1024 + 1)
                    .read_until(b'\n', &mut line)
                {
                    Ok(0) | Err(_) => return,
                    Ok(len) => {
                        total += len;
                        if len > 2 * 1024 * 1024 || total > 32 * 1024 * 1024 {
                            let _ =
                                tx.send(Err("The runner exceeded the protocol size limit.".into()));
                            return;
                        }
                    }
                }
                let message = serde_json::from_slice(&line).map_err(|_| {
                    "The runner returned an unsupported protocol response.".to_string()
                });
                if tx.send(message).is_err() {
                    return;
                }
            }
        });
        Ok(Self {
            child,
            stdin,
            rx,
            deadline: Instant::now() + timeout,
            seq: 0,
        })
    }
    pub fn codex(mut cmd: Command, timeout: Duration) -> Result<Self, String> {
        cmd.args(["app-server", "--listen", "stdio://"]);
        let mut c = Self::start(cmd, timeout)?;
        c.request(
            "initialize",
            json!({"clientInfo":{"name":"t2e","title":"T2E","version":env!("CARGO_PKG_VERSION")}}),
            |_| Ok(()),
        )?;
        c.write(&json!({"method":"initialized","params":{}}))?;
        Ok(c)
    }
    pub fn write(&mut self, value: &Value) -> Result<(), String> {
        serde_json::to_writer(&mut self.stdin, value)
            .and_then(|_| self.stdin.write_all(b"\n").map_err(serde_json::Error::io))
            .map_err(|_| "Runner connection closed.".to_string())?;
        self.stdin
            .flush()
            .map_err(|_| "Runner connection closed.".to_string())
    }
    pub fn event(&mut self) -> Result<Value, String> {
        loop {
            let time = self.deadline.saturating_duration_since(Instant::now());
            if time.is_zero() {
                return Err("The runner timed out.".into());
            }
            crate::workspace::cancel::check()?;
            let value = match self.rx.recv_timeout(time.min(Duration::from_millis(100))) {
                Ok(value) => value?,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("Runner connection closed.".into())
                }
            };
            if !value["id"].is_null() && value["method"].is_string() {
                self.write(&json!({"id":value["id"],"error":{"code":-32601,"message":"This client does not grant tool requests."}}))?;
            } else {
                return Ok(value);
            }
        }
    }
    pub fn request(
        &mut self,
        method: &str,
        params: Value,
        mut event: impl FnMut(Value) -> Result<(), String>,
    ) -> Result<Value, String> {
        self.seq += 1;
        let id = self.seq;
        self.write(&json!({"id":id,"method":method,"params":params}))?;
        loop {
            let v = self.event()?;
            if v["id"] == id {
                if v.get("error").is_some() || v.get("result").is_none() {
                    return Err(format!("This version of Codex did not accept {method}."));
                }
                return Ok(v["result"].clone());
            }
            event(v)?;
        }
    }
}
