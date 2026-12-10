use super::{media, outputs, project_host::project_folder};
use crate::{profile::ProfileRoot, workspace::model::database};
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{DateTime, Local, NaiveDate};
use rusqlite::params;
use serde_json::{json, Value};
use std::{fs, path::Path};
use tauri::State;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command(async)]
pub fn project_artifacts(
    root: State<ProfileRoot>,
    project_id: String,
    date: String,
) -> Result<Vec<Value>> {
    let folder = project_folder(&root.0, &project_id)?;
    let day = NaiveDate::parse_from_str(&date, "%Y-%m-%d").map_err(err)?;
    let mut rows = Vec::new();
    for item in outputs::outputs(&folder)? {
        let path = folder.join(&item.name);
        let meta = match fs::symlink_metadata(&path) {
            Ok(v) if v.is_file() => v,
            Ok(_) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(err(e)),
        };
        let time: DateTime<Local> = meta.modified().map_err(err)?.into();
        if time.date_naive() == day {
            rows.push(json!({"path":item.name,"name":path.file_name().and_then(|s|s.to_str()),"size":item.bytes,"kind":item.kind,"modified":time.timestamp(),"snapshot":item}));
        }
    }
    Ok(rows)
}
#[tauri::command(async)]
pub fn artifact_preview(
    root: State<ProfileRoot>,
    project_id: String,
    path: String,
) -> Result<tauri::ipc::Response> {
    let folder = project_folder(&root.0, &project_id)?;
    let requested = Path::new(&path);
    let rel = if requested.is_absolute() {
        requested
            .strip_prefix(&folder)
            .map_err(|_| "프로젝트 밖의 파일입니다.")?
    } else {
        requested
    };
    let item = outputs::describe(&folder, rel)?;
    if item.bytes > 64 * 1024 * 1024 || item.kind == "document" {
        return Err("이 파일은 Finder에서 열어 주세요.".into());
    }
    let mut bytes = Vec::with_capacity(item.bytes as usize);
    for i in 0..item.bytes.div_ceil(media::CHUNK as u64) {
        bytes.extend(outputs::read_chunk(&folder, &item, i)?);
    }
    Ok(tauri::ipc::Response::new(bytes))
}
fn attachment(
    root: &ProfileRoot,
    project_id: &str,
    digest: &str,
    image_only: bool,
) -> Result<String> {
    let db = database(&root.0)?;
    media::setup(&db)?;
    let (thread,name,size):(String,String,i64)=db.query_row("SELECT l.thread,l.name,o.size FROM media_links l JOIN media_objects o ON o.digest=l.digest JOIN threads t ON t.id=l.thread WHERE t.space=? AND l.digest=? ORDER BY l.rowid LIMIT 1",params![project_id,digest],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"프로젝트에서 첨부 파일을 찾을 수 없어요.")?;
    let ext = Path::new(&name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        _ => return Err("지원하지 않는 미디어 형식입니다.".into()),
    };
    if !(0..=64 * 1024 * 1024).contains(&size) || image_only && !mime.starts_with("image/") {
        return Err("첨부 파일의 종류나 크기를 확인해 주세요.".into());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    for i in 0..(size as usize).div_ceil(media::CHUNK) {
        bytes.extend(media::read_chunk(&db, &thread, digest, i as i64)?);
    }
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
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
