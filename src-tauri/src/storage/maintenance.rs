use crate::file_lock::FileLock;
use std::{
    fs::{self, File, OpenOptions, TryLockError},
    io::ErrorKind,
    os::unix::fs::OpenOptionsExt,
    path::Path,
};
use tempfile::NamedTempFile;

const PREFIX: &str = ".t2e-run-";

pub(crate) struct Exclusive {
    _gate: FileLock,
}

fn open(root: &Path) -> Result<File, String> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .open(root.join("maintenance.lock"))
        .map_err(|e| e.to_string())
}

fn prefix(thread: &str) -> String {
    format!(
        "{PREFIX}{}-{}-",
        std::process::id(),
        crate::sha256_hex(thread)
    )
}

pub(crate) fn execution(root: &Path, thread: &str) -> Result<NamedTempFile, String> {
    let _gate = FileLock::shared(open(root)?).map_err(|e| e.to_string())?;
    let run = tempfile::Builder::new()
        .prefix(&prefix(thread))
        .tempfile_in(root)
        .map_err(|e| e.to_string())?;
    run.as_file().lock().map_err(|e| e.to_string())?;
    Ok(run)
}

fn busy(error: TryLockError) -> String {
    match error {
        TryLockError::WouldBlock => {
            "Wait for the active run or maintenance to finish before importing or cleaning up."
                .to_owned()
        }
        TryLockError::Error(e) => e.to_string(),
    }
}

pub(crate) fn exclusive(root: &Path) -> Result<Exclusive, String> {
    exclusive_for(root, None)
}

pub(crate) fn exclusive_for(root: &Path, caller: Option<&str>) -> Result<Exclusive, String> {
    let gate = FileLock::try_exclusive(open(root)?).map_err(busy)?;
    let own = caller.map(prefix);
    for entry in fs::read_dir(root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if !name.starts_with(PREFIX) || own.as_ref().is_some_and(|prefix| name.starts_with(prefix))
        {
            continue;
        }
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(
                (rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32,
            )
            .open(entry.path());
        match file {
            Ok(run) => drop(FileLock::try_exclusive(run).map_err(busy)?),
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(Exclusive { _gate: gate })
}
