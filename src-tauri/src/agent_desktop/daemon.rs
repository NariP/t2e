use super::{
    desktop_command, observation, request::blocked_apps, unknown_result, MAX_STDOUT_BYTES,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::{self, BufRead, BufReader, Write},
    path::Path,
    process::{Child, Stdio},
    sync::mpsc::{self, Receiver, SyncSender},
    time::Instant,
};

/// How a caller waits for the worker's reply: `None` means the reply was lost.
/// Tests pass a wait that ends on an event, so no outcome depends on the clock.
type Wait<'a> = &'a dyn Fn(&Receiver<Reply>, Instant) -> Option<Reply>;

fn until(receive: &Receiver<Reply>, deadline: Instant) -> Option<Reply> {
    receive
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .ok()
}

#[derive(Serialize)]
struct Request<'a> {
    id: u64,
    argv: &'a [String],
    timeout_ms: u64,
    watch_app: Option<&'a str>,
}

#[derive(Deserialize)]
struct Reply {
    id: u64,
    result: Value,
    events: Vec<Value>,
}

pub(super) struct Daemon {
    child: Child,
    send: SyncSender<Vec<u8>>,
    receive: Receiver<Reply>,
    next_id: u64,
}

impl Daemon {
    fn spawn(binary: &Path, root: &Path, namespace: &str) -> Result<Self, String> {
        let mut child = desktop_command(binary, root, namespace)?
            .arg("daemon")
            .args(
                blocked_apps()
                    .iter()
                    .map(|app| format!("--blocked-app={app}")),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Mac 앱 제어 도구를 실행하지 못했어요.")?;
        let mut input = child.stdin.take().expect("daemon stdin is piped");
        let mut output = BufReader::new(child.stdout.take().expect("daemon stdout is piped"));
        let (send, requests) = mpsc::sync_channel::<Vec<u8>>(1);
        let (replies, receive) = mpsc::sync_channel(1);
        // The caller keeps the process handle so blocked pipe I/O cannot delay a kill.
        std::thread::spawn(move || {
            while let Ok(request) = requests.recv() {
                if input
                    .write_all(&request)
                    .and_then(|()| input.flush())
                    .is_err()
                {
                    break;
                }
                let Ok(reply) = read_reply(&mut output) else {
                    break;
                };
                if replies.send(reply).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            send,
            receive,
            next_id: 1,
        })
    }

    fn call(
        &mut self,
        argv: &[String],
        watch_app: Option<&str>,
        deadline: Instant,
        wait: Wait,
    ) -> Option<Reply> {
        let timeout_ms = deadline.checked_duration_since(Instant::now())?.as_millis() as u64;
        if timeout_ms == 0 {
            return None;
        }
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        let mut bytes = serde_json::to_vec(&Request {
            id,
            argv,
            timeout_ms,
            watch_app,
        })
        .ok()?;
        bytes.push(b'\n');
        self.send.try_send(bytes).ok()?;
        let reply = wait(&self.receive, deadline)?;
        (reply.id == id && reply.result["ok"].is_boolean()).then_some(reply)
    }

    pub(super) fn request(
        slot: &mut Option<Self>,
        binary: &Path,
        root: &Path,
        namespace: &str,
        argv: &[String],
        watch_app: Option<&str>,
        deadline: Instant,
    ) -> (Value, Vec<Value>) {
        Self::request_waiting(
            slot, binary, root, namespace, argv, watch_app, deadline, &until,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn request_waiting(
        slot: &mut Option<Self>,
        binary: &Path,
        root: &Path,
        namespace: &str,
        argv: &[String],
        watch_app: Option<&str>,
        deadline: Instant,
        wait: Wait,
    ) -> (Value, Vec<Value>) {
        if Instant::now() >= deadline {
            return (unknown_result(), Vec::new());
        }
        if slot
            .as_mut()
            .is_some_and(|worker| !matches!(worker.child.try_wait(), Ok(None)))
        {
            *slot = None;
        }
        if slot.is_none() {
            match Self::spawn(binary, root, namespace) {
                Ok(worker) => *slot = Some(worker),
                Err(message) => {
                    return (
                        observation::error("DESKTOP_UNAVAILABLE", &message),
                        Vec::new(),
                    )
                }
            }
        }
        if let Some(reply) = slot
            .as_mut()
            .and_then(|worker| worker.call(argv, watch_app, deadline, wait))
        {
            return (reply.result, reply.events);
        }
        // A written or partially written action may already have been delivered.
        // Retire this worker. Only a subsequent caller may start another one.
        *slot = None;
        (unknown_result(), Vec::new())
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn read_reply(reader: &mut impl BufRead) -> io::Result<Reply> {
    let mut line = Vec::new();
    loop {
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "daemon closed its response pipe",
            ));
        }
        let newline = chunk.iter().position(|&byte| byte == b'\n');
        let count = newline.map_or(chunk.len(), |index| index + 1);
        if line.len() + count > MAX_STDOUT_BYTES as usize + 1 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "daemon response exceeds the byte limit",
            ));
        }
        line.extend_from_slice(&chunk[..count]);
        reader.consume(count);
        if newline.is_some() {
            return serde_json::from_slice(&line).map_err(io::Error::other);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt, process::Command, time::Duration};

    #[test]
    fn a_lost_request_kills_the_worker_and_is_never_replayed_after_restart() {
        // The stalled worker announces the click on a named pipe, so the test
        // gives up on an event and never on elapsed time.
        let fixture = r#"#!/bin/sh
marker="$AGENT_DESKTOP_HOME/requests"
while IFS= read -r line; do
    case "$line" in
        *'"argv":["click"'*)
            printf 'click\n' >> "$marker"
            case "$AGENT_DESKTOP_HOME" in
                *stalled*) printf 'got\n' > "$AGENT_DESKTOP_HOME/got"; IFS= read -r discarded ;;
                *bad-id*) printf '{"id":999,"result":{"ok":true},"events":[]}\n' ;;
            esac
            exit 0 ;;
    esac
    id=${line#*'"id":'}
    id=${id%%,*}
    printf '{"id":%s,"result":{"ok":true,"pid":%s},"events":[]}\n' "$id" "$$"
done
"#;
        let profile = tempfile::tempdir().unwrap();
        let binary = profile.path().join("agent-desktop-fixture");
        fs::write(&binary, fixture).unwrap();
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o700)).unwrap();
        for mode in ["eof", "stalled", "bad-id"] {
            let root = profile.path().join(mode);
            let home = root.join("agent-desktop");
            fs::create_dir_all(&home).unwrap();
            let announced = home.join("got");
            assert!(Command::new("mkfifo")
                .arg(&announced)
                .status()
                .unwrap()
                .success());
            let answered = |replies: &Receiver<Reply>, _: Instant| replies.recv().ok();
            let stalled = |_: &Receiver<Reply>, _: Instant| {
                assert_eq!(fs::read_to_string(&announced).unwrap(), "got\n");
                None
            };
            let lost: Wait = if mode == "stalled" {
                &stalled
            } else {
                &answered
            };
            let mut slot = None;
            let mut call = |action: &str, wait: Wait| {
                Daemon::request_waiting(
                    &mut slot,
                    &binary,
                    &root,
                    "fixture",
                    &[action.into()],
                    None,
                    Instant::now() + Duration::from_secs(3600),
                    wait,
                )
                .0
            };
            let failed = call("click", lost);
            assert_eq!(
                failed["error"]["code"], "UNKNOWN_RESULT",
                "{mode}: {failed}"
            );
            assert_eq!(failed["error"]["disposition"]["retry"], "unsafe");
            let first = call("status", &answered);
            let second = call("status", &answered);
            assert_eq!(first["ok"], true, "{mode}: {first}");
            assert_eq!(second["pid"], first["pid"], "the replacement stays alive");
            assert_eq!(
                fs::read_to_string(home.join("requests")).unwrap(),
                "click\n"
            );
        }
    }

    #[test]
    fn a_request_past_its_deadline_is_never_sent() {
        let profile = tempfile::tempdir().unwrap();
        let mut slot = None;
        let (result, _) = Daemon::request(
            &mut slot,
            &profile.path().join("missing"),
            profile.path(),
            "fixture",
            &["click".into()],
            None,
            Instant::now(),
        );
        assert_eq!(result["error"]["code"], "UNKNOWN_RESULT");
        assert!(slot.is_none());
    }
}
