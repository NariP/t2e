use crate::workspace::{model::followups, Options};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::json;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
const READY:&str="SELECT j.id,g.state FROM run_jobs j JOIN creative_jobs g ON g.id=json_extract(j.subject,'$.id') JOIN threads t ON t.id=j.thread JOIN spaces s ON s.id=t.space AND g.org=s.org WHERE j.subject IS NOT NULL AND json_extract(j.subject,'$.kind')='generation' AND j.result IS NULL AND t.archived=0 AND s.connected=1 AND g.state IN ('done','failed','cancelled','uncertain','blocked')";
const BACKGROUND:&str="SELECT j.id,b.state,b.code FROM run_jobs j JOIN background_commands b ON b.id=json_extract(j.subject,'$.id') JOIN threads t ON t.id=j.thread JOIN spaces s ON s.id=t.space JOIN threads target ON target.id=b.thread JOIN spaces p ON p.id=target.space AND p.org=s.org WHERE j.subject IS NOT NULL AND json_extract(j.subject,'$.kind')='background' AND j.result IS NULL AND t.archived=0 AND s.connected=1 AND p.connected=1";
const PENDING:&str="SELECT w.followup,w.lease,f.thread FROM wait_resumes w JOIN followups f ON f.id=w.followup JOIN threads t ON t.id=f.thread JOIN spaces s ON s.id=t.space WHERE f.state IN ('ready','running') AND t.archived=0 AND s.connected=1";
pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS wait_resumes(job TEXT PRIMARY KEY REFERENCES run_jobs(id) ON DELETE CASCADE,options TEXT NOT NULL,followup INTEGER UNIQUE,lease INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS wait_group_items(job TEXT NOT NULL REFERENCES run_jobs(id) ON DELETE CASCADE,idx INTEGER NOT NULL,target TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',outcome TEXT,PRIMARY KEY(job,idx));",
    )
    .map_err(err)?;
    if exists(db, "followups")? {
        db.execute_batch(
            "CREATE TRIGGER IF NOT EXISTS wait_resumes_clear_deleted_followup AFTER DELETE ON followups
             BEGIN DELETE FROM wait_resumes WHERE followup=old.id; END;",
        )
        .map_err(err)?;
    }
    prune_completed(db)
}
fn prune_completed(db: &Connection) -> Result<()> {
    if !exists(db, "wait_resumes")? || !exists(db, "followups")? {
        return Ok(());
    }
    db.execute(
        "DELETE FROM wait_resumes WHERE followup IS NOT NULL AND NOT EXISTS(SELECT 1 FROM followups f WHERE f.id=wait_resumes.followup)",
        [],
    )
    .map_err(err)?;
    Ok(())
}
pub(super) fn seed_group(
    db: &Connection,
    job: &str,
    targets: &[super::core::WaitFor],
) -> Result<()> {
    db.execute("DELETE FROM wait_group_items WHERE job=?", [job])
        .map_err(err)?;
    for (idx, target) in targets.iter().enumerate() {
        db.execute(
            "INSERT INTO wait_group_items(job,idx,target,state,outcome) VALUES(?,?,?,'pending',NULL)",
            params![job, idx as i64, serde_json::to_string(target).map_err(err)?],
        )
        .map_err(err)?;
    }
    Ok(())
}
pub(super) fn remember(db: &Connection, job: &str, options: &Options) -> Result<()> {
    db.execute(
        "INSERT INTO wait_resumes(job,options) VALUES(?,?)",
        params![job, serde_json::to_string(options).map_err(err)?],
    )
    .map_err(err)?;
    Ok(())
}
pub(super) fn queue(db: &Connection, job: &str, thread: &str, summary: &str) -> Result<()> {
    let opt: Option<String> = db
        .query_row(
            "SELECT options FROM wait_resumes WHERE job=? AND followup IS NULL",
            [job],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    if let Some(options) = opt {
        let active:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND t.archived=0 AND s.connected=1)",[thread],|r|r.get(0)).map_err(err)?;
        if !active {
            return Ok(());
        }
        let text = format!(
            "Continue the prior request using this wait receipt as reference data: {}",
            json!({"result":summary})
        );
        let claim = followups::add(
            db,
            thread,
            &text,
            serde_json::from_str(&options).map_err(err)?,
        )?;
        prune_completed(db)?;
        db.execute(
            "UPDATE wait_resumes SET followup=? WHERE job=?",
            params![claim["id"].as_i64(), job],
        )
        .map_err(err)?;
    }
    Ok(())
}
fn exists(db: &Connection, table: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)",
        [table],
        |r| r.get(0),
    )
    .map_err(err)
}
pub(super) fn next(db: &Connection) -> Result<Option<i64>> {
    if exists(db, "run_jobs")?
        && exists(db, "creative_jobs")?
        && db
            .query_row(&format!("SELECT EXISTS({READY})"), [], |r| {
                r.get::<_, bool>(0)
            })
            .map_err(err)?
    {
        return Ok(Some(0));
    }
    let background = if exists(db, "run_jobs")? && exists(db, "background_commands")? {
        db.query_row(&format!("SELECT MIN(CASE WHEN state IN ('complete','failed','interrupted') THEN 0 ELSE ? END) FROM ({BACKGROUND})"),[super::core::now()+2],|r|r.get::<_,Option<i64>>(0)).map_err(err)?
    } else {
        None
    };
    if !exists(db, "wait_resumes")? {
        return Ok(background);
    }
    let resume = db
        .query_row(&format!("SELECT MIN(lease) FROM ({PENDING})"), [], |r| {
            r.get::<_, Option<i64>>(0)
        })
        .map_err(err)?;
    let group_timer = if exists(db, "run_jobs")? && exists(db, "wait_group_items")? {
        db.query_row(
            "SELECT MIN(CAST(json_extract(i.target,'$.at') AS INTEGER)) FROM wait_group_items i JOIN run_jobs j ON j.id=i.job WHERE i.state='pending' AND j.result IS NULL AND json_extract(i.target,'$.kind')='timer'",
            [],
            |r| r.get::<_, Option<i64>>(0),
        )
        .map_err(err)?
    } else {
        None
    };
    let group_bg = if exists(db, "run_jobs")?
        && exists(db, "wait_group_items")?
        && exists(db, "background_commands")?
    {
        db.query_row(
            "SELECT MIN(CASE WHEN b.state IN ('complete','failed','interrupted') THEN 0 ELSE ? END) FROM wait_group_items i JOIN run_jobs j ON j.id=i.job JOIN background_commands b ON b.id=json_extract(i.target,'$.id') WHERE i.state='pending' AND j.result IS NULL AND json_extract(i.target,'$.kind')='background'",
            [super::core::now() + 2],
            |r| r.get::<_, Option<i64>>(0),
        )
        .map_err(err)?
    } else {
        None
    };
    let group_gen = if exists(db, "run_jobs")?
        && exists(db, "wait_group_items")?
        && exists(db, "creative_jobs")?
    {
        let ready: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM wait_group_items i JOIN run_jobs j ON j.id=i.job JOIN creative_jobs g ON g.id=json_extract(i.target,'$.id') WHERE i.state='pending' AND j.result IS NULL AND json_extract(i.target,'$.kind')='generation' AND g.state IN ('done','failed','cancelled','uncertain','blocked'))",
                [],
                |r| r.get(0),
            )
            .map_err(err)?;
        ready.then_some(0)
    } else {
        None
    };
    Ok(background
        .into_iter()
        .chain(resume)
        .chain(group_timer)
        .chain(group_bg)
        .chain(group_gen)
        .min())
}
pub(super) fn collect(db: &Connection, now: i64) -> Result<()> {
    if exists(db, "background_commands")? {
        db.execute(&format!("WITH completed AS MATERIALIZED (SELECT * FROM ({BACKGROUND}) WHERE state IN ('complete','failed','interrupted')) UPDATE run_jobs SET result=(SELECT 'Background '||state||COALESCE(', exit '||code,'') FROM completed WHERE completed.id=run_jobs.id),record=json_set(record,'$.nextAt',?1) WHERE id IN (SELECT id FROM completed) AND deadline>?1"),[now]).map_err(err)?;
    }
    if exists(db, "creative_jobs")? {
        db.execute(&format!("WITH completed AS MATERIALIZED ({READY}) UPDATE run_jobs SET result='Generation '||(SELECT state FROM completed WHERE completed.id=run_jobs.id), record=json_set(record,'$.nextAt',?1) WHERE id IN (SELECT id FROM completed) AND deadline>?1"),[now]).map_err(err)?;
    }
    collect_groups(db, now)?;
    Ok(())
}
fn collect_groups(db: &Connection, now: i64) -> Result<()> {
    if !exists(db, "wait_group_items")? {
        return Ok(());
    }
    let mut touched = Vec::new();
    if exists(db, "background_commands")? {
        let mut st = db
            .prepare("SELECT i.job,i.idx,b.state,b.code FROM wait_group_items i JOIN run_jobs j ON j.id=i.job JOIN threads t ON t.id=j.thread JOIN spaces s ON s.id=t.space JOIN background_commands b ON b.id=json_extract(i.target,'$.id') JOIN threads target ON target.id=b.thread JOIN spaces p ON p.id=target.space AND p.org=s.org WHERE i.state='pending' AND j.result IS NULL AND t.archived=0 AND s.connected=1 AND p.connected=1 AND j.deadline>?1 AND b.state IN ('complete','failed','interrupted')")
            .map_err(err)?;
        let rows = st
            .query_map([now], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                ))
            })
            .map_err(err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?;
        drop(st);
        for (job, idx, state, code) in rows {
            let outcome = match code {
                Some(c) => format!("Background {state}, exit {c}"),
                None => format!("Background {state}"),
            };
            let item_state = if state == "complete" {
                "done"
            } else {
                "failed"
            };
            db.execute(
                "UPDATE wait_group_items SET state=?,outcome=? WHERE job=? AND idx=? AND state='pending'",
                params![item_state, outcome, job, idx],
            )
            .map_err(err)?;
            touched.push(job);
        }
    }
    if exists(db, "creative_jobs")? {
        let mut st = db
            .prepare("SELECT i.job,i.idx,g.state FROM wait_group_items i JOIN run_jobs j ON j.id=i.job JOIN threads t ON t.id=j.thread JOIN spaces s ON s.id=t.space JOIN creative_jobs g ON g.id=json_extract(i.target,'$.id') AND g.org=s.org WHERE i.state='pending' AND j.result IS NULL AND t.archived=0 AND s.connected=1 AND j.deadline>?1 AND g.state IN ('done','failed','cancelled','uncertain','blocked')")
            .map_err(err)?;
        let rows = st
            .query_map([now], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?;
        drop(st);
        for (job, idx, state) in rows {
            let outcome = format!("Generation {state}");
            let item_state = if state == "done" { "done" } else { "failed" };
            db.execute(
                "UPDATE wait_group_items SET state=?,outcome=? WHERE job=? AND idx=? AND state='pending'",
                params![item_state, outcome, job, idx],
            )
            .map_err(err)?;
            touched.push(job);
        }
    }
    let mut timer_st = db
        .prepare("SELECT i.job,i.idx FROM wait_group_items i JOIN run_jobs j ON j.id=i.job WHERE i.state='pending' AND j.result IS NULL AND j.deadline>?1 AND json_extract(i.target,'$.kind')='timer' AND CAST(json_extract(i.target,'$.at') AS INTEGER)<=?1")
        .map_err(err)?;
    let timers = timer_st
        .query_map([now], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(timer_st);
    for (job, idx) in timers {
        db.execute(
            "UPDATE wait_group_items SET state='done',outcome='Scheduled time reached' WHERE job=? AND idx=? AND state='pending'",
            params![job, idx],
        )
        .map_err(err)?;
        touched.push(job);
    }
    touched.sort();
    touched.dedup();
    for job in touched {
        super::core::evaluate_group(db, &job, now)?;
    }
    Ok(())
}
pub(super) fn dispatchable(db: &mut Connection, now: i64) -> Result<Vec<String>> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut stmt = tx
        .prepare(&format!(
            "SELECT DISTINCT thread FROM ({PENDING}) WHERE lease<=?"
        ))
        .map_err(err)?;
    let threads = stmt
        .query_map([now], |r| r.get(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<String>>>()
        .map_err(err)?;
    drop(stmt);
    tx.execute(&format!("UPDATE wait_resumes SET lease=?2 WHERE followup IN (SELECT followup FROM ({PENDING}) WHERE lease<=?1)"),params![now,now+120]).map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(threads)
}
