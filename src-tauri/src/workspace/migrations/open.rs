use super::{
    apply, backup, barrier, bootstrap_empty, enable_wal, media_split, newer, version, Language,
    Result, LATEST, MIGRATIONS,
};
use crate::{err, workspace::model::configure_connection};
use rusqlite::{Connection, OpenFlags};
use std::{
    collections::HashMap,
    fs::{self, File},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock, Mutex,
    },
    time::{Duration, Instant},
};

pub(super) const WAIT: Duration = Duration::from_secs(10);
#[cfg(test)]
thread_local! {
    pub(super) static WAIT_IN_THIS_TEST: std::cell::Cell<Duration> =
        const { std::cell::Cell::new(Duration::from_millis(400)) };
}
#[cfg(test)]
thread_local! {
    pub(super) static STOP_IN_THIS_TEST: std::cell::RefCell<Option<Box<dyn Fn()>>> =
        const { std::cell::RefCell::new(None) };
}
fn stop_what_can_start_over(root: &Path) {
    #[cfg(test)]
    STOP_IN_THIS_TEST.with(|stop| {
        if let Some(stop) = stop.borrow().as_ref() {
            stop();
        }
    });
    if let Err(reason) = crate::inbox::collector::stop::stop_running(root) {
        eprintln!("Could not stop the notification collector: {reason}");
    }
}
fn clear_what_it_left(root: &Path) {
    if let Err(reason) = crate::inbox::collector::stop::clear_scratch_left_in(root) {
        eprintln!("Could not clear collector scratch folders: {reason}");
    }
}
fn wait_for_others() -> Duration {
    #[cfg(test)]
    {
        WAIT_IN_THIS_TEST.get()
    }
    #[cfg(not(test))]
    {
        WAIT
    }
}
const UPGRADE_LIMIT: Duration = Duration::from_secs(120);
fn longest_wait_for_others() -> Duration {
    #[cfg(test)]
    if WAIT_IN_THIS_TEST.get().is_zero() {
        return Duration::ZERO;
    }
    UPGRADE_LIMIT
}
fn behind(language: Language) -> String {
    language
        .text(
            "The workspace needs to be upgraded. Open the app first.",
            "저장소를 새 형식으로 바꿔야 해요. 앱을 먼저 열어 주세요.",
        )
        .into()
}

static UPGRADES_FORBIDDEN: AtomicBool = AtomicBool::new(false);

#[derive(Default)]
struct Profile {
    ready: Option<(u64, u64)>,
    presence: Option<crate::file_lock::FileLock>,
    waited: bool,
    opened: bool,
}

type Slot = Arc<Mutex<Profile>>;

pub fn forbid_upgrades() {
    UPGRADES_FORBIDDEN.store(true, Ordering::Relaxed);
}

fn slot(path: &Path) -> Result<Slot> {
    static PROFILES: LazyLock<Mutex<HashMap<PathBuf, Slot>>> = LazyLock::new(Default::default);
    let mut profiles = PROFILES.lock().map_err(err)?;
    if !profiles.contains_key(path) {
        profiles.retain(|known, slot| Arc::strong_count(slot) > 1 || known.exists());
    }
    Ok(profiles.entry(path.to_owned()).or_default().clone())
}

fn identity(path: &Path) -> Result<(u64, u64)> {
    let file = path.metadata().map_err(err)?;
    Ok((file.dev(), file.ino()))
}

fn connect(path: &Path) -> Result<Connection> {
    let db = crate::sqlite::open(path).map_err(err)?;
    configure_connection(&db)?;
    Ok(db)
}

fn attach(
    profile: &mut Profile,
    root: &Path,
    path: &Path,
    may_upgrade: bool,
) -> Result<Connection> {
    profile.ready = None;
    let wait = if profile.waited {
        Duration::ZERO
    } else {
        wait_for_others()
    };
    let limit = Instant::now() + UPGRADE_LIMIT;
    let mut deadline = Instant::now() + wait;
    let mut waiting = None;
    loop {
        let mut others_leave_soon = false;
        if let Some(presence) = barrier::share(root)? {
            let db = connect(path)?;
            match version(&db)? {
                LATEST => {
                    crate::storage::media_database::attach(&db, root)?;
                    profile.presence = Some(presence);
                    profile.waited = false;
                    return Ok(db);
                }
                found if found > LATEST => return Err(newer(Language::read(root), found)),
                _ if !may_upgrade => return Err(behind(Language::read(root))),
                _ => others_leave_soon = !barrier::live_workers(&db)?,
            }
        } else {
            super::progress::report(super::progress::Event::Waiting);
            deadline = (Instant::now() + wait_for_others()).min(limit);
        }
        profile.presence = None;
        if let Some(_gate) = barrier::exclusive(root)? {
            let mut db = connect(path)?;
            if !barrier::live_workers(&db)? {
                if waiting.is_some() {
                    clear_what_it_left(root);
                }
                if !bootstrap_empty(&mut db, root)? {
                    apply(&mut db, root, MIGRATIONS)?;
                }
                deadline = Instant::now() + wait_for_others();
                continue;
            }
        } else if others_leave_soon {
            if waiting.is_none() {
                waiting = barrier::announce_waiting(root)?;
                stop_what_can_start_over(root);
            }
            super::progress::report(super::progress::Event::Waiting);
            deadline = (Instant::now() + wait).min(limit);
        }
        if Instant::now() >= deadline {
            profile.waited = true;
            return Err(barrier::busy(Language::read(root)).into());
        }
        barrier::rest_before_looking_again();
    }
}

pub(crate) fn database(root: &Path) -> Result<Connection> {
    open(root, !UPGRADES_FORBIDDEN.load(Ordering::Relaxed))
}

pub(super) fn open(root: &Path, may_upgrade: bool) -> Result<Connection> {
    fs::create_dir_all(root).map_err(err)?;
    let root = root.canonicalize().map_err(err)?;
    let path = root.join("workspace.sqlite3");
    let slot = slot(&path)?;
    let mut profile = slot.lock().map_err(err)?;
    if profile.presence.is_some() && identity(&path).ok() == profile.ready {
        let db = connect(&path)?;
        if version(&db)? == LATEST {
            crate::storage::media_database::attach(&db, &root)?;
            return Ok(db);
        }
    }
    let db = attach(&mut profile, &root, &path, may_upgrade)?;
    backup::settled(&root);
    enable_wal(&db)?;
    if may_upgrade {
        media_split::retry_vacuum(&db);
    }
    crate::workspace::startup::run(&db)?;
    profile.ready = Some(identity(&path)?);
    profile.opened = true;
    Ok(db)
}

pub(crate) fn reopen(db: &Connection, wait: Duration) -> Result<Connection> {
    let copy = crate::sqlite::open(db.path().ok_or("Missing workspace database.")?).map_err(err)?;
    configure_connection(&copy)?;
    copy.busy_timeout(wait).map_err(err)?;
    match version(&copy)? {
        LATEST => {
            crate::storage::media_database::attach(
                &copy,
                crate::storage::media_database::profile(db)?,
            )?;
            Ok(copy)
        }
        found if found > LATEST => Err(newer(Language::for_database(&copy), found)),
        _ => Err(behind(Language::for_database(&copy))),
    }
}

pub(crate) enum Reader {
    Current(Connection),
    Behind,
}

pub(crate) fn reader(path: &Path) -> Result<Reader> {
    let path = path.canonicalize().map_err(err)?;
    let root = path.parent().ok_or("Missing workspace folder.")?;
    let slot = slot(&path)?;
    let mut profile = slot.lock().map_err(err)?;
    let presence = match profile.presence.take() {
        Some(presence) => presence,
        None => barrier::until(root, UPGRADE_LIMIT, || barrier::share(root))?,
    };
    let db =
        crate::sqlite::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
    configure_connection(&db)?;
    match version(&db)? {
        LATEST => {
            crate::storage::media_database::attach(&db, root)?;
            profile.presence = Some(presence);
            profile.opened = true;
            Ok(Reader::Current(db))
        }
        found if found > LATEST => Err(newer(Language::read(root), found)),
        _ => Ok(Reader::Behind),
    }
}

pub fn is_behind(path: &Path) -> Result<bool> {
    Ok(matches!(reader(path)?, Reader::Behind))
}

pub fn restore(root: &Path, saved: &Path) -> Result<()> {
    restore_with(root, saved, |staged, path| {
        staged.persist(path).map(|_| ()).map_err(err)
    })
}

pub(super) fn was_opened(root: &Path) -> bool {
    slot(&root.join("workspace.sqlite3"))
        .and_then(|slot| slot.lock().map(|profile| profile.opened).map_err(err))
        .unwrap_or(true)
}

fn check_backup(saved: &Path, language: Language) -> Result<()> {
    let source =
        crate::sqlite::open_with_flags(saved, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
    let damaged = || {
        language
            .text("The backup file is damaged.", "백업 파일이 손상됐어요.")
            .to_owned()
    };
    match source.query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0)) {
        Ok(health) if health == "ok" => {}
        Ok(_) => return Err(damaged()),
        Err(error) => {
            use rusqlite::ErrorCode::{DatabaseCorrupt, NotADatabase};
            return Err(match error.sqlite_error_code() {
                Some(DatabaseCorrupt | NotADatabase) => damaged(),
                _ => err(error),
            });
        }
    }
    match version(&source)? {
        found if found > LATEST => Err(newer(language, found)),
        _ => Ok(()),
    }
}

fn merge_journal(path: &Path, language: Language) -> Result<()> {
    let db = connect(path)?;
    let blocked: bool = db
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))
        .map_err(err)?;
    if blocked {
        return Err(language
            .text(
                "Another program is writing to the workspace.",
                "다른 프로그램이 저장소를 쓰고 있어요.",
            )
            .into());
    }
    Ok(())
}

fn remove_if_present(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(err(e)),
        _ => Ok(()),
    }
}

fn is_readable(path: &Path) -> bool {
    crate::sqlite::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).is_ok_and(|db| {
        db.query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))
            .is_ok()
    })
}

fn restored_attachment_source(saved: &Path) -> Result<Option<Connection>> {
    use crate::storage::media_database as media;
    let workspace =
        crate::sqlite::open_with_flags(saved, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
    if version(&workspace)? < media_split::VERSION {
        if !crate::workspace::model::table_exists(&workspace, "media_objects")? {
            return Ok(None);
        }
        media_split::verify_objects(&workspace, &workspace)?;
        return Ok(Some(workspace));
    }
    let path = media::backup_path(saved)?;
    media::attach_path(&workspace, &path)?;
    media::verify_references(&workspace)?;
    let source = media::reader(&path)?;
    media_split::verify_objects(&source, &source)?;
    Ok(Some(source))
}

fn restore_attachments(root: &Path, source: Option<&Connection>) -> Result<()> {
    use crate::storage::media_database as media;
    let path = root.join(media::FILE);
    if source.is_none() && !path.is_file() {
        return Ok(());
    }
    let _objects = media::keep_objects(root)?;
    if let Ok(mut current) = media::writer(root) {
        let healthy: bool = current
            .query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0))
            .is_ok_and(|value| value == "ok");
        if healthy {
            if let Some(source) = source {
                media_split::copy_objects(source, &mut current, true)?;
                media_split::verify_objects(source, &current)?;
            }
            return Ok(());
        }
    }

    let staged_on_same_disk = tempfile::tempdir_in(root).map_err(err)?;
    let mut current = media::initialize(staged_on_same_disk.path())?;
    if let Some(source) = source {
        media_split::copy_objects(source, &mut current, false)?;
        media_split::verify_objects(source, &current)?;
    }
    let busy: i64 = current
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))
        .map_err(err)?;
    if busy != 0 {
        return Err("The replacement attachment database is still busy.".into());
    }
    drop(current);
    let replacement = staged_on_same_disk.path().join(media::FILE);
    File::open(&replacement)
        .and_then(|file| file.sync_all())
        .map_err(err)?;
    remove_if_present(&root.join("media.sqlite3-wal"))?;
    remove_if_present(&root.join("media.sqlite3-shm"))?;
    fs::rename(replacement, &path).map_err(err)?;
    File::open(root)
        .and_then(|file| file.sync_all())
        .map_err(err)
}

fn restore_with(
    root: &Path,
    saved: &Path,
    replace: impl FnOnce(tempfile::NamedTempFile, &Path) -> Result<()>,
) -> Result<()> {
    let root = root.canonicalize().map_err(err)?;
    let language = Language::read(&root);
    let path = root.join("workspace.sqlite3");
    let journal = root.join("workspace.sqlite3-wal");
    let slot = slot(&path)?;
    let mut profile = slot.lock().map_err(err)?;
    if profile.opened {
        return Err(language
            .text(
                "An open workspace cannot be restored. Restart the app before restoring it.",
                "이미 열린 저장소는 되돌릴 수 없어요. 앱을 다시 시작한 뒤 되돌려 주세요.",
            )
            .into());
    }
    profile.presence = None;
    let _waiting = barrier::announce_waiting(&root)?;
    let patience_for_a_job = Instant::now() + wait_for_others();
    let mut stopped = false;
    let _gate = barrier::until(&root, longest_wait_for_others(), || {
        let gate = barrier::exclusive(&root)?;
        let shared = match &gate {
            Some(_) => None,
            None => barrier::share(&root)?,
        };
        let may_look = gate.is_some() || shared.is_some();
        if may_look && is_readable(&path) && barrier::live_workers(&connect(&path)?)? {
            return if Instant::now() >= patience_for_a_job {
                Err(barrier::busy(language).into())
            } else {
                Ok(None)
            };
        }
        if gate.is_none() && may_look && !stopped {
            stopped = true;
            stop_what_can_start_over(&root);
        }
        if gate.is_some() && stopped {
            clear_what_it_left(&root);
        }
        Ok(gate)
    })?;
    let readable = is_readable(&path);
    check_backup(saved, language)?;
    let attachments = restored_attachment_source(saved)?;
    let staged = tempfile::NamedTempFile::new_in(&root).map_err(err)?;
    fs::copy(saved, staged.path()).map_err(err)?;
    staged.as_file().sync_all().map_err(err)?;
    if readable {
        merge_journal(&path, language)?;
    }
    let kept = backup::keep_replaced(&root, &path)?;
    restore_attachments(&root, attachments.as_ref())?;
    let moved = !readable && journal.exists();
    if moved {
        fs::rename(&journal, &kept).map_err(err)?;
    }
    if let Err(reason) = replace(staged, &path) {
        if moved {
            fs::rename(&kept, &journal).map_err(err)?;
        }
        return Err(reason);
    }
    remove_if_present(&journal)?;
    remove_if_present(&root.join("workspace.sqlite3-shm"))?;
    File::open(&root)
        .and_then(|dir| dir.sync_all())
        .map_err(err)?;
    backup::settled(&root);
    if let Err(error) = crate::storage::health::clear_after_restore(&root) {
        eprintln!("Could not clear the previous workspace integrity result: {error}");
    }
    Ok(())
}

#[cfg(test)]
#[path = "open_tests.rs"]
mod tests;
