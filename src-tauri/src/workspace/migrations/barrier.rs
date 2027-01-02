use super::{Language, Result};
use crate::{err, file_lock::FileLock, organizations::background};
use rusqlite::Connection;
use std::{
    fs::{File, OpenOptions, TryLockError},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    time::{Duration, Instant},
};

const SCHEMA: &str = "schema.lock";
const UPGRADE_WAITING: &str = "upgrade-waiting.lock";
pub(super) const RETRY: Duration = Duration::from_millis(100);
#[cfg(test)]
thread_local! {
    pub(super) static TOLD_BEFORE_EACH_REST_IN_THIS_TEST: std::cell::RefCell<Option<Box<dyn Fn()>>> =
        const { std::cell::RefCell::new(None) };
}
pub(super) fn rest_before_looking_again() {
    #[cfg(test)]
    TOLD_BEFORE_EACH_REST_IN_THIS_TEST.with(|told| {
        if let Some(tell) = told.borrow().as_ref() {
            tell();
        }
    });
    std::thread::sleep(RETRY);
}
pub(super) fn busy(language: Language) -> &'static str {
    language.text(
        "The workspace could not be upgraded while background work is running. Try again when it finishes.",
        "진행 중인 백그라운드 작업이 있어 저장소를 새 형식으로 바꾸지 못했어요. 작업이 끝난 뒤 다시 시도해 주세요.",
    )
}

fn open(root: &Path, name: &str) -> Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .open(root.join(name))
        .map_err(err)
}

pub(crate) fn until<T>(
    root: &Path,
    wait: Duration,
    mut attempt: impl FnMut() -> Result<Option<T>>,
) -> Result<T> {
    let deadline = Instant::now() + wait;
    loop {
        if let Some(done) = attempt()? {
            return Ok(done);
        }
        if Instant::now() >= deadline {
            return Err(busy(Language::read(root)).into());
        }
        rest_before_looking_again();
    }
}

fn taken(result: std::result::Result<FileLock, TryLockError>) -> Result<Option<FileLock>> {
    match result {
        Ok(held) => Ok(Some(held)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(e)) => Err(err(e)),
    }
}

pub(super) fn share(root: &Path) -> Result<Option<FileLock>> {
    share_file(root, SCHEMA)
}

pub(super) fn exclusive(root: &Path) -> Result<Option<FileLock>> {
    exclusive_file(root, SCHEMA)
}

pub(super) fn announce_waiting(root: &Path) -> Result<Option<FileLock>> {
    exclusive_file(root, UPGRADE_WAITING)
}

pub(crate) fn upgrade_is_waiting(root: &Path) -> bool {
    matches!(share_file(root, UPGRADE_WAITING), Ok(None))
}

pub(crate) fn share_file(root: &Path, name: &str) -> Result<Option<FileLock>> {
    taken(FileLock::try_shared(open(root, name)?))
}

pub(crate) fn exclusive_file(root: &Path, name: &str) -> Result<Option<FileLock>> {
    taken(FileLock::try_exclusive(open(root, name)?))
}

pub(crate) fn live_workers(db: &Connection) -> Result<bool> {
    let installed: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='background_commands')",
            [],
            |row| row.get(0),
        )
        .map_err(err)?;
    if !installed {
        return Ok(false);
    }
    let mut query = db
        .prepare(
            "SELECT id,pid,started>unixepoch()-30 FROM background_commands
             WHERE state IN ('starting','running')",
        )
        .map_err(err)?;
    let rows = query
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<i32>>(1)?,
                row.get::<_, Option<bool>>(2)?.unwrap_or(false),
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    Ok(rows
        .into_iter()
        .any(|(id, pid, recent)| pid.map_or(recent, |pid| background::is_worker(pid, &id))))
}
