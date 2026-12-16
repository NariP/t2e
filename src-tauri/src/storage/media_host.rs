use super::{lock, media, Maintenance, ProfileRoot, Result};
use rusqlite::Connection;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::{Seek, Write},
    path::Path,
    time::{Duration, Instant},
};
use tauri::State;
use tempfile::NamedTempFile;

#[derive(Default)]
pub(super) struct MediaState {
    uploads: HashMap<String, Upload>,
    review: Option<(String, media::Review)>,
}
struct Upload {
    file: NamedTempFile,
    thread: String,
    name: String,
    bytes: u64,
    updated: Instant,
}
pub(super) fn db(root: &Path) -> Result<Connection> {
    crate::workspace::model::database(root)
}
#[tauri::command(async)]
pub fn media_begin(
    root: State<ProfileRoot>,
    state: State<Maintenance>,
    thread: String,
    name: String,
) -> Result<String> {
    media::validate_name(&name)?;
    media::active(&db(&root.0)?, &thread)?;
    let group = root.0.join("managed").join("temp");
    fs::create_dir_all(&group).map_err(|e| e.to_string())?;
    if group.canonicalize().map_err(|e| e.to_string())? != group {
        return Err("Unsafe attachment staging folder".into());
    }
    let mut uploads = lock(&state.media)?;
    uploads
        .uploads
        .retain(|_, v| v.updated.elapsed() < Duration::from_secs(300));
    if uploads.uploads.len() >= 16 {
        return Err("Too many simultaneous uploads".into());
    }
    let file = tempfile::Builder::new()
        .prefix("upload-")
        .tempfile_in(group)
        .map_err(|e| e.to_string())?;
    file.as_file().lock_shared().map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    uploads.uploads.insert(
        id.clone(),
        Upload {
            file,
            thread,
            name,
            bytes: 0,
            updated: Instant::now(),
        },
    );
    Ok(id)
}
#[tauri::command(async)]
pub fn media_append(
    state: State<Maintenance>,
    id: String,
    offset: u64,
    bytes: Vec<u8>,
) -> Result<()> {
    if bytes.len() > media::CHUNK {
        return Err("Attachment chunk is too large".into());
    }
    let mut state = lock(&state.media)?;
    let upload = state.uploads.get_mut(&id).ok_or("Upload expired")?;
    if upload.bytes != offset {
        return Err("Attachment chunk is out of sequence".into());
    }
    upload.file.write_all(&bytes).map_err(|e| e.to_string())?;
    upload.bytes += bytes.len() as u64;
    upload.updated = Instant::now();
    Ok(())
}
#[tauri::command(async)]
pub fn media_finish(
    root: State<ProfileRoot>,
    state: State<Maintenance>,
    id: String,
    size: u64,
) -> Result<media::Media> {
    let mut upload = lock(&state.media)?
        .uploads
        .remove(&id)
        .ok_or("Upload expired")?;
    if upload.bytes != size {
        return Err("Incomplete attachment".into());
    }
    upload.file.rewind().map_err(|e| e.to_string())?;
    media::store(
        &mut db(&root.0)?,
        &upload.thread,
        &upload.name,
        upload.file.as_file_mut(),
    )
}
#[tauri::command(async)]
pub fn media_selection(
    root: State<ProfileRoot>,
    thread: String,
    item: Option<super::runner_files::Selected>,
    include: Option<bool>,
) -> Result<Vec<super::runner_files::Selected>> {
    let db = db(&root.0)?;
    media::active(&db, &thread)?;
    if let Some(f) = item {
        media::validate_name(&f.name)?;
        let args = rusqlite::params![thread, f.digest, f.name];
        if include == Some(true) {
            db.execute(
                "INSERT INTO media_drafts(thread,digest,name) VALUES(?,?,?) ON CONFLICT DO NOTHING",
                args,
            )
            .map_err(|e| e.to_string())?;
        } else {
            db.execute(
                "DELETE FROM media_drafts WHERE thread=? AND digest=? AND name=?",
                args,
            )
            .map_err(|e| e.to_string())?;
        }
    }
    let mut stmt = db
        .prepare("SELECT digest,name FROM media_drafts WHERE thread=? ORDER BY rowid")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([thread], |r| {
            Ok(super::runner_files::Selected {
                digest: r.get(0)?,
                name: r.get(1)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}
#[tauri::command(async)]
pub fn media_abort(state: State<Maintenance>, id: String) -> Result<()> {
    lock(&state.media)?.uploads.remove(&id);
    Ok(())
}
#[tauri::command(async)]
pub fn media_list(root: State<ProfileRoot>, thread: String) -> Result<Vec<media::Media>> {
    media::list(&db(&root.0)?, &thread)
}
#[tauri::command(async)]
pub fn media_chunk(
    root: State<ProfileRoot>,
    thread: String,
    digest: String,
    index: i64,
) -> Result<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(media::read_chunk(
        &db(&root.0)?,
        &thread,
        &digest,
        index,
    )?))
}
#[tauri::command(async)]
pub fn archived_report(root: State<ProfileRoot>) -> Result<Vec<media::Session>> {
    media::archived(&db(&root.0)?)
}
#[derive(Serialize)]
pub struct ArchiveReview {
    ticket: String,
    sessions: Vec<media::Session>,
    attachments: Vec<media::Media>,
}
#[tauri::command(async)]
pub fn archived_preview(
    root: State<ProfileRoot>,
    state: State<Maintenance>,
    selected: Vec<String>,
) -> Result<ArchiveReview> {
    let mut state = lock(&state.media)?;
    let db = db(&root.0)?;
    let tx = rusqlite::Transaction::new_unchecked(&db, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let review = media::plan_sessions(&tx, &selected)?;
    let ticket = uuid::Uuid::new_v4().to_string();
    state.review = Some((ticket.clone(), review.clone()));
    Ok(ArchiveReview {
        ticket,
        sessions: review.sessions,
        attachments: review.attachments,
    })
}
#[tauri::command(async)]
pub fn archived_clean(
    root: State<ProfileRoot>,
    state: State<Maintenance>,
    ticket: String,
) -> Result<()> {
    let _maintenance = super::maintenance::exclusive(&root.0)?;
    let mut state = lock(&state.media)?;
    if state.review.as_ref().is_none_or(|(id, _)| *id != ticket) {
        return Err("Review the selected sessions again".into());
    }
    let (_, review) = state.review.take().ok_or("Missing confirmation")?;
    drop(state);
    let mut db = db(&root.0)?;
    media::erase(&mut db, &review)?;
    db.execute_batch("VACUUM")
        .map_err(|e| format!("Sessions removed. Could not compact database: {e}"))
}
