use super::{changed, error, required, rows, Result};
use crate::workspace::transitions::immediate;
use rusqlite::{params, Connection, OptionalExtension, ToSql, Transaction};
use serde_json::{json, Value};

pub(crate) enum TaskChange<'a> {
    Create {
        request: &'a str,
        parent: &'a str,
        child: &'a str,
        prompt: &'a str,
    },
    Reopen {
        child: &'a str,
    },
    RetryFlow {
        request: &'a str,
        child: &'a str,
        parent: &'a str,
        project: &'a str,
    },
    CloseRevision {
        key: &'a str,
        state: &'a str,
    },
    Abandon {
        child: &'a str,
        key: &'a str,
    },
    Cancel {
        key: &'a str,
    },
    CancelUndelivered {
        parent: &'a str,
        key: &'a str,
    },
    Report {
        child: &'a str,
        key: &'a str,
        state: &'a str,
    },
    FailOrphan {
        key: &'a str,
    },
    FailReady {
        key: &'a str,
    },
    FailStale {
        key: &'a str,
        at: i64,
    },
    Uncertain {
        child: &'a str,
    },
    Archive {
        cutoff: i64,
    },
}

pub(crate) struct ChangedTask {
    request: String,
    child: String,
    state: String,
    interrupted: bool,
    parent: String,
    prompt: String,
}

pub(crate) fn set_state(tx: &Transaction<'_>, change: TaskChange<'_>) -> Result<Vec<ChangedTask>> {
    let prior_orphan: Option<String> = if let TaskChange::FailOrphan { key } = change {
        tx.query_row("SELECT state FROM tasks WHERE request=?", [key], |r| {
            r.get(0)
        })
        .optional()
        .map_err(error)?
    } else {
        None
    };
    let write = |sql: &str, args: &[&dyn ToSql]| -> Result<Vec<ChangedTask>> {
        let mut stmt = tx.prepare(sql).map_err(error)?;
        let rows = stmt
            .query_map(args, |r| {
                Ok(ChangedTask {
                    request: r.get(0)?,
                    child: r.get(1)?,
                    state: r.get(2)?,
                    interrupted: r.get(3)?,
                    parent: r.get(4)?,
                    prompt: r.get(5)?,
                })
            })
            .map_err(error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)
    };
    let rows = match change {
        TaskChange::Create { request, parent, child, prompt } => return write(
            "INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES(?,?,?,?) RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![request,parent,child,prompt]),
        TaskChange::Reopen { child } => write(
            "UPDATE tasks SET state='ready',finished=NULL WHERE child_thread_id=? RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![child]),
        TaskChange::RetryFlow { request, child, parent, project } => write(
            "UPDATE tasks SET request=?1,state='ready',finished=NULL WHERE child_thread_id=?2 AND parent_thread_id=?3 AND state IN ('failed','uncertain')
             AND EXISTS(SELECT 1 FROM threads WHERE id=?2 AND space_id=?4 AND archived=0) RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![request,child,parent,project]),
        TaskChange::CloseRevision { key, state } => write(
            "UPDATE tasks SET state=?2,finished=unixepoch(),settled_at=NULL,settled_by_bot=0,settled_note='',leftover_tracked=1 WHERE state='ready'
             AND child_thread_id=(SELECT child_thread_id AS child FROM task_continuations WHERE delivery=?1)
             AND NOT EXISTS(SELECT 1 FROM deliveries d WHERE d.thread_id=tasks.child_thread_id AND d.state='submitted')
             AND NOT EXISTS(SELECT 1 FROM task_continuations k JOIN followups f ON f.request=k.delivery
                 WHERE k.child_thread_id=tasks.child_thread_id AND f.state IN ('ready','sending','held','running')) RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![key,state]),
        TaskChange::Abandon { child, key } => write(
            "UPDATE tasks SET state='failed',finished=unixepoch() WHERE child_thread_id=? AND request=? AND state='ready'
             AND NOT EXISTS(SELECT 1 FROM deliveries WHERE deliveries.request=tasks.request) RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![child,key]),
        TaskChange::Cancel { key } => write(
            "UPDATE tasks SET state='cancelled',finished=unixepoch() WHERE request=? AND state='ready' RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![key]),
        TaskChange::CancelUndelivered { parent, key } => write(
            "UPDATE tasks SET state='cancelled',finished=unixepoch() WHERE parent_thread_id=? AND request=? AND state='ready'
             AND NOT EXISTS(SELECT 1 FROM deliveries WHERE deliveries.request=tasks.request) RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![parent,key]),
        TaskChange::Report { child, key, state } => write(
            "UPDATE tasks SET state=CASE WHEN requeued THEN 'ready' ELSE ?1 END,finished=CASE WHEN requeued THEN NULL ELSE unixepoch() END,settled_at=NULL,settled_by_bot=0,settled_note='',leftover_tracked=1
             FROM (SELECT EXISTS(SELECT 1 FROM task_continuations k JOIN followups f ON f.request=k.delivery
                 WHERE k.child_thread_id=?3 AND f.state IN ('ready','sending','held')) AS requeued)
             WHERE child_thread_id=?3 AND state='ready' AND NOT EXISTS(
                 SELECT 1 FROM bot_design_reviews WHERE (design_thread_id=?3 OR review_thread_id=?3)
                 AND state IN ('checking','fixing') AND active<>?2)
             AND (request=?2 OR EXISTS(SELECT 1 FROM task_continuations WHERE child_thread_id=?3 AND delivery=?2)) RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,coalesce((SELECT prompt FROM task_continuations WHERE child_thread_id=?3 AND delivery=?2),prompt)",
            params![state,key,child]),
        TaskChange::FailOrphan { key } => write(
            "UPDATE tasks SET state='failed',interrupted=1,finished=unixepoch() WHERE request=? RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![key]),
        TaskChange::FailReady { key } => write(
            "UPDATE tasks SET state='failed',finished=unixepoch() WHERE request=? AND state='ready' RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![key]),
        TaskChange::FailStale { key, at } => write(
            "UPDATE tasks SET state='failed',interrupted=1,finished=?2 WHERE request=?1 AND state='ready' RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![key,at]),
        TaskChange::Uncertain { child } => write(
            "UPDATE tasks SET state='uncertain',finished=unixepoch() WHERE child_thread_id=? AND state='ready' RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![child]),
        TaskChange::Archive { cutoff } => write(
            "UPDATE tasks SET state='archived' WHERE state='done' AND finished<=?
             AND EXISTS(SELECT 1 FROM threads t WHERE t.id=tasks.child_thread_id AND t.archived=1) RETURNING request,child_thread_id,state,interrupted=1,parent_thread_id,prompt", params![cutoff]),
    }?;
    for row in &rows {
        if matches!(row.state.as_str(), "failed" | "cancelled")
            && prior_orphan.as_deref() != Some(row.state.as_str())
        {
            cancel_pending(tx, &row.child)?;
        }
        if row.state == "ready" && row.interrupted {
            tx.execute(
                "UPDATE tasks SET interrupted=0 WHERE request=?",
                [&row.request],
            )
            .map_err(error)?;
        }
    }
    Ok(rows)
}

fn cancel_pending(tx: &Transaction<'_>, child: &str) -> Result<()> {
    use super::decisions::{self, Settlement};
    decisions::settle(tx, Settlement::CancelThread, [child])?;
    tx.execute(
        "DELETE FROM bot_receipts WHERE child_thread_id=? AND state='waiting'",
        [child],
    )
    .map_err(error)?;
    Ok(())
}

pub(super) enum Archive<'a> {
    Set { id: &'a str, archived: bool },
    Task { parent: &'a str, child: &'a str },
    Due { cutoff: i64 },
}

pub(super) struct ArchiveOutcome {
    pub changed: usize,
    archived: Vec<String>,
}

pub(super) fn set_archived(tx: &Transaction<'_>, change: Archive<'_>) -> Result<ArchiveOutcome> {
    let was_archived = if let Archive::Set { id, .. } = change {
        tx.query_row("SELECT archived=0 FROM threads WHERE id=?", [id], |r| {
            r.get::<_, bool>(0)
        })
        .optional()
        .map_err(error)?
        .is_some_and(|was_open| !was_open)
    } else {
        false
    };
    let apply = |sql: &str, args: &[&dyn ToSql]| -> Result<Vec<(String, bool)>> {
        let mut stmt = tx.prepare(sql).map_err(error)?;
        let rows = stmt
            .query_map(args, |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)
    };
    let rows = match change {
        Archive::Set { id, archived } => apply(
            "UPDATE threads SET archived=?1 WHERE id=?2 AND (?1=0 OR NOT EXISTS(SELECT 1 FROM deliveries WHERE thread_id=?2 AND state='submitted')) RETURNING id,archived=1", params![archived,id]),
        Archive::Task { parent, child } => apply(
            "UPDATE threads SET archived=1 WHERE id=?2 AND archived=0
             AND EXISTS(SELECT 1 FROM tasks WHERE parent_thread_id=?1 AND child_thread_id=?2 AND state IN ('failed','cancelled'))
             AND NOT EXISTS(SELECT 1 FROM deliveries WHERE thread_id=?2 AND state='submitted') RETURNING id,archived=1", params![parent,child]),
        Archive::Due { cutoff } => apply(
            &format!("UPDATE threads SET archived=1 WHERE archived=0 AND id IN (SELECT child_thread_id AS child FROM tasks WHERE state='done' AND finished<=? AND NOT({RESTING})) RETURNING id,archived=1"), params![cutoff]),
    }?;
    if !was_archived {
        for (id, archived) in &rows {
            if *archived
                && tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM tasks WHERE child_thread_id=?)",
                        [id],
                        |r| r.get::<_, bool>(0),
                    )
                    .map_err(error)?
            {
                cancel_pending(tx, id)?;
            }
        }
    }
    Ok(ArchiveOutcome {
        changed: rows.len(),
        archived: rows
            .into_iter()
            .filter_map(|(id, archived)| archived.then_some(id))
            .collect(),
    })
}
pub(super) fn close_left_decisions(db: &Connection) -> Result<()> {
    use super::decisions::{self, Settlement};
    crate::workspace::transitions::immediate(db, |tx| {
        decisions::settle(tx, Settlement::ExpireTaskLiveCards, [])?;
        tx.execute(
            "DELETE FROM live_decisions WHERE decision_id IN (SELECT d.id FROM thread_decisions d JOIN tasks k ON k.child_thread_id=d.thread_id)",
            [],
        )
        .map_err(error)?;
        decisions::settle(tx, Settlement::CancelClosedTasks, [])?;
        tx.execute("DELETE FROM bot_receipts WHERE state='waiting' AND child_thread_id IN (
            SELECT k.child_thread_id AS child FROM tasks k JOIN threads t ON t.id=k.child_thread_id WHERE t.archived=1 OR k.state IN ('failed','cancelled'))", []).map_err(error)?;
        Ok(())
    })
}
pub fn create(
    db: &Connection,
    parent: &str,
    project: &str,
    text: &str,
    key: &str,
) -> Result<Value> {
    immediate(db, |tx| create_in_tx(tx, parent, project, text, key))
}
pub(crate) fn create_in_tx(
    db: &Transaction<'_>,
    parent: &str,
    project: &str,
    text: &str,
    key: &str,
) -> Result<Value> {
    let text = required(text, 20000)?;
    required(key, 128)?;
    if db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM task_continuations WHERE request=?)",
            [key],
            |r| r.get::<_, bool>(0),
        )
        .map_err(error)?
    {
        return Err("Task identifier was already used.".into());
    }
    let existing:Option<(String,String,String,String)>=db.query_row("SELECT child_thread_id AS child,parent_thread_id AS parent,space_id AS space,prompt FROM tasks JOIN threads ON threads.id=tasks.child_thread_id WHERE request=?",[key],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(error)?;
    if let Some((id, from, target, prompt)) = existing {
        if from != parent || target != project || prompt != text {
            return Err("Task identifier was already used.".into());
        }
        return Ok(json!({"id":id}));
    }
    let (space,kind,org):(String,String,String)=db.query_row("SELECT s.id,s.kind,s.org FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=? AND t.archived=0 AND s.connected=1",[parent],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(error)?;
    let allowed:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM spaces WHERE kind='project' AND id=?1 AND connected=1 AND (org=?2 OR ?3='today'))",params![project,org,space],|r|r.get(0)).map_err(error)?;
    if !allowed {
        return Err("Choose a project in the active scope.".into());
    }
    if kind == "bot" {
        check_bot(db, &space, &org, project, "")?;
    }
    let title: String = text
        .lines()
        .next()
        .unwrap_or(text)
        .chars()
        .take(100)
        .collect();
    let id: String = db
        .query_row(
            "INSERT INTO threads(space_id,title,draft) VALUES(?,?,?) RETURNING id",
            params![project, title, text],
            |r| r.get(0),
        )
        .map_err(error)?;
    set_state(
        db,
        TaskChange::Create {
            request: key,
            parent,
            child: &id,
            prompt: text,
        },
    )?;
    Ok(json!({"id":id}))
}
pub(crate) const BOT_AT_CAPACITY: &str = "This bot already has three active assignments.";
fn check_bot(db: &Connection, space: &str, org: &str, project: &str, except: &str) -> Result<()> {
    let paused: bool = db
        .query_row(
            "SELECT EXISTS(SELECT bot_id AS bot FROM bot_renderer_settings WHERE paused=1 AND bot_id=?)",
            [space],
            |r| r.get(0),
        )
        .map_err(error)?;
    if paused {
        return Err("This bot is paused. Resume it before handing off work.".into());
    }
    if !crate::today::bots::covers(db, space, org, project)? {
        return Err("This project is outside the bot’s approved scope.".into());
    }
    let count:i64=db.query_row("SELECT count(*) FROM tasks JOIN threads ON tasks.parent_thread_id=threads.id WHERE threads.space_id=? AND state='ready' AND child_thread_id<>?",params![space,except],|r|r.get(0)).map_err(error)?;
    if count >= 3 {
        return Err(BOT_AT_CAPACITY.into());
    }
    Ok(())
}
pub(super) fn retry_revision(
    db: &Transaction<'_>,
    child: &str,
    old: &str,
    new: &str,
) -> Result<()> {
    let target: Option<(String, String, String)> = db
        .query_row(
            "SELECT b.id,b.org,s.id FROM task_continuations k JOIN tasks a ON a.child_thread_id=k.child_thread_id
        JOIN threads p ON p.id=a.parent_thread_id JOIN spaces b ON b.id=p.space_id
        JOIN threads c ON c.id=k.child_thread_id JOIN spaces s ON s.id=c.space_id
        WHERE k.delivery=? AND k.child_thread_id=? AND b.connected=1 AND s.connected=1 AND b.org=s.org",
            params![old, child],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(error)?;
    if let Some((bot, org, project)) = target {
        check_bot(db, &bot, &org, &project, child)?;
        db.execute(
            "UPDATE task_continuations SET delivery=? WHERE delivery=?",
            params![new, old],
        )
        .map_err(error)?;
        set_state(db, TaskChange::Reopen { child })?;
    }
    Ok(())
}
pub(super) fn close_revision(db: &Transaction<'_>, key: &str, state: &str) -> Result<()> {
    set_state(db, TaskChange::CloseRevision { key, state })?;
    Ok(())
}
#[cfg(test)]
pub(crate) fn resume(
    db: &Connection,
    bot: &str,
    project: &str,
    child: &str,
    text: &str,
    key: &str,
) -> Result<Value> {
    immediate(db, |tx| resume_in_tx(tx, bot, project, child, text, key))
}
pub(crate) fn resume_in_tx(
    db: &Transaction<'_>,
    bot: &str,
    project: &str,
    child: &str,
    text: &str,
    key: &str,
) -> Result<Value> {
    let text = required(text, 20000)?;
    required(key, 128)?;
    let org:String=db.query_row("SELECT b.org FROM tasks k JOIN threads p ON p.id=k.parent_thread_id
        JOIN spaces b ON b.id=p.space_id JOIN threads c ON c.id=k.child_thread_id JOIN spaces s ON s.id=c.space_id
        WHERE b.kind='bot' AND b.id=? AND b.connected=1 AND s.id=? AND s.kind='project'
        AND s.connected=1 AND s.org=b.org AND k.child_thread_id=? AND NOT EXISTS(SELECT 1 FROM peer_reviews WHERE thread_id=c.id)",
        params![bot,project,child],|r|r.get(0)).optional().map_err(error)?.ok_or("Choose a task belonging to this bot and project.")?;
    let root = std::path::Path::new(db.path().unwrap_or_default())
        .parent()
        .ok_or("Missing local profile.")?;
    if crate::today::dialogue::privacy(root, &org)?
        .iter()
        .any(|id| id == bot)
    {
        return Err("Choose a visible bot.".into());
    }
    check_bot(db, bot, &org, project, child)?;
    let prior: Option<bool> = db
        .query_row(
            "SELECT child_thread_id=?2 AND prompt=?3 FROM task_continuations WHERE request=?1
        UNION ALL SELECT child_thread_id=?2 AND prompt=?3 FROM tasks WHERE request=?1",
            params![key, child, text],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if let Some(same) = prior {
        if !same {
            return Err("Task identifier was already used.".into());
        }
        return Ok(json!({"sessionId":child,"started":false}));
    }
    let settings:Option<String>=db.query_row("SELECT json_remove(settings,'$.request','$.attachments') FROM thread_run_settings WHERE thread_id=?",[child],|r|r.get(0)).optional().map_err(error)?;
    set_archived(
        db,
        Archive::Set {
            id: child,
            archived: false,
        },
    )?;
    set_state(db, TaskChange::Reopen { child })?;
    let queue = if let Some(settings) = settings {
        let row = super::followups::add(
            db,
            child,
            text,
            serde_json::from_str(&settings).map_err(error)?,
        )?;
        row["id"].as_i64().ok_or("Missing queued revision.")?
    } else {
        db.query_row("INSERT INTO followups(thread_id,text,options,rank,state)
            VALUES(?1,?2,'{}',coalesce((SELECT max(rank)+1 FROM followups WHERE thread_id=?1),0),'awaiting_start') RETURNING id",
            params![child,text],|r|r.get(0)).map_err(error)?
    };
    db.execute("INSERT INTO task_continuations(request,child_thread_id,prompt,delivery) SELECT ?,thread_id AS thread,?,request FROM followups WHERE id=?",params![key,text,queue]).map_err(error)?;
    let pending_ahead: i64 = db
        .query_row(
            "SELECT count(*) FROM followups WHERE thread_id=?1 AND id<?2 AND state IN ('ready','sending','running','awaiting_start')",
            params![child, queue],
            |r| r.get(0),
        )
        .map_err(error)?;
    Ok(json!({"sessionId":child,"started":true,"followupId":queue,"pendingAhead":pending_ahead}))
}
pub fn relations(db: &Connection, id: &str) -> Result<Value> {
    rows(db,"SELECT json_object('request',a.request,'parent',a.parent_thread_id,'child',a.child_thread_id,'parentSpace',p.space_id,'childSpace',c.space_id,'parentTitle',p.title,'childTitle',c.title,'state',a.state) FROM tasks a JOIN threads p ON p.id=a.parent_thread_id JOIN threads c ON c.id=a.child_thread_id WHERE a.parent_thread_id=?1 OR a.child_thread_id=?1 ORDER BY a.rowid",[id])
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Leftover {
    Unfinished,
    Unreported,
    Unchecked,
}
impl Leftover {
    pub(crate) const fn code(self) -> &'static str {
        match self {
            Self::Unfinished => "unfinished",
            Self::Unreported => "unreported",
            Self::Unchecked => "unchecked",
        }
    }
    pub(crate) fn of(outcome: Option<&Value>) -> Option<(Self, Vec<String>)> {
        let items = |key: &str| {
            outcome
                .and_then(|body| body[key].as_array())
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(|item| item.chars().take(200).collect::<String>())
                .collect::<Vec<_>>()
        };
        match outcome.and_then(|body| body["status"].as_str()) {
            Some("incomplete" | "partial") => Some((Self::Unfinished, items("remaining"))),
            Some("completed") => {
                let unchecked = items("caveats");
                (!unchecked.is_empty()).then_some((Self::Unchecked, unchecked))
            }
            Some("unverified") => Some((Self::Unreported, vec![])),
            _ => None,
        }
    }
}
pub(crate) const LEFTOVER_TASKS: &str = "SELECT k.child_thread_id AS thread,k.parent_thread_id AS parent,o.body AS outcome FROM tasks k
    LEFT JOIN (SELECT thread_id,body,row_number() OVER (PARTITION BY thread_id ORDER BY rowid DESC) n FROM run_outcomes) o ON o.thread_id=k.child_thread_id AND o.n=1
    WHERE k.state IN ('done','archived') AND k.leftover_tracked=1 AND k.settled_at IS NULL";
pub(crate) fn leftover(db: &Connection, child: &str) -> Result<Option<(Leftover, Vec<String>)>> {
    let found: Option<Option<String>> = db
        .query_row(
            &format!("{LEFTOVER_TASKS} AND k.child_thread_id=?1"),
            [child],
            |r| r.get(2),
        )
        .optional()
        .map_err(error)?;
    Ok(found.and_then(|raw| {
        let outcome = raw.and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
        Leftover::of(outcome.as_ref())
    }))
}
pub(crate) fn leftovers(db: &Connection) -> Result<std::collections::HashMap<String, Value>> {
    let mut stmt = db.prepare(LEFTOVER_TASKS).map_err(error)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(2)?))
        })
        .map_err(error)?;
    let mut found = std::collections::HashMap::new();
    for row in rows {
        let (thread, raw) = row.map_err(error)?;
        let outcome = raw.and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
        if let Some((kind, items)) = Leftover::of(outcome.as_ref()) {
            found.insert(
                thread,
                json!({"kind":kind.code(),"count":items.len(),"items":items.into_iter().take(6).collect::<Vec<_>>()}),
            );
        }
    }
    Ok(found)
}
pub(crate) fn settled(db: &Connection) -> Result<std::collections::HashMap<String, Value>> {
    let mut stmt = db
        .prepare(
            "SELECT k.child_thread_id,k.settled_by_bot,k.settled_note,o.body FROM tasks k
             LEFT JOIN (SELECT thread_id,body,row_number() OVER (PARTITION BY thread_id ORDER BY rowid DESC) n FROM run_outcomes) o ON o.thread_id=k.child_thread_id AND o.n=1
             WHERE k.settled_at IS NOT NULL",
        )
        .map_err(error)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, bool>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(error)?;
    let mut found = std::collections::HashMap::new();
    for row in rows {
        let (thread, by_bot, note, raw) = row.map_err(error)?;
        let outcome = raw.and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
        if let Some((kind, _)) = Leftover::of(outcome.as_ref()) {
            found.insert(
                thread,
                json!({"kind":kind.code(),"byBot":by_bot,"note":note}),
            );
        }
    }
    Ok(found)
}
pub(crate) fn settle_in(tx: &Connection, child: &str, by_bot: bool, note: &str) -> Result<()> {
    if leftover(tx, child)?.is_none() {
        return Err("This task has nothing left to stop.".into());
    }
    tx.execute(
        "UPDATE tasks SET settled_at=?2,settled_by_bot=?3,settled_note=?4 WHERE child_thread_id=?1 AND state IN ('done','archived') AND settled_at IS NULL",
        params![child, crate::clock::now(), by_bot, note],
    )
    .map_err(error)?;
    Ok(())
}
pub(crate) fn settle(db: &Connection, child: &str, by_bot: bool, note: &str) -> Result<()> {
    immediate(db, |tx| settle_in(tx, child, by_bot, note))
}
pub fn bot_tasks(db: &Connection, id: &str, org: &str, project: Option<&str>) -> Result<Value> {
    rows(
        db,
        "SELECT json_object('id', c.id, 'name', c.title, 'detail', a.state)
         FROM spaces b JOIN threads p ON p.space_id=b.id JOIN tasks a ON p.id=a.parent_thread_id
         JOIN threads c ON c.id=a.child_thread_id JOIN spaces s ON s.id=c.space_id
         WHERE b.kind='bot' AND b.id=?1 AND b.org=?2 AND s.org=?2
           AND s.connected=1 AND (?3 IS NULL OR s.id=?3)
         ORDER BY a.rowid DESC LIMIT 100",
        params![id, org, project],
    )
}
pub fn is_task(db: &Connection, child: &str, key: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM tasks WHERE child_thread_id=?1 AND request=?2 UNION ALL SELECT 1 FROM task_continuations WHERE child_thread_id=?1 AND delivery=?2)",
        params![child, key],
        |r| r.get(0),
    )
    .map_err(error)
}
pub fn starts_task(db: &Connection, child: &str, key: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM tasks WHERE child_thread_id=?1 AND request=?2)",
        params![child, key],
        |r| r.get(0),
    )
    .map_err(error)
}
pub fn abandon(db: &Connection, child: &str, key: &str, reason: &str) -> Result<()> {
    immediate(db, |tx| abandon_in_tx(tx, child, key, reason))
}
fn abandon_in_tx(db: &Transaction<'_>, child: &str, key: &str, reason: &str) -> Result<()> {
    let closed = set_state(db, TaskChange::Abandon { child, key })?.len();
    if closed > 0 {
        let (parent, prompt): (String, String) = db
            .query_row(
                "SELECT parent_thread_id AS parent,prompt FROM tasks WHERE request=?",
                [key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(error)?;
        crate::today::bots::autonomy::finished(
            db, &parent, child, key, &prompt, reason, "failed", None,
        )?;
        db.execute(
            "DELETE FROM followups WHERE thread_id=? AND state='awaiting_start'",
            [child],
        )
        .map_err(error)?;
        crate::workspace::messages::append_error(db, child, reason).map_err(error)?;
    }
    Ok(())
}
pub fn put_away(db: &Connection, parent: &str, child: &str) -> Result<bool> {
    let outcome = immediate(db, |tx| set_archived(tx, Archive::Task { parent, child }))?;
    for id in outcome.archived {
        crate::agent_desktop::clear_thread(db.path(), &id);
    }
    crate::organizations::project_git::park_after_archive(db);
    Ok(outcome.changed > 0)
}
pub fn stop(db: &Connection, parent: &str, child: &str) -> Result<i64> {
    immediate(db, |tx| stop_in_tx(tx, parent, child))
}
fn stop_in_tx(db: &Transaction<'_>, parent: &str, child: &str) -> Result<i64> {
    let key: String = db
        .query_row(
            "SELECT request FROM tasks WHERE parent_thread_id=? AND child_thread_id=? AND state='ready'",
            params![parent, child],
            |r| r.get(0),
        )
        .map_err(|_| "No running task of this conversation has that sessionId.".to_owned())?;
    let dropped = db
        .execute(
            "DELETE FROM followups WHERE thread_id=? AND state IN ('ready','awaiting_start')",
            [child],
        )
        .map_err(error)?;
    set_state(db, TaskChange::Cancel { key: &key })?;
    Ok(dropped as i64)
}
#[cfg(test)]
pub fn cancel(db: &Connection, parent: &str, key: &str) -> Result<Value> {
    immediate(db, |tx| cancel_in_tx(tx, parent, key))
}
pub(super) fn cancel_in_tx(db: &Transaction<'_>, parent: &str, key: &str) -> Result<Value> {
    changed(set_state(db, TaskChange::CancelUndelivered { parent, key })?.len())
}
pub fn answer(db: &Connection, child: &str, outcome: &Value) -> Result<()> {
    if outcome["status"] != "partial" || !crate::workspace::bridge::run_report::valid(outcome) {
        return Ok(());
    }
    let task: Option<(String, String)> = db
        .query_row(
            "SELECT k.parent_thread_id AS parent,t.title FROM tasks k JOIN threads t ON t.id=k.child_thread_id WHERE k.child_thread_id=? AND k.state='ready'",
            [child],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    let Some((parent, title)) = task else {
        return Ok(());
    };
    let clean = |s: &str| {
        s.trim()
            .replace(" — ", " - ")
            .replace('—', "-")
            .replace(" -- ", " - ")
            .replace("--", "-")
    };
    let confidence = match outcome["evidenceKind"].as_str() {
        Some(kind @ ("direct" | "inferred")) => kind,
        _ => return Ok(()),
    };
    let task_title = clean(&title);
    let lead = clean(
        outcome["lead"]
            .as_str()
            .or_else(|| outcome["answer"].as_str())
            .unwrap_or_default(),
    );
    let items: Vec<Value> = outcome["items"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|item| {
                    let label = clean(item["label"].as_str()?);
                    let detail = clean(item["detail"].as_str()?);
                    if label.is_empty() || detail.is_empty() {
                        return None;
                    }
                    Some(serde_json::json!({"label": label, "detail": detail}))
                })
                .collect()
        })
        .unwrap_or_default();
    let basis = clean(outcome["basis"].as_str().unwrap_or_default());
    let mut payload = serde_json::json!({
        "task": task_title,
        "lead": lead,
        "items": items,
        "confidence": confidence,
        "basis": basis,
    });
    if let Some(map) = payload.as_object_mut() {
        if let Some(plan) = outcome["plan"]
            .as_str()
            .map(clean)
            .filter(|s| !s.is_empty())
        {
            map.insert("plan".into(), Value::String(plan));
            map.insert("planKind".into(), Value::String("plan".into()));
        } else {
            let remaining: Vec<String> = outcome["remaining"]
                .as_array()
                .map(|list| {
                    list.iter()
                        .filter_map(|v| v.as_str().map(clean).filter(|s| !s.is_empty()))
                        .collect()
                })
                .unwrap_or_default();
            if !remaining.is_empty() {
                map.insert("plan".into(), Value::String(remaining.join(" · ")));
                map.insert("planKind".into(), Value::String("remaining".into()));
            }
        }
        let caveats: Vec<String> = outcome["caveats"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|v| v.as_str().map(clean).filter(|s| !s.is_empty()))
                    .collect()
            })
            .unwrap_or_default();
        if !caveats.is_empty() {
            map.insert("caveats".into(), serde_json::json!(caveats));
        }
    }
    let encoded = serde_json::to_string(&payload).map_err(error)?;
    let heading = crate::language::Language::for_database(db).stored_text(
        format!("Early answer · {task_title}"),
        format!("먼저 답 · {task_title}"),
    );
    let body = format!("{heading}\n```t2e-early-answer\n{encoded}\n```");
    db.execute(
        "INSERT INTO messages(thread_id,role,body) SELECT ?1,'assistant',?2
        WHERE NOT EXISTS(SELECT 1 FROM messages WHERE thread_id=?1 AND body=?2)",
        params![parent, body],
    )
    .map_err(error)?;
    Ok(())
}
fn with_evidence(db: &Connection, child: &str, body: &str) -> Result<String> {
    let outcome: Option<String> = db
        .query_row(
            "SELECT body FROM run_outcomes WHERE thread_id=? ORDER BY rowid DESC LIMIT 1",
            [child],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    Ok(
        match outcome
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|o| {
                crate::workspace::bridge::run_report::evidence_line(
                    &o,
                    crate::language::Language::for_database(db),
                )
            }) {
            Some(line) => format!("{body}\n{line}"),
            None => body.to_owned(),
        },
    )
}
pub fn report(db: &Connection, child: &str, key: &str, body: &str, status: &str) -> Result<()> {
    let branch = report_branch(db, child, status);
    immediate(db, |tx| {
        report_in_tx(tx, child, key, body, status, branch.as_deref())
    })
}
pub(super) fn report_branch(db: &Connection, child: &str, status: &str) -> Option<String> {
    (status == "done")
        .then(|| {
            crate::organizations::project_git::active_branch(db, child)
                .ok()
                .flatten()
        })
        .flatten()
}
pub(crate) fn report_in_tx(
    db: &Transaction<'_>,
    child: &str,
    key: &str,
    body: &str,
    status: &str,
    branch: Option<&str>,
) -> Result<()> {
    report_ended_in_tx(db, child, key, body, status, branch, None)
}
pub(crate) fn report_ended_in_tx(
    db: &Transaction<'_>,
    child: &str,
    key: &str,
    body: &str,
    status: &str,
    branch: Option<&str>,
    ended: Option<crate::workspace::cancel::RunEnd>,
) -> Result<()> {
    if let Some(ChangedTask { parent, prompt, .. }) = set_state(
        db,
        TaskChange::Report {
            child,
            key,
            state: status,
        },
    )?
    .pop()
    {
        let labelled = with_evidence(db, child, body)?;
        let body = labelled.as_str();
        if super::super::tools::workflows::state::owns(db, &parent, child)? {
            return Ok(());
        }
        let managed: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_flow_jobs WHERE request=?)",
                [key],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !managed
            && crate::today::bots::autonomy::finished(
                db, &parent, child, key, &prompt, body, status, ended,
            )?
        {
            return Ok(());
        }
        let mut text = format!("{status}\n{prompt}\n{body}");
        if let Some(branch) = branch {
            text.push_str(&format!(
                "\nWorktree branch: {branch} (ready for review and user-approved merge)"
            ));
        }
        crate::workspace::messages::append(
            db,
            &parent,
            if status == "done" {
                "assistant"
            } else {
                "error"
            },
            &text,
        )
        .map_err(error)?;
    }
    Ok(())
}
#[cfg(test)]
pub(crate) fn interrupt(db: &Connection, child: &str, key: &str, body: &str) -> Result<()> {
    immediate(db, |tx| interrupt_in_tx(tx, child, key, body))
}
pub(crate) fn interrupt_in_tx(
    db: &Transaction<'_>,
    child: &str,
    key: &str,
    body: &str,
) -> Result<()> {
    let open: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE child_thread_id=? AND state='ready')",
            [child],
            |r| r.get(0),
        )
        .map_err(error)?;
    report_in_tx(db, child, key, body, "failed", None)?;
    if open {
        db.execute(
            "UPDATE tasks SET interrupted=1 WHERE child_thread_id=? AND state='failed'",
            [child],
        )
        .map_err(error)?;
    }
    Ok(())
}
const RESTING: &str = "EXISTS(SELECT 1 FROM deliveries d WHERE d.thread_id=tasks.child_thread_id AND d.state='submitted')
    OR EXISTS(SELECT 1 FROM run_jobs j WHERE j.thread_id=tasks.child_thread_id AND j.subject IS NOT NULL AND j.state='waiting')
    OR EXISTS(SELECT 1 FROM followups f WHERE f.thread_id=tasks.child_thread_id AND f.state IN ('ready','running','sending','held','awaiting_start'))";
pub(super) fn close_orphans(db: &mut Connection, reason: &str) -> Result<()> {
    let orphans: Vec<(String, String, String)> = {
        let mut stmt = db
            .prepare(&format!(
                "SELECT child_thread_id,request,coalesce((SELECT active FROM bot_design_reviews WHERE (design_thread_id=child_thread_id OR review_thread_id=child_thread_id) AND state IN ('checking','fixing')),request)
                 FROM tasks WHERE state='ready' AND NOT({RESTING})
                 AND NOT EXISTS(SELECT 1 FROM thread_decisions q WHERE q.thread_id=tasks.child_thread_id AND q.state='pending')
                 AND NOT EXISTS(SELECT 1 FROM run_jobs j WHERE j.thread_id=tasks.child_thread_id AND j.state IN ('queued','running'))
                 AND coalesce((SELECT d.state FROM deliveries d WHERE d.thread_id=tasks.child_thread_id ORDER BY d.rowid DESC LIMIT 1),
                     (SELECT j.state FROM run_jobs j WHERE j.id=tasks.request))='uncertain'"
            ))
            .map_err(error)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(error)?;
        rows
    };
    for (child, request, key) in orphans {
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(error)?;
        if interrupt_in_tx(&tx, &child, &key, reason).is_ok() {
            tx.commit().map_err(error)?;
        } else {
            drop(tx);
            immediate(db, |tx| {
                set_state(tx, TaskChange::FailOrphan { key: &request })
            })?;
        }
    }
    Ok(())
}
pub fn close_broken(db: &mut Connection) -> Result<()> {
    let reason = crate::language::Language::for_database(db).text(
        "The run broke off, so the task stopped. Check what finished, then hand it over again if needed.",
        "실행이 끊겨 작업이 중단됐어요. 끝난 부분을 확인한 뒤 필요하면 다시 맡겨 주세요.",
    );
    close_orphans(db, reason)
}
pub fn archive_due(db: &Connection, at: i64) -> Result<usize> {
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    let cutoff = at.saturating_sub(1800);
    let outcome = set_archived(&tx, Archive::Due { cutoff })?;
    set_state(&tx, TaskChange::Archive { cutoff })?;
    tx.commit().map_err(error)?;
    for id in outcome.archived {
        crate::agent_desktop::clear_thread(db.path(), &id);
    }
    crate::organizations::project_git::park_after_archive(db);
    Ok(outcome.changed)
}
pub fn next_archive_at(db: &Connection) -> Result<Option<i64>> {
    db.query_row(
        &format!("SELECT min(finished)+1800 FROM tasks WHERE state='done' AND NOT({RESTING})"),
        [],
        |r| r.get(0),
    )
    .map_err(error)
}

pub(crate) fn save_envelope(
    db: &Connection,
    child: &str,
    grants: &[String],
    refs: &[String],
) -> Result<()> {
    let grants_json = serde_json::to_string(grants).map_err(error)?;
    let refs_json = serde_json::to_string(refs).map_err(error)?;
    db.execute(
        "INSERT INTO task_envelopes(child_thread_id,grants,refs,updated_at) VALUES(?1,?2,?3,unixepoch())
         ON CONFLICT(child_thread_id) DO UPDATE SET grants=excluded.grants,refs=excluded.refs,updated_at=excluded.updated_at",
        params![child, grants_json, refs_json],
    )
    .map_err(error)?;
    Ok(())
}

pub(crate) struct TaskEnvelope {
    pub grants: Vec<String>,
    pub refs: Vec<String>,
}

pub(crate) fn read_envelope(
    db: &Connection,
    child: &str,
) -> std::result::Result<Option<TaskEnvelope>, String> {
    let row: Option<(String, String)> = db
        .query_row(
            "SELECT grants,refs FROM task_envelopes WHERE child_thread_id=?",
            [child],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((grants_raw, refs_raw)) = row else {
        return Ok(None);
    };
    let grants: Vec<String> = serde_json::from_str(&grants_raw).unwrap_or_default();
    let refs: Vec<String> = serde_json::from_str(&refs_raw).unwrap_or_default();
    if grants.is_empty() && refs.is_empty() {
        return Ok(None);
    }
    Ok(Some(TaskEnvelope { grants, refs }))
}
