use super::{disk::Result, media::CHUNK};
use serde::{Deserialize, Serialize};
use std::{
    cmp::Reverse,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
};
use walkdir::WalkDir;
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Output {
    pub name: String,
    pub kind: String,
    pub bytes: u64,
    pub version: String,
}
pub(super) fn kind(relative: &Path) -> Option<&'static str> {
    match relative.extension()?.to_str()?.to_lowercase().as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif" | "bmp" => Some("image"),
        "mp4" | "webm" | "mov" => Some("video"),
        "mp3" | "flac" | "m4a" | "ogg" | "wav" => Some("audio"),
        "md" | "txt" | "pdf" | "html" | "csv" | "pptx" | "xlsx" => Some("document"),
        _ => None,
    }
}
fn visible(name: &std::ffi::OsStr) -> bool {
    let Some(s) = name.to_str() else { return false };
    !s.is_empty()
        && !s.starts_with('.')
        && !s.chars().any(char::is_control)
        && !matches!(
            s,
            "node_modules" | "target" | "dist" | "build" | "vendor" | "venv" | "__pycache__"
        )
}
fn snapshot(relative: &Path, meta: &fs::Metadata) -> Result<Output> {
    Ok(Output {
        name: relative.to_str().ok_or("Invalid filename")?.into(),
        bytes: meta.len(),
        kind: kind(relative).ok_or("Unknown material type")?.into(),
        version: format!(
            "{}:{}:{}:{}",
            meta.dev(),
            meta.ino(),
            meta.ctime(),
            meta.ctime_nsec()
        ),
    })
}
pub fn outputs(project: &Path) -> Result<Vec<Output>> {
    let root = project.canonicalize().map_err(|e| e.to_string())?;
    if root != project || !root.is_dir() {
        return Err("Project folder changed. Reconnect to continue.".into());
    }
    let walker = WalkDir::new(&root)
        .max_depth(12)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || visible(e.file_name()));
    let mut collected = vec![];
    for entry in walker.take(30_000) {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().is_file() {
            continue;
        }
        let relative = entry
            .path()
            .strip_prefix(&root)
            .map_err(|e| e.to_string())?;
        if kind(relative).is_none() {
            continue;
        }
        let m = entry.metadata().map_err(|e| e.to_string())?;
        collected.push((
            Reverse((m.mtime(), m.mtime_nsec())),
            snapshot(relative, &m)?,
        ));
    }
    collected.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.name.cmp(&b.1.name)));
    Ok(collected.into_iter().map(|(_, item)| item).collect())
}
pub(crate) fn describe(project: &Path, relative: &Path) -> Result<Output> {
    if relative.is_absolute()
        || relative
            .components()
            .any(|c| !matches!(c,Component::Normal(n) if visible(n)))
    {
        return Err("Invalid project result path".into());
    }
    let path = project.join(relative);
    if path.canonicalize().map_err(|e| e.to_string())? != path {
        return Err("Linked result path is unavailable".into());
    }
    let m = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
    if !m.is_file() {
        return Err("Select a regular file".into());
    }
    snapshot(relative, &m)
}
pub fn checked_path(project: &Path, item: &Output) -> Result<PathBuf> {
    let relative = Path::new(&item.name);
    if relative.is_absolute()
        || relative
            .components()
            .any(|c| !matches!(c,Component::Normal(n) if visible(n)))
    {
        return Err("Invalid project result path".into());
    }
    let file = project.join(relative);
    if file.canonicalize().map_err(|e| e.to_string())? != file {
        return Err("Linked result path is unavailable".into());
    }
    let m = fs::symlink_metadata(&file).map_err(|e| e.to_string())?;
    if !m.is_file() || snapshot(relative, &m)? != *item {
        return Err("Result changed. Refresh the project results.".into());
    }
    Ok(file)
}
pub fn read_chunk(project: &Path, item: &Output, index: u64) -> Result<Vec<u8>> {
    let path = checked_path(project, item)?;
    if item.kind == "document" {
        return Err("Open this document in Finder".into());
    }
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    if snapshot(
        Path::new(&item.name),
        &file.metadata().map_err(|e| e.to_string())?,
    )? != *item
    {
        return Err("Result changed".into());
    }
    let offset = index.checked_mul(CHUNK as u64).ok_or("Invalid offset")?;
    if offset >= item.bytes {
        return Err("Invalid chunk".into());
    }
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut chunk = Vec::with_capacity(CHUNK);
    file.take(CHUNK as u64)
        .read_to_end(&mut chunk)
        .map_err(|e| e.to_string())?;
    Ok(chunk)
}
