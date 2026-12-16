use std::{
    process::Command,
    sync::{Condvar, Mutex},
    time::{Duration, Instant},
};

const MAX_CHILDREN: usize = 8;
pub(crate) const QUERY_LIMIT: Duration = Duration::from_secs(8);
static SHARED: Pool = Pool::new();

struct Pool {
    available: Mutex<usize>,
    changed: Condvar,
}

impl Pool {
    const fn new() -> Self {
        Self {
            available: Mutex::new(MAX_CHILDREN),
            changed: Condvar::new(),
        }
    }

    fn acquire_until(&self, deadline: Instant) -> Option<Slot<'_>> {
        let available = self.available.lock().unwrap_or_else(|e| e.into_inner());
        let (mut free, _) = self
            .changed
            .wait_timeout_while(
                available,
                deadline.saturating_duration_since(Instant::now()),
                |n| *n == 0,
            )
            .unwrap_or_else(|e| e.into_inner());
        if *free == 0 || Instant::now() >= deadline {
            return None;
        }
        *free -= 1;
        Some(Slot(self))
    }

    fn acquire(&self) -> Slot<'_> {
        let available = self.available.lock().unwrap_or_else(|e| e.into_inner());
        let mut free = self
            .changed
            .wait_while(available, |n| *n == 0)
            .unwrap_or_else(|e| e.into_inner());
        *free -= 1;
        Slot(self)
    }
}

pub(crate) struct Slot<'a>(&'a Pool);

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        *self.0.available.lock().unwrap_or_else(|e| e.into_inner()) += 1;
        self.0.changed.notify_one();
    }
}

pub(crate) fn acquire() -> Slot<'static> {
    SHARED.acquire()
}

pub(crate) fn acquire_until(deadline: Instant) -> Result<Slot<'static>, String> {
    SHARED
        .acquire_until(deadline)
        .ok_or_else(|| "GitHub CLI query timed out waiting for a slot.".into())
}

pub(crate) fn query(cmd: &mut Command) -> Result<String, String> {
    let deadline = Instant::now() + QUERY_LIMIT;
    let _slot = acquire_until(deadline)?;
    if !cmd.get_envs().any(|(key, _)| key == "PATH") {
        crate::runner_rpc::ensure_program_path(cmd);
    }
    crate::runner_rpc::bounded_text(
        cmd,
        false,
        deadline.saturating_duration_since(Instant::now()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn github_queries_find_companion_programs_unless_the_caller_fixed_the_path() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().canonicalize().unwrap();
        let gh = bin.join("gh");
        std::fs::write(&gh, "#!/bin/sh\nprintf %s \"$PATH\"\n").unwrap();
        std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o700)).unwrap();
        let inherited = query(&mut Command::new(&gh)).unwrap();
        assert_eq!(std::env::split_paths(&inherited).next(), Some(bin));
        let fixed = query(Command::new(&gh).env("PATH", "/usr/bin:/bin")).unwrap();
        assert_eq!(fixed, "/usr/bin:/bin");
    }

    #[test]
    fn parity_git_and_gh_share_eight_slots_and_reap_timed_out_queries() {
        let pool = Pool::new();
        let mut active: Vec<_> = (0..8).map(|_| pool.acquire()).collect();
        assert_eq!(*pool.available.lock().unwrap(), 0);
        assert!(pool.acquire_until(Instant::now()).is_none());
        std::thread::scope(|s| {
            let waiter = s.spawn(|| pool.acquire());
            drop(active.pop());
            let slot = waiter.join().unwrap();
            assert_eq!(*pool.available.lock().unwrap(), 0);
            drop(slot);
        });
        drop(active);
        assert_eq!(*pool.available.lock().unwrap(), 8);
        assert_eq!(QUERY_LIMIT, Duration::from_secs(8));
        let mut fake = Command::new("/bin/sleep");
        fake.arg("60");
        assert!(
            crate::runner_rpc::bounded_text(&mut fake, false, Duration::ZERO)
                .unwrap_err()
                .contains("time or size")
        );
        assert_eq!(
            query(Command::new("/bin/echo").arg("fixture")).unwrap(),
            "fixture\n"
        );
    }
}
