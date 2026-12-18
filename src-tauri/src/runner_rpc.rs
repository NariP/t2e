use crate::process_guard::ChildGuard;
use serde_json::{json, Value};
use std::{
    env,
    io::{BufRead, BufReader, Read, Seek, Write},
    os::unix::process::CommandExt,
    path::Path,
    process::{ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    time::{Duration, Instant},
};
pub(crate) struct Client {
    stdin: ChildStdin,
    _child: ChildGuard,
    rx: Receiver<Result<Value, String>>,
    deadline: Instant,
    seq: u32,
}

pub(crate) fn ensure_program_path(cmd: &mut Command) {
    let explicit = cmd.get_envs().find(|(key, _)| *key == "PATH");
    let base = match explicit {
        Some((_, value)) => value.map(ToOwned::to_owned),
        None => env::var_os("PATH"),
    };
    let program = Path::new(cmd.get_program());
    let real = program.canonicalize().ok();
    let mut paths = Vec::new();
    if let Some(shims) = base
        .as_ref()
        .and_then(|base| env::split_paths(base).next())
        .filter(|dir| crate::heavy_gate::is_shim_dir(dir))
    {
        paths.push(shims);
    }
    let mut append = |dir: &Path| {
        if !paths.iter().any(|path| path == dir) {
            paths.push(dir.to_owned());
        }
    };
    for dir in [program.parent(), real.as_deref().and_then(Path::parent)]
        .into_iter()
        .flatten()
        .filter(|dir| !dir.as_os_str().is_empty())
    {
        append(dir);
    }
    if let Some(base) = base {
        for dir in env::split_paths(&base) {
            append(&dir);
        }
    }
    if explicit.is_none() {
        let node = crate::onboarding::find_program("node", &[]).ok();
        if let Some(dir) = node.as_deref().and_then(Path::parent) {
            append(dir);
        }
    }
    if paths.is_empty() {
        return;
    }
    if let Ok(path) = env::join_paths(paths) {
        cmd.env("PATH", path);
    }
}

pub(crate) fn subscription_only(cmd: &mut Command) {
    ensure_program_path(cmd);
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
    bounded_text(cmd, include_stderr, timeout)
}

pub(crate) fn bounded_text(
    cmd: &mut Command,
    include_stderr: bool,
    timeout: Duration,
) -> Result<String, String> {
    let err = |e: std::io::Error| e.to_string();
    let mut buf = tempfile::tempfile().map_err(err)?;
    let mut child = ChildGuard::new(
        cmd.process_group(0)
            .stdin(Stdio::null())
            .stdout(buf.try_clone().map_err(err)?)
            .stderr(if include_stderr {
                Stdio::from(buf.try_clone().map_err(err)?)
            } else {
                Stdio::null()
            })
            .spawn()
            .map_err(err)?,
    );
    let start = Instant::now();
    loop {
        if start.elapsed() > timeout || buf.metadata().map_err(err)?.len() > 1024 * 1024 {
            return Err("The status query exceeded its time or size limit.".into());
        }
        if let Some(status) = child.try_wait().map_err(err)? {
            let _ = child.disarm();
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
        let mut child = ChildGuard::new(
            cmd.process_group(0)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?,
        );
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
            stdin,
            _child: child,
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{symlink, PermissionsExt},
    };

    #[test]
    fn subscription_only_prepends_link_and_real_directories_once_to_explicit_path() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let bin = root.join("bin");
        let real = root.join("real");
        fs::create_dir(&bin).unwrap();
        fs::create_dir(&real).unwrap();
        fs::write(real.join("codex"), "#!/bin/sh\nexit 0\n").unwrap();
        fs::set_permissions(real.join("codex"), fs::Permissions::from_mode(0o700)).unwrap();
        symlink(real.join("codex"), bin.join("codex")).unwrap();
        let mut cmd = Command::new(bin.join("codex"));
        cmd.env("PATH", "/usr/bin:/bin");
        subscription_only(&mut cmd);
        subscription_only(&mut cmd);
        let path = cmd
            .get_envs()
            .find(|(key, _)| *key == "PATH")
            .unwrap()
            .1
            .unwrap();
        assert_eq!(
            env::split_paths(path).collect::<Vec<_>>(),
            [bin, real, "/usr/bin".into(), "/bin".into()]
        );
    }

    #[test]
    fn heavy_command_shims_stay_ahead_of_the_runner_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let bin = root.join("runner");
        fs::create_dir(&bin).unwrap();
        fs::write(bin.join("codex"), "#!/bin/sh\nexit 0\n").unwrap();
        let gate = crate::heavy_gate::Gate {
            exe: root.join("gate"),
            slots_dir: root.join("slots"),
        };
        let mut cmd = Command::new(bin.join("codex"));
        cmd.env("PATH", "/usr/bin:/bin");
        crate::heavy_gate::apply_with(
            &mut cmd,
            &root.join("shims"),
            &crate::heavy_gate::Rules::declared(),
            &gate,
            "thread",
        )
        .unwrap();
        subscription_only(&mut cmd);
        let path = cmd
            .get_envs()
            .find(|(key, _)| *key == "PATH")
            .unwrap()
            .1
            .unwrap();
        assert_eq!(
            env::split_paths(path).collect::<Vec<_>>(),
            [
                root.join("shims/bin"),
                bin,
                "/usr/bin".into(),
                "/bin".into()
            ]
        );
    }
}
