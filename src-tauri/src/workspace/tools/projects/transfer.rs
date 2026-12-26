use super::{error, Result};
use crate::language::Language;
use rusqlite::{params, Connection};
use rustix::fs::CloneFlags;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    os::unix::fs::{symlink, MetadataExt},
    path::{Component, Path, PathBuf},
};

#[derive(Default)]
pub(super) struct Files {
    pub names: Vec<String>,
    pub bytes: u64,
    pub count: u64,
    pub stamp: String,
    pub warning: Option<String>,
}
impl Files {
    pub fn ensure_ready(&self, language: Language) -> Result<()> {
        if let Some(reason) = &self.warning {
            return Err(reason.clone());
        }
        if self.names.is_empty() {
            return Err(language
                .text("There are no files to move.", "옮길 파일이 없어요.")
                .into());
        }
        Ok(())
    }
}

fn busy(root: &Path, db: &Connection, source: &Path, language: Language) -> Result<Option<String>> {
    let servers = root.join("dev-servers");
    if servers.is_dir() {
        for entry in fs::read_dir(servers).map_err(error)? {
            let path = entry.map_err(error)?.path();
            if path.extension().is_none_or(|v| v != "json") || path.is_symlink() {
                continue;
            }
            let row: Value =
                serde_json::from_slice(&fs::read(path).map_err(error)?).map_err(error)?;
            let Some(cwd) = row["cwd"].as_str() else {
                continue;
            };
            let Some(pid) = row["pid"].as_u64().filter(|n| *n > 1) else {
                continue;
            };
            if Path::new(cwd)
                .canonicalize()
                .unwrap_or_else(|_| cwd.into())
                .starts_with(source)
                && std::process::Command::new("/bin/kill")
                    .args(["-0", &pid.to_string()])
                    .output()
                    .map_err(error)?
                    .status
                    .success()
            {
                return Ok(Some(
                    language
                        .text(
                            "A server is using this folder. Stop the server, then move it.",
                            "이 폴더를 쓰는 서버가 있어요. 서버를 멈춘 뒤 옮겨 주세요.",
                        )
                        .into(),
                ));
            }
        }
    }
    let inside = format!("n{}/", source.display());
    let open = std::process::Command::new("/usr/sbin/lsof")
        .args([
            "-nPw",
            "-Fn",
            "-u",
            &rustix::process::getuid().as_raw().to_string(),
        ])
        .args(["-p", &format!("^{}", std::process::id())])
        .output()
        .map_err(error)?;
    if String::from_utf8_lossy(&open.stdout)
        .lines()
        .any(|line| line.starts_with(&inside))
    {
        return Ok(Some(
            language
                .text(
                    "A program is using files in this folder. Move it after it finishes.",
                    "이 폴더의 파일을 쓰고 있는 프로그램이 있어요. 끝난 뒤 옮겨 주세요.",
                )
                .into(),
        ));
    }
    let unsupported = || language.text("This path isn't supported.", "지원하지 않는 경로예요.");
    let path = source.to_str().ok_or_else(unsupported)?;
    let url = url::Url::from_directory_path(source)
        .map_err(|_| language.text("This path isn't valid.", "잘못된 경로예요."))?;
    let scheduled:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM routines WHERE enabled=1 AND (instr(definition,?1)>0 OR instr(definition,?2)>0 OR instr(definition,?3)>0))",params![path,url.as_str().trim_end_matches('/'),path.strip_prefix("/private").unwrap_or(path)],|r|r.get(0)).map_err(error)?;
    Ok(scheduled.then(|| {
        language
            .text(
                "A scheduled task uses this path. Change the schedule, then move it.",
                "이 경로를 쓰는 예약 작업이 있어요. 예약을 변경한 뒤 옮겨 주세요.",
            )
            .into()
    }))
}

fn stays_inside(link: &Path, target: &Path, source: &Path) -> bool {
    if target.is_absolute() {
        return true;
    }
    let mut place = link.parent().unwrap_or(source).to_owned();
    for part in target.components() {
        match part {
            Component::ParentDir => {
                if place == source || !place.pop() {
                    return false;
                }
            }
            Component::Normal(name) => place.push(name),
            _ => {}
        }
    }
    true
}

fn scan(
    source: &Path,
    path: &Path,
    files: &mut Files,
    hash: &mut Sha256,
    language: Language,
) -> Result<()> {
    let meta = fs::symlink_metadata(path).map_err(error)?;
    hash.update(path.as_os_str().as_encoded_bytes());
    hash.update(meta.ino().to_le_bytes());
    hash.update(meta.mtime().to_le_bytes());
    hash.update(meta.mtime_nsec().to_le_bytes());
    if meta.is_dir() {
        for child in entries(path)? {
            scan(source, &child, files, hash, language)?;
        }
    } else if meta.is_file() {
        files.bytes += meta.len();
        files.count += 1;
        hash.update(meta.len().to_le_bytes());
    } else if meta.is_symlink() {
        let target = fs::read_link(path).map_err(error)?;
        hash.update(target.as_os_str().as_encoded_bytes());
        files.count += 1;
        if !stays_inside(path, &target, source) {
            files.warning = Some(
                language
                    .text(
                        "There is a link pointing outside the folder, so it can't be moved automatically.",
                        "폴더 밖을 가리키는 링크가 있어 자동으로 옮길 수 없어요.",
                    )
                    .into(),
            );
        }
    } else {
        files.warning = Some(
            language
                .text(
                    "There is a special file, so it can't be moved automatically.",
                    "특수 파일이 있어 자동으로 옮길 수 없어요.",
                )
                .into(),
        );
    }
    Ok(())
}

fn entries(path: &Path) -> Result<Vec<PathBuf>> {
    let mut items = fs::read_dir(path)
        .map_err(error)?
        .map(|e| e.map(|v| v.path()))
        .collect::<io::Result<Vec<_>>>()
        .map_err(error)?;
    items.sort();
    Ok(items)
}

pub(super) fn inspect(root: &Path, db: &Connection, thread: &str) -> Result<Files> {
    let language = Language::read(root);
    let mut files = Files::default();
    let source = root
        .canonicalize()
        .map_err(error)?
        .join("agent-home")
        .join(thread);
    if !source.try_exists().map_err(error)? {
        return Ok(files);
    }
    if !crate::workspace::scratch::safe_id(thread)
        || source.is_symlink()
        || root.join("agent-home").is_symlink()
    {
        files.warning = Some(
            language
                .text(
                    "Check where the chat folder is.",
                    "대화 폴더의 위치를 확인해 주세요.",
                )
                .into(),
        );
        return Ok(files);
    }
    let mut hash = Sha256::new();
    for path in entries(&source)? {
        let name = path.file_name().and_then(|s| s.to_str()).ok_or_else(|| {
            language.text(
                "This file name isn't supported.",
                "지원하지 않는 파일 이름이에요.",
            )
        })?;
        if path.is_symlink()
            && db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM project_transfers WHERE thread_id=? AND entry=?)",
                    params![thread, name],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(error)?
        {
            continue;
        }
        files.names.push(name.to_owned());
        scan(&source, &path, &mut files, &mut hash, language)?;
    }
    files.stamp = format!("{:x}", hash.finalize());
    if !files.names.is_empty() && files.warning.is_none() {
        files.warning = busy(root, db, &source.canonicalize().map_err(error)?, language)?;
    }
    Ok(files)
}

#[derive(Default)]
pub(super) struct Copies(Vec<(PathBuf, u64, u64)>);

impl Copies {
    fn remember(&mut self, path: &Path, meta: fs::Metadata) {
        self.0.push((path.to_owned(), meta.dev(), meta.ino()));
    }
    pub(super) fn rollback(self) {
        for (path, dev, ino) in self.0.into_iter().rev() {
            let Ok(meta) = path.symlink_metadata() else {
                continue;
            };
            if meta.dev() == dev && meta.ino() == ino {
                let result = if meta.is_dir() {
                    fs::remove_dir(path)
                } else {
                    fs::remove_file(path)
                };
                if let Err(e) = result {
                    eprintln!("Could not remove an incomplete copy: {e}");
                }
            }
        }
    }
}

fn copy(from: &Path, to: &Path, copies: &mut Copies) -> Result<()> {
    let meta = fs::symlink_metadata(from).map_err(error)?;
    if meta.is_dir() {
        fs::create_dir(to).map_err(error)?;
        copies.remember(to, to.symlink_metadata().map_err(error)?);
        for path in entries(from)? {
            copy(
                &path,
                &to.join(path.file_name().ok_or("Invalid file path.")?),
                copies,
            )?;
        }
    } else if meta.is_file() {
        use std::os::unix::fs::OpenOptionsExt;
        let mut input = fs::OpenOptions::new()
            .read(true)
            .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
            .open(from)
            .map_err(error)?;
        let dir = fs::File::open(to.parent().ok_or("Invalid file path.")?).map_err(error)?;
        let name = to.file_name().ok_or("Invalid file path.")?;
        if rustix::fs::fclonefileat(&input, &dir, name, CloneFlags::empty()).is_ok() {
            let copied = to.symlink_metadata().map_err(error)?;
            let size = copied.len();
            copies.remember(to, copied);
            if size != meta.len() {
                return Err("A file's size changed while copying.".into());
            }
            return Ok(());
        }
        let mut output = fs::File::create_new(to).map_err(error)?;
        copies.remember(to, output.metadata().map_err(error)?);
        if io::copy(&mut input, &mut output).map_err(error)? != meta.len() {
            return Err("A file's size changed while copying.".into());
        }
        output.set_permissions(meta.permissions()).map_err(error)?;
    } else if meta.is_symlink() {
        symlink(fs::read_link(from).map_err(error)?, to).map_err(error)?;
        copies.remember(to, to.symlink_metadata().map_err(error)?);
    } else {
        return Err("Special files can't be moved.".into());
    }
    Ok(())
}

pub(super) fn verified_copy(
    root: &Path,
    db: &Connection,
    thread: &str,
    target: &Path,
    stamp: &str,
    copies: &mut Copies,
) -> Result<Files> {
    let language = Language::read(root);
    let files = inspect(root, db, thread)?;
    files.ensure_ready(language)?;
    if files.stamp != stamp {
        return Err("The chat's files changed. Check them again.".into());
    }
    for name in &files.names {
        copy(
            &root.join("agent-home").join(thread).join(name),
            &target.join(name),
            copies,
        )?;
    }
    rustix::fs::sync();
    let mut copied = Files::default();
    scan(target, target, &mut copied, &mut Sha256::new(), language)?;
    if copied.warning.is_some() || (copied.count, copied.bytes) != (files.count, files.bytes) {
        return Err("The file count or size doesn't match. The originals were kept.".into());
    }
    let after = inspect(root, db, thread)?;
    after.ensure_ready(language)?;
    if after.stamp != stamp {
        return Err("Files changed while copying. The originals were kept.".into());
    }
    Ok(files)
}

pub(super) fn finish(
    tx: rusqlite::Transaction<'_>,
    root: &Path,
    thread: &str,
    target: &Path,
    project: &str,
    files: Files,
) -> Result<()> {
    let source = root
        .canonicalize()
        .map_err(error)?
        .join("agent-home")
        .join(thread);
    let backup = tempfile::tempdir_in(root).map_err(error)?.keep();
    let mut moved = Vec::new();
    let result = (|| {
        for name in &files.names {
            tx.execute(
                "INSERT INTO project_transfers(thread_id,entry,project_id) VALUES(?,?,?)",
                params![thread, name, project],
            )
            .map_err(error)?;
            let old = source.join(name);
            let saved = backup.join(name);
            fs::rename(&old, &saved).map_err(error)?;
            moved.push((old.clone(), saved));
            symlink(target.join(name), old).map_err(error)?;
        }
        tx.commit().map_err(error)
    })();
    if result.is_err() {
        for (old, saved) in moved.into_iter().rev() {
            if old.is_symlink() {
                fs::remove_file(&old).map_err(error)?
            }
            fs::rename(saved, old).map_err(error)?;
        }
    }
    if let Err(e) = fs::remove_dir_all(&backup) {
        eprintln!("project transfer cleanup: {e}")
    }
    result
}
