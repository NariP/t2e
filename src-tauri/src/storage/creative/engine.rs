use super::{
    download, err, media_host,
    queue::{self, Request},
    transition::{set_state, Change},
    Download, ProfileRoot, Result,
};
use crate::{artifacts::ResultSource, storage::media, workspace::transitions::immediate};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use uuid::Uuid;
fn seed(id: &str) -> u64 {
    u64::from_str_radix(id.get(..8).unwrap_or(""), 16).unwrap_or(0)
}
fn server(root: &ProfileRoot, r: &Request, location: &str) -> Option<ResultSource> {
    let item = crate::artifacts::handle(
        &root.0,
        json!({"op":"get","id":r.connector,"context":{"organization":r.org}}),
    )
    .ok()?;
    let manifest = &item["bundle"]["manifest"];
    let home = url::Url::parse(manifest["baseUrl"].as_str()?).ok()?;
    let engine = crate::artifacts::engine::for_manifest(manifest)?;
    let same = url::Url::parse(location).ok()?.origin() == home.origin();
    (engine.own_server && same).then(|| ResultSource {
        connector: r.connector.to_string(),
        organization: r.org.clone(),
        account: r.account().map(str::to_owned),
    })
}
fn input(db: &Connection, id: &str, r: &Request) -> Result<Value> {
    let mut refs = vec![];
    for item in &r.references {
        let size = media::linked_size(db, &r.thread_id, &item.digest, &item.name)?
            .ok_or("This reference is no longer in the conversation")? as usize;
        let mut bytes = Vec::with_capacity(size);
        for ix in 0..size.div_ceil(media::CHUNK) {
            bytes.extend(media::read_chunk(
                db,
                &r.thread_id,
                &item.digest,
                ix as i64,
            )?)
        }
        refs.push(json!({"mime":queue::mime(&item.name).ok_or("Unknown media type")?,"data":STANDARD.encode(bytes)}));
    }
    Ok(
        json!({"prompt":r.prompt,"model":r.model,"duration":r.duration,"resolution":r.resolution,"ratio":r.ratio,"references":refs,"seed":seed(id)}),
    )
}
fn update(db: &Connection, id: &str, state: &str, why: &str, due: i64) -> Result<()> {
    immediate(db, |tx| {
        set_state(
            tx,
            id,
            Change::Set {
                state,
                error: why,
                due,
            },
        )
    })?;
    Ok(())
}
fn save(
    root: &ProfileRoot,
    db: &mut Connection,
    id: &str,
    r: &Request,
    urls: &Value,
    fetch: &mut impl FnMut(&Download) -> Result<File>,
) -> Result<()> {
    let urls = urls
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 8)
        .ok_or("Invalid provider result list")?;
    let mut staged = vec![];
    let mut total = 0;
    for (i, url) in urls.iter().enumerate() {
        let url = url.as_str().ok_or("No download URL")?;
        let mut file = fetch(&Download {
            url: url.to_owned(),
            server: server(root, r, url),
        })?;
        let ext = download::extension(&mut file, &r.kind)?;
        total += file.metadata().map_err(err)?.len();
        if total > 512 * 1024 * 1024 {
            return Err("Combined result files exceed 512 MB".into());
        }
        let name = format!("{}-{}-{}.{}", r.kind, &id[..8], i + 1, ext);
        staged.push((name, file));
    }
    let shown = keep(root, db, r, &mut staged)?;
    let mut objects = media::ObjectWrites::open(db)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    for (name, file) in staged {
        let m = media::store_in(&tx, &mut objects, &r.thread_id, &name, file)?;
        tx.execute(
            "INSERT INTO creative_outputs(job,thread_id,digest,name) VALUES(?,?,?,?)",
            params![id, r.thread_id, m.digest, name],
        )
        .map_err(err)?;
    }
    crate::workspace::messages::append_assistant(
        &tx,
        &r.thread_id,
        &format!("{}\n\n{shown}", r.model),
    )
    .map_err(err)?;
    set_state(&tx, id, Change::Done)?;
    tx.commit().map_err(err)
}
fn keep(
    root: &ProfileRoot,
    db: &Connection,
    r: &Request,
    staged: &mut [(String, File)],
) -> Result<String> {
    use std::io::Seek;
    let folder = crate::storage::made_media::output_folder(&root.0, db, &r.thread_id)?;
    std::fs::create_dir_all(&folder).map_err(err)?;
    let mut shown = vec![];
    for (name, file) in staged {
        let mut draft = tempfile::NamedTempFile::new_in(&folder).map_err(err)?;
        file.rewind().map_err(err)?;
        std::io::copy(file, &mut draft).map_err(err)?;
        file.rewind().map_err(err)?;
        let path = folder.join(&name);
        if !path.try_exists().map_err(err)? {
            draft.persist_noclobber(&path).map_err(err)?;
        } else if !crate::storage::made_media::same_contents(draft.path(), &path).map_err(err)? {
            return Err("Another file already exists at the result path.".into());
        }
        let link = url::Url::from_file_path(&path).map_err(|()| "Invalid result path")?;
        let mark = if r.kind == "image" { "!" } else { "" };
        shown.push(format!("{mark}[{name}]({link})"));
    }
    Ok(shown.join("\n"))
}
pub(super) fn tick(
    root: &ProfileRoot,
    now: i64,
    send: &mut impl FnMut(Value) -> Result<Value>,
    fetch: &mut impl FnMut(&Download) -> Result<File>,
) -> Result<usize> {
    let mut db = media_host::db(&root.0)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.0.join("creative-queue.lock"))
        .map_err(err)?;
    let _lock = match crate::file_lock::FileLock::try_exclusive(lock) {
        Ok(held) => held,
        Err(std::fs::TryLockError::WouldBlock) => return Ok(0),
        Err(e) => return Err(err(e)),
    };
    let mut changed = 0;
    for id in queue::due(&db, now)? {
        let (state, raw, remote, outputs, attempts): (String, String, String, String, u32) = db
            .query_row(
                "SELECT state,input,remote,outputs,attempts FROM creative_jobs WHERE id=?",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(err)?;
        let r: Request = serde_json::from_str(&raw).map_err(err)?;
        if state == "submitting" {
            update(
                &db,
                &id,
                "uncertain",
                "Submission was interrupted. Check the provider before creating another request.",
                now,
            )?;
            changed += 1;
            continue;
        }
        if state != "saving" {
            let eligibility = r
                .visible(root, &db)
                .and_then(|()| r.source(root))
                .and_then(|m| r.validate(&db, &m, now));
            if eligibility.is_err() {
                update(
                    &db,
                    &id,
                    if state == "queued" {
                        "failed"
                    } else {
                        "blocked"
                    },
                    "The consent, account or conversation changed. Review its settings.",
                    now,
                )?;
                changed += 1;
                continue;
            }
        }
        if state == "saving" {
            let parsed: Value = serde_json::from_str(&outputs).map_err(err)?;
            if save(root, &mut db, &id, &r, &parsed, fetch).is_err() {
                retry(
                    &db,
                    &id,
                    if remote.is_empty() {
                        "saving"
                    } else {
                        "polling"
                    },
                    attempts,
                    now,
                    "Could not download verified media. Check the service and available storage.",
                )?;
            }
            changed += 1;
            continue;
        }
        let submitting = state == "queued";
        let request = if submitting {
            id.clone()
        } else {
            Uuid::new_v4().to_string()
        };
        let body = if submitting {
            input(&db, &id, &r)?
        } else {
            json!({"task":remote})
        };
        if submitting && immediate(&db, |tx| set_state(tx, &id, Change::Submit { due: now }))? != 1
        {
            continue;
        }
        let call = json!({"id":r.connector,"revision":r.revision,"action":if submitting{r.action()}else{"status"},"account":r.account(),"requestId":request,"context":{"organization":r.org},"confirmed":true,"mode":"ask","body":body});
        match send(call) {
            Ok(v) if v["state"] == "done" && v["urls"].is_array() => {
                let outputs = v["urls"].to_string();
                immediate(&db, |tx| {
                    set_state(
                        tx,
                        &id,
                        Change::Save {
                            outputs: &outputs,
                            due: now,
                        },
                    )
                })?;
            }
            Ok(v)
                if submitting
                    && v["task"]
                        .as_str()
                        .is_some_and(|s| !s.is_empty() && s.len() <= 120) =>
            {
                if let Some(remote) = v["task"].as_str() {
                    immediate(&db, |tx| {
                        set_state(
                            tx,
                            &id,
                            Change::Poll {
                                remote,
                                due: now + 10,
                            },
                        )
                    })?;
                }
            }
            Ok(v) if !submitting && v["state"] == "processing" => {
                db.execute(
                    "UPDATE creative_jobs SET error='',attempts=0,due=? WHERE id=?",
                    params![now + 15, id],
                )
                .map_err(err)?;
            }
            Ok(v) if v["state"] == "failed" => {
                update(
                    &db,
                    &id,
                    "failed",
                    "The provider reported a failed generation.",
                    now,
                )?;
            }
            _ if submitting => {
                update(&db,&id,"uncertain","Submission could not be confirmed. Check the provider before creating another request.",now)?;
            }
            _ => retry(
                &db,
                &id,
                "polling",
                attempts,
                now,
                "Could not read the generation status.",
            )?,
        }
        changed += 1;
    }
    Ok(changed)
}
fn retry(
    db: &Connection,
    id: &str,
    state: &str,
    attempts: u32,
    now: i64,
    error: &str,
) -> Result<()> {
    let state = if attempts >= 8 { "blocked" } else { state };
    let due = now + (15i64 << attempts.min(7));
    immediate(db, |tx| {
        set_state(tx, id, Change::Retry { state, error, due })
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::creative::queue::Reference;

    #[test]
    fn s7_creative_reads_reference_bytes_from_the_second_database() {
        let (_profile, mut db) = crate::test_support::profile_database();
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES('attachment','today','Fixture')",
            [],
        )
        .unwrap();
        let attachment = media::store(
            &mut db,
            "attachment",
            "fixture.png",
            std::io::Cursor::new(b"fixture"),
        )
        .unwrap();
        let request = Request {
            org: "personal".into(),
            thread_id: "attachment".into(),
            connector: Uuid::nil(),
            revision: 1,
            account: String::new(),
            kind: "image".into(),
            model: "auto".into(),
            prompt: "Synthetic image".into(),
            ratio: "1:1".into(),
            duration: 6,
            resolution: "720p".into(),
            schedule: 0,
            references: vec![Reference {
                digest: attachment.digest,
                name: attachment.name,
            }],
        };
        let rendered = input(&db, "fixture", &request).unwrap();
        assert_eq!(
            rendered["references"][0],
            json!({"mime":"image/png","data":"Zml4dHVyZQ=="})
        );
    }
}
