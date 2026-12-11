use crate::storage::media;
use rusqlite::{Connection, Transaction};
use rustix::fs::{openat, Mode, OFlags};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
struct Reference {
    id: String,
    name: String,
    size: u64,
}
#[derive(Clone)]
pub struct StagedAttachment {
    id: String,
    name: String,
    file: PathBuf,
    digest: [u8; 32],
}
pub type Attachments = BTreeMap<String, Vec<StagedAttachment>>;

fn copy(
    source: &Path,
    stage: &Path,
    project: &str,
    reference: &Reference,
    index: usize,
) -> Result<StagedAttachment, String> {
    if uuid::Uuid::parse_str(project).is_err() || uuid::Uuid::parse_str(&reference.id).is_err() {
        return Err("Invalid legacy attachment ID.".into());
    }
    let file = stage.join(format!("media-{index}"));
    let digest = copy_checked(
        source,
        &["attachments", project, &reference.id],
        &reference.name,
        reference.size,
        20 * 1024 * 1024,
        &file,
    )?;
    Ok(StagedAttachment {
        id: reference.id.clone(),
        name: reference.name.clone(),
        file,
        digest,
    })
}
pub(super) fn copy_checked(
    source: &Path,
    folders: &[&str],
    name: &str,
    size: u64,
    limit: u64,
    destination: &Path,
) -> Result<[u8; 32], String> {
    media::validate_name(name)?;
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let mut dir = File::open(source).map_err(|e| e.to_string())?;
    for part in folders {
        media::validate_name(part)?;
        dir = openat(&dir, *part, flags, Mode::empty())
            .map(File::from)
            .map_err(|_| format!("Restore the original folder for {name} before importing."))?;
    }
    let input = openat(
        &dir,
        name,
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK,
        Mode::empty(),
    )
    .map(File::from)
    .map_err(|_| format!("Restore the missing original file {name} before importing."))?;
    let meta = input.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() != size || size > limit {
        return Err(format!(
            "The file {name} does not match its backup metadata."
        ));
    }
    let mut output = File::create_new(destination).map_err(|e| e.to_string())?;
    let n = std::io::copy(&mut input.take(size + 1), &mut output).map_err(|e| e.to_string())?;
    if n != size {
        return Err(format!("The file {name} changed during preview."));
    }
    drop(output);
    let mut sha = Sha256::new();
    std::io::copy(
        &mut File::open(destination).map_err(|e| e.to_string())?,
        &mut sha,
    )
    .map_err(|e| e.to_string())?;
    Ok(sha.finalize().into())
}
pub fn prepare(source: &Path, stage: &Path, db: &Connection) -> Result<Attachments, String> {
    let mut statement=db.prepare("SELECT m.id,json_extract(s.body,'$.projectId'),json_extract(m.body,'$.attachments') FROM workspace_entities m LEFT JOIN workspace_entities s ON s.kind='session' AND s.id=substr(m.id,1,instr(m.id,'/')-1) WHERE m.kind='message' AND json_array_length(m.body,'$.attachments')>0 ORDER BY m.id").map_err(|e|e.to_string())?;
    let mut rows = statement.query([]).map_err(|e| e.to_string())?;
    let mut cache = BTreeMap::new();
    let mut messages = BTreeMap::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let message: String = row.get(0).map_err(|e| e.to_string())?;
        let project: String = row
            .get(1)
            .map_err(|_| "A message with an attachment has no original project.")?;
        let raw: String = row.get(2).map_err(|e| e.to_string())?;
        let refs: Vec<Reference> = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        let mut files = Vec::new();
        for item in refs {
            let index = cache.len();
            let key = (
                project.clone(),
                item.id.clone(),
                item.name.clone(),
                item.size,
            );
            let file = match cache.entry(key) {
                std::collections::btree_map::Entry::Occupied(found) => found.into_mut(),
                std::collections::btree_map::Entry::Vacant(slot) => {
                    slot.insert(copy(source, stage, &project, &item, index)?)
                }
            };
            files.push(file.clone());
        }
        messages.insert(message, files);
    }
    Ok(messages)
}

pub fn include_content(digest: &mut Sha256, items: &[StagedAttachment]) {
    for file in items {
        digest.update(file.digest);
    }
}
pub fn record(tx: &Transaction, message: &str, files: &[StagedAttachment]) -> Result<(), String> {
    let (session, _) = message
        .rsplit_once('/')
        .ok_or("A message has an invalid conversation key.")?;
    let thread = super::workspace::target_id("session", session);
    for (index, file) in files.iter().enumerate() {
        let source = format!("{message}/{index}/{}", file.id);
        let digest = file
            .digest
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let target = format!("{thread}/{digest}");
        tx.execute("INSERT INTO migration_ids(kind,source,target,digest) VALUES('attachmentReference',?,?,?) ON CONFLICT(kind,source) DO NOTHING",rusqlite::params![source,target,file.digest]).map_err(|e|e.to_string())?;
    }
    Ok(())
}
pub fn restore(
    tx: &Transaction,
    thread: &str,
    message: i64,
    items: &[StagedAttachment],
) -> Result<(), String> {
    for item in items {
        let stored = media::store_in(
            tx,
            thread,
            &item.name,
            File::open(&item.file).map_err(|e| e.to_string())?,
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO message_attachments(message,digest,name) VALUES(?,?,?)",
            rusqlite::params![message, stored.digest, item.name],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}
