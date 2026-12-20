use super::Result;
use crate::err;
use rusqlite::{
    backup::{Backup, StepResult},
    Connection,
};
use std::{
    fs,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
};

const FIRST: &str = "workspace.pre-v1.sqlite3";
const PREFIX: &str = "workspace.pre-v";
const PARTIAL: &str = ".workspace-";
const UNFINISHED: &str = "unfinished-upgrade";
const SPARE_BYTES: u64 = 64 * 1024 * 1024;

fn folder(root: &Path) -> PathBuf {
    root.join("backups")
}

fn free_bytes(path: &Path) -> Result<u64> {
    let stat = rustix::fs::statvfs(path).map_err(err)?;
    Ok(stat.f_bavail.saturating_mul(stat.f_frsize))
}

pub(super) fn ensure_room(need: u64, free: u64) -> Result<()> {
    if free < need.saturating_add(SPARE_BYTES) {
        return Err(format!(
            "저장소를 새 형식으로 바꾸기 전에 백업할 공간이 모자라요. {}MB를 비우고 다시 열어 주세요.",
            (need.saturating_add(SPARE_BYTES) - free).div_ceil(1024 * 1024)
        ));
    }
    Ok(())
}

pub fn write(db: &Connection, target: &Path) -> Result<()> {
    let dir = target.parent().ok_or("Missing backup folder.")?;
    let size: i64 = db
        .query_row(
            "SELECT page_count*page_size FROM pragma_page_count,pragma_page_size",
            [],
            |row| row.get(0),
        )
        .map_err(err)?;
    ensure_room(size.max(0) as u64, free_bytes(dir)?)?;
    let partial = tempfile::Builder::new()
        .prefix(PARTIAL)
        .tempfile_in(dir)
        .map_err(err)?;
    {
        let mut copy = Connection::open(partial.path()).map_err(err)?;
        let backup = Backup::new(db, &mut copy).map_err(err)?;
        if backup.step(-1).map_err(err)? != StepResult::Done {
            return Err("Another process is writing to the workspace.".into());
        }
    }
    partial.as_file().sync_all().map_err(err)?;
    partial.persist(target).map_err(err)?;
    fs::File::open(dir)
        .and_then(|dir| dir.sync_all())
        .map_err(err)
}

fn names(dir: &Path) -> Result<Vec<String>> {
    Ok(fs::read_dir(dir)
        .map_err(err)?
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .collect())
}

pub(super) fn before(
    db: &Connection,
    root: &Path,
    first: i64,
    rewrites: bool,
) -> Result<Option<PathBuf>> {
    let used: bool = db
        .query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema)", [], |row| {
            row.get(0)
        })
        .map_err(err)?;
    let dir = folder(root);
    let marker = dir.join(UNFINISHED);
    let earlier = fs::read_to_string(&marker)
        .ok()
        .map(|name| dir.join(name.trim()))
        .filter(|path| path.is_file());
    if first > 1 && earlier.is_some() {
        return Ok(earlier);
    }
    if !used || (first > 1 && !rewrites) {
        return Ok(None);
    }
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
        .map_err(err)?;
    for name in names(&dir)? {
        if name.starts_with(PARTIAL) {
            let _ = fs::remove_file(dir.join(name));
        }
    }
    if first == 1 {
        let target = dir.join(FIRST);
        if !target.exists() {
            write(db, &target)?;
        }
        fs::write(&marker, FIRST).map_err(err)?;
        return Ok(Some(target));
    }
    let name = format!("{PREFIX}{first}.sqlite3");
    let target = dir.join(&name);
    write(db, &target)?;
    fs::write(&marker, name).map_err(err)?;
    Ok(Some(target))
}

pub(super) fn list(root: &Path) -> Vec<PathBuf> {
    let dir = folder(root);
    names(&dir)
        .unwrap_or_default()
        .into_iter()
        .filter(|name| name.starts_with(PREFIX) && name.ends_with(".sqlite3"))
        .map(|name| dir.join(name))
        .collect()
}

pub(super) fn keep_replaced(root: &Path, current: &Path) -> Result<PathBuf> {
    let dir = folder(root);
    fs::create_dir_all(&dir).map_err(err)?;
    let target = dir.join("workspace.replaced.sqlite3");
    let journal = dir.join("workspace.replaced.sqlite3-wal");
    for path in [&target, &journal] {
        match fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(err(e)),
            _ => (),
        }
    }
    fs::hard_link(current, &target).map_err(err)?;
    Ok(journal)
}

pub(super) fn settled(root: &Path) {
    let _ = fs::remove_file(folder(root).join(UNFINISHED));
}

pub(super) fn finished(root: &Path, saved: Option<&Path>) -> Result<()> {
    let Some(saved) = saved else { return Ok(()) };
    settled(root);
    let dir = folder(root);
    for name in names(&dir)? {
        let path = dir.join(&name);
        if name.starts_with(PREFIX) && name != FIRST && path != saved && saved != dir.join(FIRST) {
            fs::remove_file(path).map_err(err)?;
        }
    }
    Ok(())
}
