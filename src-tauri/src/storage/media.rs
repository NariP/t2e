use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    io::{Read, Seek},
};
type Result<T> = std::result::Result<T, String>;
pub const CHUNK: usize = 256 * 1024;
use crate::err as error;

pub fn mime(name: &str) -> Option<&'static str> {
    let ext = std::path::Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    Some(match ext.as_str() {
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
        _ => return None,
    })
}
#[derive(Serialize, Clone, PartialEq, Eq, Debug)]
pub struct Media {
    pub digest: String,
    pub name: String,
    pub bytes: i64,
}
#[derive(Serialize, Clone, PartialEq, Eq, Debug)]
pub struct Session {
    pub id: String,
    pub title: String,
    pub bytes: i64,
}
#[derive(Serialize, Clone, PartialEq, Eq, Debug)]
pub struct Review {
    pub sessions: Vec<Session>,
    pub attachments: Vec<Media>,
    pub warnings: Vec<String>,
    pub revisions: Vec<String>,
}
pub fn validate_name(name: &str) -> Result<()> {
    if name.is_empty()
        || name.len() > 255
        || name.contains(['/', '\\'])
        || matches!(name, "." | "..")
        || name.chars().any(char::is_control)
    {
        Err("Invalid attachment filename".into())
    } else {
        Ok(())
    }
}
pub fn active(db: &Connection, id: &str) -> Result<()> {
    let available: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM threads WHERE id=? AND archived=0)",
            [id],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !available {
        return Err("Choose an active conversation".into());
    }
    Ok(())
}
pub(crate) struct ObjectWrites {
    _guard: crate::file_lock::FileLock,
    db: Connection,
}

impl ObjectWrites {
    pub(crate) fn open(workspace: &Connection) -> Result<Self> {
        let root = super::media_database::profile(workspace)?;
        Ok(Self {
            _guard: super::media_database::keep_objects(root)?,
            db: super::media_database::writer(root)?,
        })
    }
}

pub fn store(db: &mut Connection, id: &str, name: &str, input: impl Read + Seek) -> Result<Media> {
    let mut objects = ObjectWrites::open(db)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    active(&tx, id)?;
    let media = store_in(&tx, &mut objects, id, name, input)?;
    tx.commit().map_err(error)?;
    Ok(media)
}

pub(crate) fn store_in(
    tx: &rusqlite::Transaction<'_>,
    objects: &mut ObjectWrites,
    id: &str,
    name: &str,
    mut input: impl Read + Seek,
) -> Result<Media> {
    validate_name(name)?;
    input.rewind().map_err(error)?;
    let mut sha = Sha256::new();
    let bytes = std::io::copy(&mut input, &mut sha).map_err(error)?;
    let bytes = i64::try_from(bytes).map_err(error)?;
    let digest = format!("{:x}", sha.finalize());
    let media = objects
        .db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let added = media.execute(
        "INSERT INTO media_objects(digest,size,created_at) VALUES(?1,?2,?3) ON CONFLICT(digest) DO NOTHING",
        params![digest, bytes, crate::clock::now()],
    ).map_err(error)?;
    if added != 0 {
        input.rewind().map_err(error)?;
        let mut check = Sha256::new();
        let mut offset = 0;
        let mut sequence = 0i64;
        let mut chunk = vec![0u8; CHUNK];
        while offset < bytes {
            let limit = (bytes - offset).min(CHUNK as i64) as usize;
            input.read_exact(&mut chunk[..limit]).map_err(error)?;
            check.update(&chunk[..limit]);
            media
                .execute(
                    "INSERT INTO media_chunks(digest,sequence,data) VALUES(?,?,?)",
                    params![digest, sequence, &chunk[..limit]],
                )
                .map_err(error)?;
            offset += limit as i64;
            sequence += 1;
        }
        if input.read(&mut chunk[..1]).map_err(error)? != 0
            || format!("{:x}", check.finalize()) != digest
        {
            return Err("The attachment changed while it was being saved.".into());
        }
    } else {
        let size: i64 = media
            .query_row(
                "SELECT size FROM media_objects WHERE digest=?1",
                [&digest],
                |row| row.get(0),
            )
            .map_err(error)?;
        if size != bytes {
            return Err("An existing attachment failed size verification.".into());
        }
        media.execute("UPDATE media_objects SET unlinked_at=NULL WHERE digest=?1 AND unlinked_at IS NOT NULL", [&digest]).map_err(error)?;
    }
    media.commit().map_err(error)?;
    tx.execute(
        "INSERT OR IGNORE INTO media_links(thread_id,digest,name) VALUES(?,?,?)",
        params![id, digest, name],
    )
    .map_err(error)?;
    Ok(Media {
        digest,
        name: name.into(),
        bytes,
    })
}
pub fn list(db: &Connection, id: &str) -> Result<Vec<Media>> {
    let mut s=db.prepare("SELECT l.digest,l.name,o.size FROM media_links l JOIN media_store.media_objects o ON l.digest=o.digest WHERE l.thread_id=? ORDER BY l.rowid").map_err(error)?;
    let rows = s
        .query_map([id], |r| {
            Ok(Media {
                digest: r.get(0)?,
                name: r.get(1)?,
                bytes: r.get(2)?,
            })
        })
        .map_err(error)?;
    rows.collect::<rusqlite::Result<_>>().map_err(error)
}
pub(crate) fn linked_size(
    db: &Connection,
    thread: &str,
    digest: &str,
    name: &str,
) -> Result<Option<u32>> {
    db.query_row(
        "SELECT o.size FROM media_links l JOIN media_store.media_objects o ON o.digest=l.digest
         WHERE l.thread_id=?1 AND l.digest=?2 AND l.name=?3",
        params![thread, digest, name],
        |row| row.get(0),
    )
    .optional()
    .map_err(error)
}

pub fn read_chunk(db: &Connection, thread: &str, digest: &str, index: i64) -> Result<Vec<u8>> {
    db.query_row("SELECT data FROM media_store.media_chunks WHERE digest=?1 AND sequence=?2 AND EXISTS(SELECT 1 FROM media_links WHERE thread_id=?3 AND digest=?1)",params![digest,index,thread],|r|r.get(0)).optional().map_err(error)?.ok_or_else(||"Attachment is unavailable".into())
}
pub(super) fn archived(db: &Connection) -> Result<Vec<Session>> {
    let queued:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='creative_jobs')",[],|r|r.get(0)).map_err(error)?;
    let guard = if queued {
        " AND NOT EXISTS(SELECT 1 FROM creative_jobs g WHERE g.thread_id=t.id AND g.state IN ('queued','submitting','polling','saving','blocked','uncertain'))"
    } else {
        ""
    };
    let mut s=db.prepare(&format!("SELECT t.id,t.title,length(CAST(t.title AS BLOB))+length(CAST(t.draft AS BLOB))+COALESCE((SELECT sum(length(CAST(body AS BLOB))+length(CAST(feedback AS BLOB))) FROM messages m WHERE m.thread_id=t.id),0)+COALESCE((SELECT sum(length(CAST(text AS BLOB))) FROM deliveries d WHERE d.thread_id=t.id),0) FROM threads t WHERE t.archived=1 AND NOT EXISTS(SELECT 1 FROM deliveries d WHERE d.thread_id=t.id AND d.state='submitted'){guard} ORDER BY t.id")).map_err(error)?;
    let rows = s
        .query_map([], |r| {
            Ok(Session {
                id: r.get(0)?,
                title: r.get(1)?,
                bytes: r.get(2)?,
            })
        })
        .map_err(error)?;
    rows.collect::<rusqlite::Result<_>>().map_err(error)
}
pub fn plan_sessions(db: &Connection, selected: &[String]) -> Result<Review> {
    let cleanup = crate::organizations::project_git::cleanup(db, selected)?;
    review_sessions(db, selected, &cleanup)
}
fn review_sessions(
    db: &Connection,
    selected: &[String],
    cleanup: &crate::organizations::project_git::Cleanup,
) -> Result<Review> {
    let ids: BTreeSet<_> = selected.iter().collect();
    let sessions: Vec<_> = archived(db)?
        .into_iter()
        .filter(|s| ids.contains(&s.id))
        .collect();
    if ids.is_empty() || ids.len() != sessions.len() {
        return Err("Some sessions are no longer available for cleanup".into());
    }
    let mut candidates = std::collections::BTreeMap::new();
    for id in ids.iter() {
        for m in list(db, id)? {
            candidates.entry(m.digest.clone()).or_insert(m);
        }
    }
    let mut attachments = vec![];
    let mut refs = db
        .prepare("SELECT DISTINCT thread_id AS thread FROM media_links WHERE digest=?")
        .map_err(error)?;
    for (_hash, obj) in candidates {
        let owners = refs
            .query_map([&obj.digest], |r| r.get::<_, String>(0))
            .map_err(error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(error)?;
        if owners.iter().all(|id| ids.contains(id)) {
            attachments.push(obj);
        }
    }
    Ok(Review {
        warnings: cleanup.warnings.clone(),
        revisions: cleanup.revisions.clone(),
        sessions,
        attachments,
    })
}
pub fn erase(db: &mut Connection, review: &Review) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let selected = review
        .sessions
        .iter()
        .map(|s| s.id.clone())
        .collect::<Vec<_>>();
    let cleanup = crate::organizations::project_git::cleanup(&tx, &selected)?;
    if review_sessions(&tx, &selected, &cleanup)? != *review {
        return Err("Session references changed. Review cleanup again.".into());
    }
    for id in &selected {
        tx.execute("DELETE FROM threads WHERE id=? AND archived=1", [id])
            .map_err(error)?;
    }
    cleanup.execute()?;
    tx.commit().map_err(error)?;
    for id in selected {
        crate::agent_desktop::clear_thread(db.path(), &id);
    }
    Ok(())
}

pub fn usage(db: &Connection) -> Result<(u64, u64)> {
    let (sessions, attachments): (i64, i64) = db
        .query_row(
            "SELECT
 (SELECT coalesce(sum(length(CAST(title AS BLOB))+length(CAST(draft AS BLOB))),0) FROM threads)
 + (SELECT coalesce(sum(length(CAST(body AS BLOB))+length(CAST(feedback AS BLOB))),0) FROM messages)
 + (SELECT coalesce(sum(length(CAST(text AS BLOB))),0) FROM deliveries),
 (SELECT coalesce(sum(size),0) FROM media_store.media_objects)",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(error)?;
    Ok((
        u64::try_from(sessions).map_err(error)?,
        u64::try_from(attachments).map_err(error)?,
    ))
}
