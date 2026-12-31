use super::{media, outputs, project_host::project_folder};
use crate::{language::Language, profile::ProfileRoot, workspace::model::database};
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::params;
use serde_json::Value;
use std::{
    fs,
    path::{Component, Path, PathBuf},
};
use tauri::State;
type Result<T> = std::result::Result<T, String>;
use crate::err;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize)]
pub struct ProjectArtifact {
    path: String,
    name: Option<String>,
    size: u64,
    kind: String,
    modified: i64,
    snapshot: outputs::Output,
}

#[tauri::command(async)]
pub fn project_artifacts(
    root: State<ProfileRoot>,
    project_id: String,
    date: String,
) -> Result<Vec<ProjectArtifact>> {
    artifact_rows(&root.0, &project_id, &date)
}
pub(crate) fn artifacts(root: &Path, project_id: &str, date: &str) -> Result<Vec<Value>> {
    artifact_rows(root, project_id, date)?
        .into_iter()
        .map(|row| serde_json::to_value(row).map_err(err))
        .collect()
}
fn artifact_rows(root: &Path, project_id: &str, date: &str) -> Result<Vec<ProjectArtifact>> {
    let folder = project_folder(root, project_id)?;
    let day = NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(err)?;
    let mut rows = Vec::new();
    for item in outputs::outputs(&folder)? {
        let path = folder.join(&item.name);
        let meta = match fs::symlink_metadata(&path) {
            Ok(v) if v.is_file() => v,
            Ok(_) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(err(e)),
        };
        let time: DateTime<Utc> = meta.modified().map_err(err)?.into();
        if time
            .with_timezone(&crate::clock::user_zone(root))
            .date_naive()
            == day
        {
            rows.push(ProjectArtifact {
                path: item.name.clone(),
                name: path.file_name().and_then(|s| s.to_str()).map(str::to_owned),
                size: item.bytes,
                kind: item.kind.clone(),
                modified: time.timestamp(),
                snapshot: item,
            });
        }
    }
    Ok(rows)
}
pub(crate) fn thread_folders(root: &Path, thread: &str) -> Result<Vec<PathBuf>> {
    let language = Language::read(root);
    let db = database(root)?;
    let space: String = crate::workspace::model::thread_space(&db, thread)
        .map_err(|_| language.text("This chat can't be found.", "대화를 찾을 수 없어요."))?;
    let mut nothing = PathBuf::new();
    let mut folders = conversation_folders(root, &space, thread, &mut nothing, language)?;
    let home = root.join("agent-home").join(thread);
    for (_, target) in transfers(&db, &home, &space, thread)? {
        folders.extend(target.parent().map(Path::to_path_buf));
    }
    Ok(folders)
}
fn transfers(
    db: &rusqlite::Connection,
    home: &Path,
    space: &str,
    thread: &str,
) -> Result<Vec<(PathBuf, PathBuf)>> {
    let mut redirected = vec![];
    let mut stmt=db.prepare("SELECT m.entry,p.path FROM project_transfers m JOIN spaces p ON p.id=m.project_id JOIN spaces s ON s.id=? AND s.org=p.org WHERE m.thread_id=? AND p.connected=1").map_err(err)?;
    for row in stmt
        .query_map(params![space, thread], |r| {
            Ok((
                r.get::<_, String>(0)?,
                PathBuf::from(r.get::<_, String>(1)?),
            ))
        })
        .map_err(err)?
    {
        let (name, base) = row.map_err(err)?;
        let link = home.join(&name);
        if crate::workspace::scratch::safe_id(&name)
            && link.is_symlink()
            && link
                .canonicalize()
                .is_ok_and(|actual| actual == base.join(&name))
        {
            redirected.push((link, base.join(name)));
        }
    }
    Ok(redirected)
}
fn conversation_folders(
    root: &Path,
    space: &str,
    thread: &str,
    requested: &mut PathBuf,
    language: Language,
) -> Result<Vec<PathBuf>> {
    let db = database(root)?;
    let source: Option<String> = db
        .query_row(
            "SELECT s.path FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=? AND t.space_id=? AND s.connected=1",
            params![thread, space],
            |r| r.get(0),
        )
        .map_err(|_| language.text("This chat can't be found.", "대화를 찾을 수 없어요."))?;
    let running = crate::organizations::project_git::run_directory(&db, thread, source.clone())
        .ok()
        .flatten();
    let home = root.join("agent-home").join(thread);
    let redirected = transfers(&db, &home, space, thread)?;
    for (link, target) in redirected {
        let canonical_parent = link
            .parent()
            .and_then(|p| p.canonicalize().ok())
            .and_then(|p| link.file_name().map(|name| p.join(name)));
        if let Some(rest) = std::iter::once(&link)
            .chain(canonical_parent.iter())
            .find_map(|alias| requested.strip_prefix(alias).ok())
        {
            *requested = if rest.as_os_str().is_empty() {
                target.clone()
            } else {
                target.join(rest)
            };
            return Ok(vec![target
                .parent()
                .ok_or(language.text("The target folder is missing.", "대상 폴더가 없어요."))?
                .to_owned()]);
        }
    }
    let mut folders: Vec<PathBuf> = running
        .into_iter()
        .chain(source)
        .map(PathBuf::from)
        .chain([home])
        .chain(crate::workspace::scratch::folder(root, thread).ok())
        .collect();
    folders.extend(delegated_folders(&db, space, thread)?);
    Ok(folders)
}
fn delegated_folders(db: &rusqlite::Connection, space: &str, thread: &str) -> Result<Vec<PathBuf>> {
    let mut stmt = db
        .prepare(
            "SELECT k.child_thread_id,s.path FROM tasks k JOIN threads t ON t.id=k.child_thread_id JOIN spaces s ON s.id=t.space_id
             WHERE k.parent_thread_id=?1 AND s.connected=1 AND s.path IS NOT NULL AND s.org=(SELECT org FROM spaces WHERE id=?2)
             ORDER BY k.rowid DESC LIMIT 40",
        )
        .map_err(err)?;
    let rows = stmt
        .query_map(params![thread, space], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut folders: Vec<PathBuf> = vec![];
    for (child, source) in rows {
        let running =
            crate::organizations::project_git::run_directory(db, &child, Some(source.clone()))
                .ok()
                .flatten();
        for folder in running.into_iter().chain([source]).map(PathBuf::from) {
            if !folders.contains(&folder) {
                folders.push(folder);
            }
        }
    }
    Ok(folders)
}
pub(crate) fn conversation_media(
    root: &Path,
    space: &str,
    thread: Option<&str>,
    path: &str,
) -> Result<(Vec<u8>, &'static str)> {
    let language = Language::read(root);
    let mut requested = PathBuf::from(path);
    if requested.is_absolute() {
        return read_resolved(&requested, language).or_else(|missing| {
            match kept_copy(root, &requested) {
                Some(kept) => read_resolved(&kept, language),
                None => Err(missing),
            }
        });
    }
    let folders = match thread {
        Some(thread) => conversation_folders(root, space, thread, &mut requested, language)?,
        None => vec![project_folder(root, space)?],
    };
    let requested = requested.as_path();
    let places: Vec<(PathBuf, &Path)> = folders
        .iter()
        .filter_map(|folder| {
            let real = folder.canonicalize().ok()?;
            let relative = if requested.is_absolute() {
                requested
                    .strip_prefix(folder)
                    .or_else(|_| requested.strip_prefix(&real))
                    .ok()?
            } else {
                requested
            };
            Some((real, relative))
        })
        .collect();
    let (folder, relative) = places
        .iter()
        .find(|(folder, relative)| folder.join(relative).exists())
        .or(places.first())
        .ok_or(language.text(
            "This file is outside this chat's folders.",
            "이 대화의 폴더 밖에 있는 파일입니다.",
        ))?;
    let inside = relative
        .components()
        .all(|c| matches!(c, Component::Normal(_)));
    if inside {
        return read_resolved(&folder.join(relative), language);
    }
    read_media(folder, relative, language)
}
fn kept_copy(root: &Path, requested: &Path) -> Option<PathBuf> {
    let trees = root.join("worktrees");
    let real = trees.canonicalize().ok()?;
    let inside = requested
        .strip_prefix(&trees)
        .or_else(|_| requested.strip_prefix(&real))
        .ok()?;
    let mut parts = inside.components();
    let Component::Normal(id) = parts.next()? else {
        return None;
    };
    let rest = parts.as_path();
    if rest.as_os_str().is_empty()
        || !rest
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return None;
    }
    let kept = real
        .join(format!("{}.kept", id.to_str()?))
        .canonicalize()
        .ok()?;
    let file = kept.join(rest).canonicalize().ok()?;
    file.starts_with(&kept).then_some(file)
}
fn read_resolved(path: &Path, language: Language) -> Result<(Vec<u8>, &'static str)> {
    let deleted = language.text("The file was deleted.", "파일이 지워졌어요.");
    let file = path.canonicalize().map_err(|_| deleted)?;
    let folder = file.parent().ok_or(deleted)?;
    let name = PathBuf::from(file.file_name().ok_or(deleted)?);
    read_media(folder, &name, language)
}
fn read_media(
    folder: &Path,
    relative: &Path,
    language: Language,
) -> Result<(Vec<u8>, &'static str)> {
    let item = outputs::describe(folder, relative)?;
    let mime = media::mime(&item.name).filter(|_| item.kind != "document");
    let Some(mime) = mime.filter(|_| item.bytes <= 64 * 1024 * 1024) else {
        return Err(language
            .text(
                "Open this file in Finder.",
                "이 파일은 Finder에서 열어 주세요.",
            )
            .into());
    };
    let mut bytes = Vec::with_capacity(item.bytes as usize);
    for i in 0..item.bytes.div_ceil(media::CHUNK as u64) {
        bytes.extend(outputs::read_chunk(folder, &item, i)?);
    }
    Ok((bytes, mime))
}
#[tauri::command(async)]
pub fn artifact_preview(
    root: State<ProfileRoot>,
    project_id: String,
    session_id: Option<String>,
    path: String,
) -> Result<tauri::ipc::Response> {
    conversation_media(&root.0, &project_id, session_id.as_deref(), &path)
        .map(|(bytes, _)| tauri::ipc::Response::new(bytes))
}
fn attachment_bytes(
    root: &ProfileRoot,
    project_id: &str,
    digest: &str,
    image_only: bool,
) -> Result<(Vec<u8>, &'static str)> {
    let language = Language::read(&root.0);
    let db = database(&root.0)?;
    let (thread,name,size):(String,String,i64)=db.query_row("SELECT l.thread_id,l.name,o.size FROM media_links l JOIN media_store.media_objects o ON o.digest=l.digest JOIN threads t ON t.id=l.thread_id WHERE t.space_id=? AND l.digest=? ORDER BY l.rowid LIMIT 1",params![project_id,digest],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|language.text("The attachment can't be found in this project.", "프로젝트에서 첨부 파일을 찾을 수 없어요."))?;
    let mime = media::mime(&name).ok_or(language.text(
        "This media format isn't supported.",
        "지원하지 않는 미디어 형식입니다.",
    ))?;
    if !(0..=64 * 1024 * 1024).contains(&size) || image_only && !mime.starts_with("image/") {
        return Err(language
            .text(
                "Check the attachment's type and size.",
                "첨부 파일의 종류나 크기를 확인해 주세요.",
            )
            .into());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    for i in 0..(size as usize).div_ceil(media::CHUNK) {
        bytes.extend(media::read_chunk(&db, &thread, digest, i as i64)?);
    }
    Ok((bytes, mime))
}
pub(crate) fn attachment(
    root: &ProfileRoot,
    project_id: &str,
    digest: &str,
    image_only: bool,
) -> Result<String> {
    let (bytes, mime) = attachment_bytes(root, project_id, digest, image_only)?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}
pub(super) fn save_download(
    folder: &Path,
    name: &str,
    bytes: &[u8],
    language: Language,
) -> Result<PathBuf> {
    let name = Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.chars().any(char::is_control))
        .ok_or(language.text("Check the file name.", "파일 이름을 확인해 주세요."))?;
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, format!(".{ext}")),
        _ => (name, String::new()),
    };
    fs::create_dir_all(folder).map_err(err)?;
    for n in 0..1000 {
        let candidate = match n {
            0 => folder.join(name),
            n => folder.join(format!("{stem} ({n}){ext}")),
        };
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(mut file) => {
                std::io::Write::write_all(&mut file, bytes).map_err(err)?;
                return Ok(candidate);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(err(e)),
        }
    }
    Err(language
        .text(
            "There are too many files with the same name.",
            "같은 이름의 파일이 너무 많아요.",
        )
        .into())
}
#[tauri::command(async)]
pub fn media_download(
    root: State<ProfileRoot>,
    project_id: String,
    session_id: Option<String>,
    path: Option<String>,
    attachment_id: Option<String>,
    name: String,
) -> Result<String> {
    let language = Language::read(&root.0);
    if crate::dev::isolated() || std::env::var_os("T2E_PROFILE_ROOT").is_some() {
        return Err(language
            .text(
                "An isolated profile doesn't save to the Downloads folder.",
                "격리된 프로필에서는 다운로드 폴더에 저장하지 않아요.",
            )
            .into());
    }
    let (bytes, _) = match (attachment_id, path) {
        (Some(id), _) => attachment_bytes(&root, &project_id, &id, false)?,
        (None, Some(path)) => {
            conversation_media(&root.0, &project_id, session_id.as_deref(), &path)?
        }
        (None, None) => {
            return Err(language
                .text(
                    "Couldn't find the file to save.",
                    "저장할 파일을 찾지 못했어요.",
                )
                .into())
        }
    };
    let home = std::env::var_os("HOME").ok_or(language.text(
        "Couldn't find the Downloads folder.",
        "다운로드 폴더를 찾지 못했어요.",
    ))?;
    let downloads = PathBuf::from(home).join("Downloads");
    let saved = save_download(&downloads, &name, &bytes, language)?;
    Ok(saved.to_string_lossy().into_owned())
}
#[tauri::command(async)]
pub fn attachment_image(
    root: State<ProfileRoot>,
    project_id: String,
    id: String,
) -> Result<String> {
    attachment(&root, &project_id, &id, true)
}
#[tauri::command(async)]
pub fn attachment_media(
    root: State<ProfileRoot>,
    project_id: String,
    id: String,
) -> Result<String> {
    attachment(&root, &project_id, &id, false)
}
