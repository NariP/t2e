use super::{Language, Result};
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

pub(super) fn free_bytes(path: &Path) -> Result<u64> {
    let stat = rustix::fs::statvfs(path).map_err(err)?;
    Ok(stat.f_bavail.saturating_mul(stat.f_frsize))
}

pub(super) fn ensure_room(need: u64, free: u64, language: Language) -> Result<()> {
    if free < need.saturating_add(SPARE_BYTES) {
        let missing = (need.saturating_add(SPARE_BYTES) - free).div_ceil(1024 * 1024);
        return Err(match language {
            Language::English => format!(
                "There is not enough space to back up the workspace before upgrading. Free {missing} MB and open the app again."
            ),
            Language::Korean => format!(
                "저장소를 새 형식으로 바꾸기 전에 백업할 공간이 모자라요. {missing}MB를 비우고 다시 열어 주세요."
            ),
        });
    }
    Ok(())
}

fn stage(db: &Connection, dir: &Path) -> Result<tempfile::NamedTempFile> {
    let size: i64 = db
        .query_row(
            "SELECT page_count*page_size FROM pragma_page_count,pragma_page_size",
            [],
            |row| row.get(0),
        )
        .map_err(err)?;
    ensure_room(
        size.max(0) as u64,
        free_bytes(dir)?,
        Language::for_database(db),
    )?;
    let partial = tempfile::Builder::new()
        .prefix(PARTIAL)
        .tempfile_in(dir)
        .map_err(err)?;
    {
        let mut copy = crate::sqlite::open(partial.path()).map_err(err)?;
        let backup = Backup::new(db, &mut copy).map_err(err)?;
        if backup.step(-1).map_err(err)? != StepResult::Done {
            return Err("Another process is writing to the workspace.".into());
        }
    }
    partial.as_file().sync_all().map_err(err)?;
    Ok(partial)
}

fn sync_directory(dir: &Path) -> Result<()> {
    fs::File::open(dir)
        .and_then(|file| file.sync_all())
        .map_err(err)
}

#[derive(Clone, Copy)]
pub(super) enum Format {
    Embedded,
    Split,
}

impl Format {
    pub(super) fn for_version(version: i64) -> Self {
        if version < super::media_split::VERSION {
            Self::Embedded
        } else {
            Self::Split
        }
    }
}

pub fn write(db: &Connection, target: &Path) -> Result<()> {
    write_in_format(db, target, Format::for_version(super::version(db)?))
}

fn write_in_format(db: &Connection, target: &Path, format: Format) -> Result<()> {
    crate::storage::health::allow_backup(db)?;
    let dir = target.parent().ok_or("Missing backup folder.")?;
    if matches!(format, Format::Embedded) {
        stage(db, dir)?.persist(target).map_err(err)?;
        return sync_directory(dir);
    }
    use crate::storage::media_database as media;
    let root = media::profile(db)?;
    let _objects = media::keep_objects(root)?;
    let attachment_target = media::backup_path(target)?;
    if occupied(target) {
        return Err("Choose an unused path for the paired workspace backup.".into());
    }
    let workspace = stage(db, dir)?;
    let media = media::reader(&root.join(media::FILE))?;
    let attachments = stage(&media, dir)?;
    let staged_workspace = crate::sqlite::open_with_flags(
        workspace.path(),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(err)?;
    media::attach_path(&staged_workspace, attachments.path())?;
    media::verify_references(&staged_workspace)?;
    drop(staged_workspace);
    attachments
        .persist_noclobber(&attachment_target)
        .map_err(err)?;
    sync_directory(dir)?;
    if let Err(error) = workspace.persist_noclobber(target) {
        let _ = fs::remove_file(&attachment_target);
        return Err(err(error));
    }
    sync_directory(dir)
}

fn occupied(workspace: &Path) -> bool {
    workspace.exists()
        || crate::storage::media_database::backup_path(workspace)
            .is_ok_and(|attachment| attachment.exists())
}

fn names(dir: &Path) -> Result<Vec<String>> {
    Ok(fs::read_dir(dir)
        .map_err(err)?
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .collect())
}

fn write_retry(db: &Connection, dir: &Path, original: &Path, format: Format) -> Result<PathBuf> {
    let stem = original
        .file_stem()
        .and_then(|name| name.to_str())
        .ok_or("Missing original backup name.")?;
    let mut retry = dir.join(format!("{stem}-retry.sqlite3"));
    if matches!(format, Format::Split) && occupied(&retry) {
        retry = dir.join(format!(
            "{stem}-retry-{}.sqlite3",
            uuid::Uuid::new_v4().simple()
        ));
    }
    write_in_format(db, &retry, format)?;
    Ok(retry)
}

pub(super) fn before(
    db: &Connection,
    root: &Path,
    first: i64,
    first_destructive: Option<i64>,
    format: Format,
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
    if earlier.is_none() && (!used || (first > 1 && first_destructive.is_none())) {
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
    if let Some(original) = earlier {
        return Ok(Some(write_retry(db, &dir, &original, format)?));
    }
    let name = match (first, first_destructive) {
        // A previously restored v0 workspace can contain work newer than the permanent backup.
        (1, Some(version)) if dir.join(FIRST).exists() => format!("{PREFIX}{version}.sqlite3"),
        (1, _) => FIRST.to_owned(),
        _ => format!("{PREFIX}{first}.sqlite3"),
    };
    let target = dir.join(&name);
    let saved = if occupied(&target) {
        write_retry(db, &dir, &target, format)?
    } else {
        write_in_format(db, &target, format)?;
        target
    };
    fs::write(&marker, name).map_err(err)?;
    Ok(Some(saved))
}

fn is_media_split_backup(name: &str) -> bool {
    name == "workspace.pre-v3.sqlite3" || name.starts_with("workspace.pre-v3-retry")
}

pub(super) fn before_media_split(
    db: &Connection,
    root: &Path,
    current: Option<&Path>,
) -> Result<()> {
    let folder = folder(root);
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&folder)
        .map_err(err)?;
    let path = folder.join("workspace.pre-v3.sqlite3");
    if let Some(current) = current {
        if current
            .file_name()
            .is_some_and(|name| is_media_split_backup(&name.to_string_lossy()))
        {
            return Ok(());
        }
        let link = if path.exists() {
            folder.join(format!(
                "workspace.pre-v3-retry-{}.sqlite3",
                uuid::Uuid::new_v4().simple()
            ))
        } else {
            path
        };
        fs::hard_link(current, link).map_err(err)?;
        return sync_directory(&folder);
    }
    if path.is_file() {
        write_retry(db, &folder, &path, Format::Embedded)?;
    } else {
        write_in_format(db, &path, Format::Embedded)?;
    }
    Ok(())
}

pub(super) fn list(root: &Path) -> Vec<PathBuf> {
    let dir = folder(root);
    names(&dir)
        .unwrap_or_default()
        .into_iter()
        .filter(|name| {
            name.starts_with(PREFIX)
                && name.ends_with(".sqlite3")
                && !name.ends_with(".media.sqlite3")
        })
        .map(|name| dir.join(name))
        .collect()
}

pub(super) fn keep_replaced(root: &Path, current: &Path) -> Result<PathBuf> {
    use crate::storage::media_database as media;
    let dir = folder(root);
    fs::create_dir_all(&dir).map_err(err)?;
    let nominal = dir.join("workspace.replaced.sqlite3");
    let target = if occupied(&nominal) {
        dir.join(format!(
            "workspace.replaced-{}.sqlite3",
            uuid::Uuid::new_v4().simple()
        ))
    } else {
        nominal
    };
    let journal = companion_wal(&target);
    let sidecar = media::backup_path(&target)?;
    let sidecar_wal = companion_wal(&sidecar);
    let media_path = root.join(media::FILE);
    let _objects = media::keep_objects(root)?;
    if media_path.is_file() {
        if let Ok(snapshot) = media::reader(&media_path).and_then(|db| stage(&db, &dir)) {
            snapshot.persist(&sidecar).map_err(err)?;
            remove_missing_ok(&sidecar_wal)?;
        } else {
            copy_preserving_bytes(&media_path, &sidecar, &dir)?;
            let live_wal = root.join("media.sqlite3-wal");
            if live_wal.is_file() {
                copy_preserving_bytes(&live_wal, &sidecar_wal, &dir)?;
            } else {
                remove_missing_ok(&sidecar_wal)?;
            }
        }
        sync_directory(&dir)?;
    }
    fs::hard_link(current, &target).map_err(err)?;
    sync_directory(&dir)?;
    Ok(journal)
}

fn companion_wal(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push("-wal");
    PathBuf::from(name)
}

fn remove_missing_ok(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(err(e)),
        _ => Ok(()),
    }
}

fn copy_preserving_bytes(source: &Path, destination: &Path, dir: &Path) -> Result<()> {
    let file = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
    fs::copy(source, file.path()).map_err(err)?;
    file.as_file().sync_all().map_err(err)?;
    file.persist(destination).map_err(err)?;
    Ok(())
}

pub(super) fn settled(root: &Path) {
    let _ = fs::remove_file(folder(root).join(UNFINISHED));
}

pub(super) fn finished(root: &Path, saved: Option<&Path>) -> Result<()> {
    let Some(saved) = saved else { return Ok(()) };
    let dir = folder(root);
    let original = fs::read_to_string(dir.join(UNFINISHED))
        .ok()
        .map(|name| dir.join(name.trim()));
    for name in names(&dir)? {
        let path = dir.join(&name);
        if name.starts_with(PREFIX)
            && !name.ends_with(".media.sqlite3")
            && !is_media_split_backup(&name)
            && name != FIRST
            && path != saved
            && Some(&path) != original.as_ref()
            && saved != dir.join(FIRST)
        {
            fs::remove_file(&path).map_err(err)?;
            if let Ok(paired) = crate::storage::media_database::backup_path(&path) {
                let _ = fs::remove_file(paired);
            }
        }
    }
    settled(root);
    Ok(())
}
