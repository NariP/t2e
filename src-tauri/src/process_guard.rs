use rustix::process::{kill_process_group, waitid, Pid, Signal, WaitId, WaitIdOptions};
use std::{
    ops::{Deref, DerefMut},
    process::Child,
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

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::{
        os::unix::process::CommandExt,
        path::Path,
        process::{Command, Stdio},
        time::Instant,
    };

    pub(crate) fn alive(pid: i32) -> bool {
        Pid::from_raw(pid).is_some_and(|pid| rustix::process::test_kill_process(pid).is_ok())
    }

    pub(crate) fn read_pid(path: &Path) -> i32 {
        let until = Instant::now() + Duration::from_secs(60);
        loop {
            if let Some(pid) = std::fs::read_to_string(path)
                .ok()
                .filter(|text| text.ends_with('\n'))
                .and_then(|text| text.trim().parse().ok())
            {
                return pid;
            }
            assert!(Instant::now() < until, "pid file {path:?} never appeared");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    pub(crate) fn gone_soon(pid: i32) -> bool {
        for _ in 0..100 {
            if !alive(pid) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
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
}
