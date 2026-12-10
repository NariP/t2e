use super::{
    download, err, media_host, prepare,
    queue::{self, Request},
    ProfileRoot, Result,
};
use crate::storage::media;
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use uuid::Uuid;
fn input(db: &Connection, r: &Request) -> Result<Value> {
    let mut refs = vec![];
    for item in &r.references {
        let size: usize = db
            .query_row(
                "SELECT size FROM media_objects WHERE digest=?",
                [&item.digest],
                |r| r.get::<_, u32>(0),
            )
            .map_err(err)? as usize;
        let mut bytes = Vec::with_capacity(size);
        for ix in 0..size.div_ceil(media::CHUNK) {
            bytes.extend(media::read_chunk(db, &r.thread, &item.digest, ix as i64)?)
        }
        refs.push(json!({"mime":queue::mime(&item.name).ok_or("Unknown media type")?,"data":STANDARD.encode(bytes)}));
    }
    Ok(
        json!({"prompt":r.prompt,"model":r.model,"duration":r.duration,"resolution":r.resolution,"ratio":r.ratio,"references":refs}),
    )
}
fn update(db: &Connection, id: &str, state: &str, why: &str, due: i64) -> Result<()> {
    db.execute(
        "UPDATE creative_jobs SET state=?,error=?,due=? WHERE id=?",
        params![state, why, due, id],
    )
    .map_err(err)?;
    Ok(())
}
fn save(
    db: &mut Connection,
    id: &str,
    r: &Request,
    urls: &Value,
    fetch: &mut impl FnMut(&str) -> Result<File>,
) -> Result<()> {
    let urls = urls
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 8)
        .ok_or("Invalid provider result list")?;
    let mut staged = vec![];
    let mut total = 0;
    for (i, url) in urls.iter().enumerate() {
        let url = url.as_str().ok_or("No download URL")?;
        let mut file = fetch(url)?;
        let ext = download::extension(&mut file, &r.kind)?;
        total += file.metadata().map_err(err)?.len();
        if total > 512 * 1024 * 1024 {
            return Err("Combined result files exceed 512 MB".into());
        }
        let name = format!("{}-{}-{}.{}", r.kind, &id[..8], i + 1, ext);
        staged.push((name, file));
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut names = vec![];
    for (name, file) in staged {
        let m = media::store_in(&tx, &r.thread, &name, file)?;
        tx.execute(
            "INSERT INTO creative_outputs(job,thread,digest,name) VALUES(?,?,?,?)",
            params![id, r.thread, m.digest, name],
        )
        .map_err(err)?;
        names.push(name);
    }
    tx.execute(
        "INSERT INTO messages(thread,role,body) VALUES(?,'assistant',?)",
        params![r.thread, format!("{} · {}", r.model, names.join(", "))],
    )
    .map_err(err)?;
    tx.execute(
        "UPDATE creative_jobs SET state='done',error='',outputs='[]' WHERE id=?",
        [id],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}
pub(super) fn tick(
    root: &ProfileRoot,
    now: i64,
    send: &mut impl FnMut(Value) -> Result<Value>,
    fetch: &mut impl FnMut(&str) -> Result<File>,
) -> Result<usize> {
    let mut db = media_host::db(&root.0)?;
    prepare(&db)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.0.join("creative-queue.lock"))
        .map_err(err)?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => return Ok(0),
        Err(e) => return Err(err(e)),
    }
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
            if save(&mut db, &id, &r, &parsed, fetch).is_err() {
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
            input(&db, &r)?
        } else {
            json!({"task":remote})
        };
        if submitting && db.execute("UPDATE creative_jobs SET state='submitting',error='',due=? WHERE id=? AND state='queued'",params![now,id]).map_err(err)? != 1 {continue;}
        let call = json!({"id":r.connector,"revision":r.revision,"action":if submitting{r.action()}else{"status"},"account":r.account,"requestId":request,"context":{"organization":r.organization},"confirmed":true,"mode":"ask","body":body});
        match send(call) {
            Ok(v) if v["state"] == "done" && v["urls"].is_array() => {
                db.execute("UPDATE creative_jobs SET state='saving',outputs=?,attempts=0,error='',due=? WHERE id=?",params![v["urls"].to_string(),now,id]).map_err(err)?;
            }
            Ok(v)
                if submitting
                    && v["task"]
                        .as_str()
                        .is_some_and(|s| !s.is_empty() && s.len() <= 120) =>
            {
                db.execute(
                    "UPDATE creative_jobs SET state='polling',remote=?,error='',due=? WHERE id=?",
                    params![v["task"].as_str(), now + 10, id],
                )
                .map_err(err)?;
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
    db.execute(
        "UPDATE creative_jobs SET state=?,due=?,attempts=attempts+1,error=? WHERE id=?",
        params![
            if attempts >= 8 { "blocked" } else { state },
            now + (15i64 << attempts.min(7)),
            error,
            id
        ],
    )
    .map_err(err)?;
    Ok(())
}
