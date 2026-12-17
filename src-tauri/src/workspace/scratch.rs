use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Component, Path, PathBuf},
};

type Result<T> = std::result::Result<T, String>;
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(crate) const SCHEMA:&str="CREATE TABLE IF NOT EXISTS runner_scratch(thread TEXT PRIMARY KEY,due INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS runner_scratch_finished AFTER UPDATE OF state ON deliveries
WHEN NEW.state<>'submitted' BEGIN UPDATE runner_scratch SET due=unixepoch()+604800 WHERE thread=NEW.thread; END;";

pub(crate) fn safe_id(id: &str) -> bool {
    matches!(Path::new(id).components().next(),Some(Component::Normal(name)) if name==id)
}

fn folder_name(thread: &str) -> String {
    format!("{:x}", Sha256::digest(thread))[..12].to_owned()
}

fn base(root: &Path) -> PathBuf {
    let library = root
        .parent()
        .filter(|dir| dir.ends_with("Library/Application Support"))
        .and_then(Path::parent);
    match (library, root.file_name()) {
        (Some(library), Some(app)) => library.join("Caches").join(app).join("run"),
        _ => root.join("runner-tmp"),
    }
}

pub(crate) fn folder(root: &Path, thread: &str) -> Result<PathBuf> {
    let base = base(root);
    let path = base.join(folder_name(thread));
    if !safe_id(thread) || base.is_symlink() || path.is_symlink() {
        return Err("안전한 임시 폴더를 찾을 수 없어요.".into());
    }
    Ok(path)
}

fn cleanup_lock(root: &Path) -> Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .open(root.join("runner-scratch.lock"))
        .map_err(error)?;
    lock.lock().map_err(error)?;
    Ok(lock)
}

pub(super) fn prepare(root: &Path, thread: &str) -> Result<PathBuf> {
    let db = super::model::database(root)?;
    let _lock = cleanup_lock(root)?;
    let path = folder(root, thread)?;
    db.execute("INSERT INTO runner_scratch VALUES(?,unixepoch()+604800) ON CONFLICT(thread) DO UPDATE SET due=excluded.due",[thread]).map_err(error)?;
    fs::create_dir_all(&path).map_err(error)?;
    Ok(path)
}

fn prune(dir: &Path, links: &str) -> Result<()> {
    for entry in fs::read_dir(dir).map_err(error)? {
        let entry = entry.map_err(error)?;
        let path = entry.path();
        if entry.file_type().map_err(error)?.is_dir() {
            prune(&path, links)?;
            if fs::read_dir(&path).map_err(error)?.next().is_none() {
                fs::remove_dir(path).map_err(error)?
            }
        } else if !links.contains(path.to_string_lossy().as_ref())
            && !links.contains(entry.file_name().to_string_lossy().as_ref())
        {
            fs::remove_file(path).map_err(error)?;
        }
    }
    Ok(())
}

pub(crate) fn clean(root: &Path, db: &Connection, at: i64) -> Result<()> {
    let threads = db
        .prepare("SELECT thread FROM runner_scratch WHERE due<=?")
        .map_err(error)?
        .query_map([at], |r| r.get::<_, String>(0))
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    for thread in threads {
        let _lock = cleanup_lock(root)?;
        let changed = db
            .execute(
                "UPDATE runner_scratch SET due=?2+3600 WHERE thread=?1 AND due<=?2",
                params![thread, at],
            )
            .map_err(error)?;
        if changed == 0 {
            continue;
        }
        let active:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM deliveries WHERE thread=?1 AND state='submitted') OR EXISTS(SELECT 1 FROM followups WHERE thread=?1 AND state IN ('running','sending'))",[&thread],|r|r.get(0)).map_err(error)?;
        if !active {
            let dir = folder(root, &thread)?;
            if dir.try_exists().map_err(error)? {
                let mut links = String::new();
                let mut stmt=db.prepare("SELECT body FROM messages WHERE (thread=?1 OR instr(body,?2)>0) AND role IN ('assistant','system') UNION ALL SELECT items FROM bot_report_batches WHERE instr(items,?2)>0").map_err(error)?;
                for row in stmt
                    .query_map([&thread, &folder_name(&thread)], |r| r.get::<_, String>(0))
                    .map_err(error)?
                {
                    let body = row.map_err(error)?;
                    links
                        .push_str(&percent_encoding::percent_decode_str(&body).decode_utf8_lossy());
                    links.push('\n');
                }
                prune(&dir, &links)?;
                if fs::read_dir(&dir).map_err(error)?.next().is_none() {
                    fs::remove_dir(dir).map_err(error)?
                }
            }
            db.execute(
                "DELETE FROM runner_scratch WHERE thread=? AND due=?",
                params![thread, at + 3600],
            )
            .map_err(error)?;
        }
    }
    Ok(())
}
