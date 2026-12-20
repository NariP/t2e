use super::{err, Result, THREADS};
use rusqlite::{params, OptionalExtension, Transaction};

pub(super) enum Change<'a> {
    Draft {
        thread: &'a str,
        org: &'a str,
        input: &'a str,
        due: i64,
        created: i64,
    },
    Queue {
        input: &'a str,
        org: &'a str,
    },
    Submit {
        due: i64,
    },
    Poll {
        remote: &'a str,
        due: i64,
    },
    Save {
        outputs: &'a str,
        due: i64,
    },
    Done,
    Set {
        state: &'a str,
        error: &'a str,
        due: i64,
    },
    Retry {
        state: &'a str,
        error: &'a str,
        due: i64,
    },
    CancelVisible {
        org: &'a str,
        hidden: &'a str,
    },
    RetryVisible {
        org: &'a str,
        hidden: &'a str,
    },
}

pub(super) fn set_state(tx: &Transaction<'_>, id: &str, change: Change<'_>) -> Result<usize> {
    let terminal = match change {
        Change::Done => Some("done"),
        Change::Set { state, .. } | Change::Retry { state, .. }
            if matches!(state, "done" | "failed" | "uncertain" | "blocked") =>
        {
            Some(state)
        }
        _ => None,
    };
    let prior: Option<String> = if terminal.is_some() {
        tx.query_row("SELECT state FROM creative_jobs WHERE id=?", [id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(err)?
    } else {
        None
    };
    let visible = || format!("org=?1 AND thread_id IN (SELECT t.id {THREADS})");
    let changed = match change {
        Change::Draft { thread, org, input, due, created } => tx.execute(
            "INSERT INTO creative_jobs(id,thread_id,org,input,state,due,created_at) VALUES(?,?,?,?,'draft',?,?)",
            params![id,thread,org,input,due,created],
        ),
        Change::Queue { input, org } => tx.execute(
            "UPDATE creative_jobs SET state='queued',input=? WHERE id=? AND org=? AND state='draft'",
            params![input,id,org],
        ),
        Change::Submit { due } => tx.execute(
            "UPDATE creative_jobs SET state='submitting',error='',due=? WHERE id=? AND state='queued'",
            params![due,id],
        ),
        Change::Poll { remote, due } => tx.execute(
            "UPDATE creative_jobs SET state='polling',remote=?,error='',due=? WHERE id=?",
            params![remote,due,id],
        ),
        Change::Save { outputs, due } => tx.execute(
            "UPDATE creative_jobs SET state='saving',outputs=?,attempts=0,error='',due=? WHERE id=?",
            params![outputs,due,id],
        ),
        Change::Done => tx.execute(
            "UPDATE creative_jobs SET state='done',error='',outputs='[]' WHERE id=?", [id],
        ),
        Change::Set { state, error, due } => tx.execute(
            "UPDATE creative_jobs SET state=?,error=?,due=? WHERE id=?",
            params![state,error,due,id],
        ),
        Change::Retry { state, error, due } => tx.execute(
            "UPDATE creative_jobs SET state=?,due=?,attempts=attempts+1,error=? WHERE id=?",
            params![state,due,error,id],
        ),
        Change::CancelVisible { org, hidden } => tx.execute(
            &format!("UPDATE creative_jobs SET state='cancelled' WHERE {} AND id=?3 AND state='queued'", visible()),
            params![org,hidden,id],
        ),
        Change::RetryVisible { org, hidden } => tx.execute(
            &format!("UPDATE creative_jobs SET state=CASE WHEN remote!='' THEN 'polling' ELSE 'saving' END,
             due=unixepoch(),attempts=0,error='' WHERE {} AND id=?3 AND state='blocked' AND (remote!='' OR outputs!='[]')", visible()),
            params![org,hidden,id],
        ),
    }.map_err(err)?;
    if let (Some(old), Some(new)) = (prior, terminal) {
        if changed != 0 && old != new {
            receipt(tx, id, new)?;
        }
    }
    Ok(changed)
}

fn receipt(tx: &Transaction<'_>, id: &str, state: &str) -> Result<()> {
    let row: Option<(String, String, String)> = tx.query_row(
        "SELECT j.thread_id AS thread,j.error,coalesce((SELECT group_concat(name,', ') FROM creative_outputs WHERE job=j.id),j.outputs)
         FROM creative_jobs j JOIN threads t ON t.id=j.thread_id JOIN spaces s ON s.id=t.space_id
         WHERE j.id=? AND s.org=j.org",
        [id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).optional().map_err(err)?;
    let Some((thread, error, output)) = row else {
        return Ok(());
    };
    let detail = if state == "done" { &output } else { &error };
    let excerpt: String = detail
        .chars()
        .take_while(|ch| *ch != '\0')
        .take(2000)
        .collect();
    let summary = format!("Generation {state}: {excerpt}");
    tx.execute(
        "INSERT INTO async_results(thread_id,kind,target,summary) VALUES(?,'generation',?,?)
         ON CONFLICT(thread_id,kind,target) DO UPDATE SET summary=excluded.summary",
        params![thread, id, summary],
    )
    .map_err(err)?;
    if state != "done" {
        crate::workspace::messages::append_system(
            &tx,
            &thread,
            &format!("Generation {state}: {error}"),
        )
        .map_err(err)?;
    }
    Ok(())
}
