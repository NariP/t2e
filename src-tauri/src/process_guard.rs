use rustix::{
    event::{poll, PollFd, PollFlags, Timespec},
    fs::{fcntl_getfl, fcntl_setfl, OFlags},
    process::{kill_process_group, waitid, Pid, Signal, WaitId, WaitIdOptions},
};
use std::{
    fs::File,
    io::{self, ErrorKind, Read},
    ops::{Deref, DerefMut},
    os::{fd::OwnedFd, unix::process::CommandExt},
    process::{Child, Command, ExitStatus, Stdio},
    time::Duration,
};

const GRACE_CHECKS: u32 = 20;
const GRACE_STEP: Duration = Duration::from_millis(50);

pub(crate) struct ChildGuard(Option<Child>);

impl ChildGuard {
    pub(crate) fn new(child: Child) -> Self {
        Self(Some(child))
    }
    pub(crate) fn group(&self) -> Option<Pid> {
        self.0
            .as_ref()
            .and_then(|child| i32::try_from(child.id()).ok())
            .and_then(Pid::from_raw)
    }
    pub(crate) fn disarm(mut self) -> Option<Child> {
        self.0.take()
    }
}

impl Deref for ChildGuard {
    type Target = Child;
    fn deref(&self) -> &Child {
        self.0.as_ref().expect("guarded child")
    }
}

impl DerefMut for ChildGuard {
    fn deref_mut(&mut self) -> &mut Child {
        self.0.as_mut().expect("guarded child")
    }
}

impl Drop for ChildGuard {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            stop_group(&mut child);
        }
    }
}

fn exited(pid: Pid) -> bool {
    !matches!(
        waitid(
            WaitId::Pid(pid),
            WaitIdOptions::EXITED | WaitIdOptions::NOWAIT | WaitIdOptions::NOHANG,
        ),
        Ok(None)
    )
}

pub(crate) fn stop_group(child: &mut Child) {
    if let Some(pid) = i32::try_from(child.id()).ok().and_then(Pid::from_raw) {
        let _ = kill_process_group(pid, Signal::TERM);
        for _ in 0..GRACE_CHECKS {
            if exited(pid) {
                break;
            }
            std::thread::sleep(GRACE_STEP);
        }
        let _ = kill_process_group(pid, Signal::KILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

const LOOK_AGAIN: Timespec = Timespec {
    tv_sec: 0,
    tv_nsec: 20_000_000,
};

struct Output {
    from: Option<File>,
    kept: Vec<u8>,
    most: usize,
}

impl Output {
    fn of(pipe: Option<OwnedFd>, most: usize) -> io::Result<Self> {
        if let Some(pipe) = &pipe {
            fcntl_setfl(pipe, fcntl_getfl(pipe)? | OFlags::NONBLOCK)?;
        }
        Ok(Self {
            from: pipe.map(File::from),
            kept: Vec::new(),
            most,
        })
    }

    fn take_what_is_there(&mut self) {
        let mut part = [0; 16_384];
        while let Some(from) = &mut self.from {
            match from.read(&mut part) {
                Ok(0) => self.from = None,
                Ok(size) => {
                    let room = self.most - self.kept.len();
                    self.kept.extend_from_slice(&part[..size.min(room)]);
                    if self.kept.len() == self.most {
                        self.from = None;
                    }
                }
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                Err(error) if error.kind() == ErrorKind::WouldBlock => return,
                Err(_) => self.from = None,
            }
        }
    }
}

pub(crate) struct Ran {
    pub status: Option<ExitStatus>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

pub(crate) fn run_until(
    command: &mut Command,
    most: usize,
    is_over: &dyn Fn() -> bool,
) -> io::Result<Ran> {
    let mut child = ChildGuard::new(
        command
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?,
    );
    let mut stdout = Output::of(child.stdout.take().map(OwnedFd::from), most)?;
    let mut stderr = Output::of(child.stderr.take().map(OwnedFd::from), most)?;
    let status = loop {
        stdout.take_what_is_there();
        stderr.take_what_is_there();
        if let Some(status) = child.try_wait()? {
            break Some(status);
        }
        if is_over() {
            if let Some(group) = child.group() {
                let _ = kill_process_group(group, Signal::KILL);
            }
            child.wait()?;
            break None;
        }
        let mut open: Vec<PollFd<'_>> = [&stdout, &stderr]
            .into_iter()
            .filter_map(|output| output.from.as_ref())
            .map(|from| PollFd::new(from, PollFlags::IN))
            .collect();
        let _ = poll(&mut open, Some(&LOOK_AGAIN));
    };
    child.disarm();
    stdout.take_what_is_there();
    stderr.take_what_is_there();
    Ok(Ran {
        status,
        stdout: stdout.kept,
        stderr: stderr.kept,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::path::Path;

    pub(crate) fn alive(pid: i32) -> bool {
        Pid::from_raw(pid).is_some_and(|pid| rustix::process::test_kill_process(pid).is_ok())
    }

    pub(crate) fn read_pid(path: &Path) -> i32 {
        crate::test_support::until(&format!("the pid file {path:?}"), || {
            std::fs::read_to_string(path)
                .ok()
                .filter(|text| text.ends_with('\n'))
                .and_then(|text| text.trim().parse().ok())
        })
    }

    pub(crate) fn gone_soon(pid: i32) -> bool {
        crate::test_support::until_true("the process to exit", || !alive(pid));
        true
    }

    pub(crate) const FAMILY: &str = "/bin/sleep 30 & echo $! > \"$T2E_GUARD_DIR/grandchild.tmp\"; mv \"$T2E_GUARD_DIR/grandchild.tmp\" \"$T2E_GUARD_DIR/grandchild\"; echo $$ > \"$T2E_GUARD_DIR/child.tmp\"; mv \"$T2E_GUARD_DIR/child.tmp\" \"$T2E_GUARD_DIR/child\"; wait";

    fn early_return(dir: &Path) -> Result<(), String> {
        let child = Command::new("/bin/sh")
            .args(["-c", FAMILY])
            .env("T2E_GUARD_DIR", dir)
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let _guard = ChildGuard::new(child);
        read_pid(&dir.join("grandchild"));
        read_pid(&dir.join("child"));
        Err::<(), _>("early".to_owned())?;
        Ok(())
    }

    #[test]
    fn an_early_error_return_stops_and_reaps_the_child_and_its_grandchild() {
        let temp = tempfile::tempdir().unwrap();
        assert!(early_return(temp.path()).is_err());
        let child = read_pid(&temp.path().join("child"));
        let grandchild = read_pid(&temp.path().join("grandchild"));
        assert!(!alive(child));
        assert!(gone_soon(grandchild));
    }

    #[test]
    fn a_disarmed_guard_leaves_a_normally_finished_child_alone() {
        let child = Command::new("/usr/bin/true")
            .process_group(0)
            .spawn()
            .unwrap();
        let mut guard = ChildGuard::new(child);
        assert!(guard.wait().unwrap().success());
        let mut child = guard.disarm().unwrap();
        assert!(child.try_wait().unwrap().is_some());
    }

    fn shell(script: &str, dir: &Path) -> Command {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]).env("T2E_GUARD_DIR", dir);
        command
    }

    #[test]
    fn running_out_of_time_ends_everything_the_command_started() {
        let temp = tempfile::tempdir().unwrap();
        let grandchild = temp.path().join("grandchild");
        let child = temp.path().join("child");
        let script = format!("echo begun; {FAMILY}");
        let ran = run_until(&mut shell(&script, temp.path()), 100, &|| {
            grandchild.exists() && child.exists()
        })
        .unwrap();
        assert!(ran.status.is_none());
        assert_eq!(ran.stdout, b"begun\n");
        assert!(gone_soon(read_pid(&grandchild)));
        assert!(!alive(read_pid(&child)));
    }

    #[test]
    fn a_finished_command_does_not_wait_for_what_it_left_running() {
        let temp = tempfile::tempdir().unwrap();
        let script =
            "/bin/sleep 30 & echo $! > \"$T2E_GUARD_DIR/left\"; echo done; echo why >&2; exit 3";
        let ran = run_until(&mut shell(script, temp.path()), 100, &|| false).unwrap();
        let left = read_pid(&temp.path().join("left"));
        assert!(alive(left));
        rustix::process::kill_process(Pid::from_raw(left).unwrap(), Signal::KILL).unwrap();
        assert_eq!(ran.status.and_then(|status| status.code()), Some(3));
        assert_eq!(
            (&ran.stdout[..], &ran.stderr[..]),
            (&b"done\n"[..], &b"why\n"[..])
        );
    }

    #[test]
    fn long_output_is_read_whole_and_cut_only_at_the_limit() {
        let temp = tempfile::tempdir().unwrap();
        let script = "/usr/bin/head -c 300000 /dev/zero";
        let whole = run_until(&mut shell(script, temp.path()), 400_000, &|| false).unwrap();
        assert_eq!(whole.stdout.len(), 300_000);
        assert!(whole.status.unwrap().success());
        let cut = run_until(&mut shell(script, temp.path()), 1_000, &|| false).unwrap();
        assert_eq!(cut.stdout.len(), 1_000);
    }
}
