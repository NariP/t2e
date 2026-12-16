use super::attachments::copy_checked;
use crate::storage::media;
use rusqlite::{params, OptionalExtension, Transaction};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::File,
    path::{Path, PathBuf},
};

pub(super) struct Output {
    org: String,
    job: String,
    session: Option<String>,
    name: String,
    file: PathBuf,
    digest: String,
}

impl Output {
    pub(super) fn org(&self) -> &str {
        &self.org
    }
}

pub(super) fn stage(
    source: &Path,
    staging: &Path,
    jobs: Vec<Value>,
    tasks: Vec<Value>,
) -> Result<(Vec<Output>, u64), String> {
    let mut sessions = BTreeMap::new();
    for t in tasks.iter().filter(|t| t["kind"] == "media_generation") {
        if let (Some(id), Some(scope)) = (t["id"].as_str(), t["scope"].as_str()) {
            if sessions.insert(id, scope).is_some() {
                return Err("Duplicate source generation job.".into());
            }
        }
    }
    let mut files = vec![];
    let mut skipped = 0;
    for job in jobs {
        let Some(outputs) = job["localOutputs"].as_array().filter(|o| !o.is_empty()) else {
            skipped += 1;
            continue;
        };
        let id = job["id"]
            .as_str()
            .filter(|id| uuid::Uuid::parse_str(id).is_ok())
            .ok_or("Invalid source generation task ID.")?;
        let org = job["org"]
            .as_str()
            .ok_or("Missing source generation organization.")?;
        for item in outputs {
            let name = Path::new(item["path"].as_str().ok_or("Missing generated filename.")?)
                .file_name()
                .and_then(|v| v.to_str())
                .ok_or("Missing generated filename.")?;
            let (stem, ext) = name
                .rsplit_once('.')
                .ok_or("Unsupported generated filename.")?;
            if stem.len() != 64
                || !stem.bytes().all(|b| b.is_ascii_hexdigit())
                || !matches!(
                    ext,
                    "png"
                        | "jpg"
                        | "jpeg"
                        | "gif"
                        | "webp"
                        | "avif"
                        | "bmp"
                        | "mp4"
                        | "webm"
                        | "mov"
                        | "mp3"
                        | "m4a"
                        | "ogg"
                        | "wav"
                        | "flac"
                )
            {
                return Err("Unsupported generated filename or media format.".into());
            }
            if let Some(url) = item["url"].as_str() {
                if format!("{:x}", Sha256::digest(url.as_bytes())) != stem {
                    return Err("A generated file does not match its original result ID.".into());
                }
            }
            let bytes = item["size"]
                .as_u64()
                .filter(|n| *n > 0)
                .ok_or("Invalid generated file size.")?;
            let file = staging.join(format!("generated-{}", files.len()));
            let hash = copy_checked(
                source,
                &["generated", org, id],
                name,
                bytes,
                100_000_000,
                &file,
            )?;
            let digest = hash.iter().map(|b| format!("{b:02x}")).collect::<String>();
            if item["sha256"].as_str() != Some(&digest) {
                return Err(format!(
                    "Restore the original generated file {name} with its matching SHA-256."
                ));
            }
            files.push(Output {
                org: org.into(),
                job: id.into(),
                session: sessions.get(id).map(|s| s.to_string()),
                name: name.into(),
                file,
                digest,
            });
        }
    }
    Ok((files, skipped))
}
pub(super) fn restore(
    tx: &Transaction,
    source: &rusqlite::Connection,
    files: &[Output],
    orgs: &BTreeMap<String, String>,
) -> Result<u64, String> {
    if files.is_empty() {
        return Ok(0);
    }
    crate::storage::creative::prepare(tx)?;
    let mut added = 0;
    for f in files {
        let org = orgs
            .get(&f.org)
            .ok_or("Choose a generation destination organization.")?;
        let original = if let Some(session) = &f.session {
            let thread = tx.query_row("SELECT t.id FROM migration_ids m JOIN threads t ON t.id=m.target JOIN spaces s ON s.id=t.space WHERE m.kind='session' AND m.source=? AND s.org=?",params![session,org],|r|r.get::<_,String>(0)).optional().map_err(|e|e.to_string())?;
            if thread.is_none() {
                let global:bool=source.query_row("SELECT EXISTS(SELECT 1 FROM workspace_entities t
                    JOIN workspace_entities p ON p.kind='project' AND p.id=json_extract(t.body,'$.projectId')
                    WHERE t.kind='session' AND t.id=? AND json_extract(t.body,'$.kind') IS NOT 'bot-chat'
                    AND json_extract(p.body,'$.assistant')=1 AND json_extract(p.body,'$.org')='all')",[session],|r|r.get(0)).map_err(|e|e.to_string())?;
                if !global {
                    return Err("The original generation conversation is missing from the selected organization.".into());
                }
            }
            thread
        } else {
            None
        };
        let thread = if let Some(original) = original {
            original
        } else {
            let space = super::workspace::organization_today(tx, org)?;
            let thread = super::workspace::target_id("generated-archive", org);
            tx.execute("INSERT OR IGNORE INTO threads(id,space,title) VALUES(?,?,'Imported generation results')",params![thread,space]).map_err(|e|e.to_string())?;
            let valid: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM threads WHERE id=? AND space=?)",
                    params![thread, space],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !valid {
                return Err("The generation archive belongs to another organization.".into());
            }
            thread
        };
        let key = format!("{}/{}/{}", f.org, f.job, f.name);
        let prior = tx
            .query_row(
                "SELECT target,digest FROM migration_ids WHERE kind='generated' AND source=?",
                [&key],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some((saved, digest)) = prior {
            if saved != thread || digest != f.digest.as_bytes() {
                return Err(
                    "An already imported generated result changed. Review the source backup."
                        .into(),
                );
            }
            continue;
        }
        let asset = media::store_in(
            tx,
            &thread,
            &f.name,
            File::open(&f.file).map_err(|e| e.to_string())?,
        )?;
        tx.execute(
            "INSERT INTO creative_outputs(job,thread,digest,name) VALUES(?,?,?,?)",
            params![
                super::workspace::target_id("generated-job", &format!("{}/{}", f.org, f.job)),
                thread,
                asset.digest,
                f.name
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO migration_ids(kind,source,target,digest) VALUES('generated',?,?,?)",
            params![key, thread, f.digest.as_bytes()],
        )
        .map_err(|e| e.to_string())?;
        added += 1;
    }
    Ok(added)
}
