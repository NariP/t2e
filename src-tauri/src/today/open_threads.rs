use super::Result;
use chrono::{DateTime, Local, NaiveDate, TimeZone};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub(super) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS open_threads(
    org_id TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
    snooze_until INTEGER,
    PRIMARY KEY(org_id,source_ref)
)";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenThreadItem {
    pub id: String,
    pub org: String,
    pub source_kind: String,
    pub source_id: String,
    pub source_ref: String,
    pub title: String,
    pub due_at: Option<String>,
    pub project_id: Option<String>,
    pub routine_id: Option<String>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn has_table(db: &Connection, name: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)",
        [name],
        |r| r.get(0),
    )
    .map_err(err)
}

fn ts_iso(ts: Option<i64>) -> Option<String> {
    ts.and_then(|v| chrono::DateTime::from_timestamp(v, 0).map(|dt| dt.to_rfc3339()))
}

fn sources(
    db: &Connection,
    org: &str,
    hidden: &[String],
    hidden_bots: &[String],
) -> Result<Vec<OpenThreadItem>> {
    let org_filter = match org.trim() {
        "" | "all" => "",
        other => other,
    };
    let hidden_json = serde_json::to_string(hidden).map_err(err)?;
    let mut items = Vec::new();

    if has_table(db, "journal")? {
        let has_captures = has_table(db, "journal_captures")?;
        let has_rj = has_table(db, "renderer_journal")?;
        let due_col = if has_captures { "jc.due" } else { "NULL" };
        let source_id_col = if has_rj {
            "coalesce(rj.public_id, cast(j.id as text))"
        } else {
            "cast(j.id as text)"
        };
        let joins = format!(
            "{}{}{}",
            if has_captures {
                " LEFT JOIN journal_captures jc ON jc.entry = j.id"
            } else {
                ""
            },
            if has_rj {
                " LEFT JOIN renderer_journal rj ON rj.entry = j.id"
            } else {
                ""
            },
            " LEFT JOIN spaces sp ON sp.id = j.project"
        );
        let sql = format!(
            "SELECT j.id, j.org, {source_id_col},
                    CASE WHEN j.source IS NOT NULL THEN 'msg:#' || j.source ELSE 'journal:#' || j.id END,
                    j.title, {due_col}, nullif(trim(j.day), ''), j.project
             FROM journal j{joins}
             WHERE j.kind = 'todo'
               AND trim(coalesce(j.evidence, '')) = ''
               AND (j.project IS NULL OR (sp.org=j.org AND sp.connected=1))
               AND (?1 = '' OR j.org = ?1)
               AND j.org NOT IN (SELECT value FROM json_each(?2))"
        );
        let mut stmt = db.prepare(&sql).map_err(err)?;
        let rows = stmt
            .query_map(params![org_filter, hidden_json], |r| {
                let row_id: i64 = r.get(0)?;
                let due_ts: Option<i64> = r.get(5)?;
                let day: Option<String> = r.get(6)?;
                Ok(OpenThreadItem {
                    id: format!("journal:{row_id}"),
                    org: r.get(1)?,
                    source_kind: "journal".into(),
                    source_id: r.get(2)?,
                    source_ref: r.get(3)?,
                    title: r.get(4)?,
                    due_at: ts_iso(due_ts).or(day),
                    project_id: r.get(7)?,
                    routine_id: None,
                })
            })
            .map_err(err)?;
        for row in rows {
            items.push(row.map_err(err)?);
        }
    }

    if has_table(db, "notices")? && has_table(db, "inbox_sources")? {
        let has_archived = has_table(db, "inbox_archived")?;
        let has_rules = has_table(db, "inbox_rules")?;
        let has_replies = has_table(db, "inbox_replies")?;
        let policy_expr = if has_rules {
            "(SELECT r.label FROM inbox_rules r
              WHERE r.org = s.org
                AND instr(lower(CASE r.field WHEN 'subject' THEN n.title WHEN 'sender' THEN n.sender WHEN 'place' THEN n.place ELSE n.body END), lower(r.term)) > 0
              ORDER BY r.id DESC LIMIT 1)"
        } else {
            "NULL"
        };
        let archived_filter = if has_archived {
            " AND NOT EXISTS(SELECT 1 FROM inbox_archived a WHERE a.notice = n.id)"
        } else {
            ""
        };
        let replies_filter = if has_replies {
            " AND NOT EXISTS(SELECT 1 FROM inbox_replies ir WHERE ir.notice = n.id AND ir.phase = 'sent')"
        } else {
            ""
        };
        let sql = format!(
            "WITH base AS (
               SELECT n.id, s.org, n.title, n.sender, n.attention, n.at, n.url, {policy_expr} AS policy
               FROM notices n
               JOIN inbox_sources s ON s.id = n.source
               WHERE n.unread = 1
                 AND coalesce(json_extract(s.config, '$.service'), '') != 'calendar'
                 AND (?1 = '' OR s.org = ?1)
                 AND s.org NOT IN (SELECT value FROM json_each(?2)){archived_filter}{replies_filter}
             )
             SELECT id, org,
                    coalesce(nullif(trim(url), ''), 'notice:#' || id),
                    coalesce(nullif(trim(title), ''), sender),
                    at
             FROM base
             WHERE coalesce(policy, CASE WHEN attention != 0 THEN 'reply' ELSE 'other' END) = 'reply'"
        );
        let mut stmt = db.prepare(&sql).map_err(err)?;
        let rows = stmt
            .query_map(params![org_filter, hidden_json], |r| {
                let nid: i64 = r.get(0)?;
                let at: Option<i64> = r.get(4)?;
                Ok(OpenThreadItem {
                    id: format!("notice:{nid}"),
                    org: r.get(1)?,
                    source_kind: "notice".into(),
                    source_id: nid.to_string(),
                    source_ref: r.get(2)?,
                    title: r.get(3)?,
                    due_at: ts_iso(at),
                    project_id: None,
                    routine_id: None,
                })
            })
            .map_err(err)?;
        for row in rows {
            items.push(row.map_err(err)?);
        }
    }

    if has_table(db, "routines")? {
        let has_runs = has_table(db, "routine_runs")?;
        let once_done_filter = if has_runs {
            " AND NOT (coalesce(json_extract(r.definition, '$.trigger.repeat'), '') = 'once' AND EXISTS(SELECT 1 FROM routine_runs rr WHERE rr.routine = r.id AND rr.status = 'succeeded'))"
        } else {
            ""
        };
        let sql = format!(
            "SELECT r.id, r.org,
                    coalesce(nullif(trim(json_extract(r.definition, '$.name')), ''), r.id),
                    r.next_at,
                    nullif(trim(coalesce(json_extract(r.definition, '$.project'), '')), ''),
                    nullif(trim(coalesce(json_extract(r.definition, '$.thread'), '')), '')
             FROM routines r
             LEFT JOIN spaces sp ON sp.id = json_extract(r.definition, '$.project')
             WHERE r.enabled = 1
               AND json_extract(r.definition, '$.purpose') = 'reminder'
               AND (sp.id IS NULL OR (sp.org=r.org AND sp.connected=1))
               AND (?1 = '' OR r.org = ?1)
               AND r.org NOT IN (SELECT value FROM json_each(?2)){once_done_filter}"
        );
        let mut stmt = db.prepare(&sql).map_err(err)?;
        let rows = stmt
            .query_map(params![org_filter, hidden_json], |r| {
                let rid: String = r.get(0)?;
                let next_at: Option<i64> = r.get(3)?;
                let thread_id: Option<String> = r.get(5)?;
                let source_ref = match thread_id {
                    Some(thread) => format!("thread:#{thread}"),
                    None => format!("routine:#{rid}"),
                };
                Ok(OpenThreadItem {
                    id: format!("routine:{rid}"),
                    org: r.get(1)?,
                    source_kind: "routine".into(),
                    source_id: rid.clone(),
                    source_ref,
                    title: r.get(2)?,
                    due_at: ts_iso(next_at),
                    project_id: r.get(4)?,
                    routine_id: Some(rid),
                })
            })
            .map_err(err)?;
        for row in rows {
            items.push(row.map_err(err)?);
        }
    }

    if has_table(db, "tasks")? {
        let mut stmt = db
            .prepare(
                "SELECT k.request,s.org,substr(k.prompt,1,240),s.id FROM tasks k
             JOIN threads child ON child.id=k.child JOIN spaces s ON s.id=child.space
             JOIN threads parent ON parent.id=k.parent JOIN spaces origin ON origin.id=parent.space
             WHERE k.state='ready' AND child.archived=0 AND s.connected=1
               AND (origin.org=s.org OR origin.id='today') AND origin.connected=1
               AND origin.id NOT IN (SELECT value FROM json_each(?3))
               AND (?1='' OR s.org=?1) AND s.org NOT IN (SELECT value FROM json_each(?2))",
            )
            .map_err(err)?;
        let jobs = stmt
            .query_map(
                params![
                    org_filter,
                    hidden_json,
                    serde_json::to_string(hidden_bots).map_err(err)?
                ],
                |r| {
                    let request: String = r.get(0)?;
                    let id = format!("job:{request}");
                    Ok(OpenThreadItem {
                        source_ref: id.clone(),
                        id,
                        org: r.get(1)?,
                        source_kind: "job".into(),
                        source_id: request,
                        title: r.get(2)?,
                        due_at: None,
                        project_id: r.get(3)?,
                        routine_id: None,
                    })
                },
            )
            .map_err(err)?;
        for job in jobs {
            items.push(job.map_err(err)?);
        }
    }

    items.sort_by(|a, b| match (&a.due_at, &b.due_at) {
        (Some(da), Some(db)) => da.cmp(db).then_with(|| a.id.cmp(&b.id)),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => a.id.cmp(&b.id),
    });

    Ok(items)
}

fn resolve_matching(
    tx: &Transaction<'_>,
    org: &str,
    hidden: &str,
    completed: &str,
) -> Result<usize> {
    tx.execute(
        &format!(
            "UPDATE open_threads SET status='resolved',snooze_until=NULL
         WHERE status='open' AND (?1='' OR org_id=?1)
           AND org_id NOT IN (SELECT value FROM json_each(?2))
           AND (org_id,source_ref) IN ({completed})"
        ),
        params![org, hidden],
    )
    .map_err(err)
}

pub fn reconcile_open_threads(tx: &Transaction<'_>, org: &str, hidden: &[String]) -> Result<usize> {
    let hidden = serde_json::to_string(hidden).map_err(err)?;
    let mut count = resolve_matching(
        tx,
        org,
        &hidden,
        "SELECT org,'journal:'||id FROM journal WHERE kind='todo' AND trim(evidence)<>''",
    )?;
    let todo_ids = if has_table(tx, "renderer_journal")? {
        "SELECT j.org,'todo:'||coalesce(r.public_id,cast(j.id AS TEXT))
         FROM journal j LEFT JOIN renderer_journal r ON r.entry=j.id
         WHERE j.kind='todo' AND trim(j.evidence)<>''"
    } else {
        "SELECT org,'todo:'||id FROM journal WHERE kind='todo' AND trim(evidence)<>''"
    };
    count += resolve_matching(tx, org, &hidden, todo_ids)?;
    if has_table(tx, "run_jobs")? {
        count += resolve_matching(
            tx,
            org,
            &hidden,
            "SELECT s.org,'job:'||j.id FROM run_jobs j
             JOIN threads t ON t.id=j.thread JOIN spaces s ON s.id=t.space
             WHERE json_extract(j.record,'$.state')='succeeded'
               AND NOT EXISTS(SELECT 1 FROM tasks k WHERE k.request=j.id)",
        )?;
    }
    count += resolve_matching(
        tx,
        org,
        &hidden,
        "SELECT s.org,'job:'||k.request FROM tasks k
         JOIN threads t ON t.id=k.child JOIN spaces s ON s.id=t.space
         WHERE k.state IN ('done','archived')",
    )?;
    if has_table(tx, "notices")? && has_table(tx, "inbox_sources")? {
        let mut completed = String::from(
            "SELECT s.org,'notice:'||n.id FROM notices n
             JOIN inbox_sources s ON s.id=n.source WHERE n.unread=0",
        );
        if has_table(tx, "inbox_archived")? {
            completed.push_str(" OR EXISTS(SELECT 1 FROM inbox_archived a WHERE a.notice=n.id)");
        }
        if has_table(tx, "inbox_replies")? {
            completed.push_str(
                " OR EXISTS(SELECT 1 FROM inbox_replies r WHERE r.notice=n.id AND r.phase='sent')",
            );
        }
        count += resolve_matching(tx, org, &hidden, &completed)?;
    }
    Ok(count)
}

fn record_active(tx: &Transaction<'_>, items: &[OpenThreadItem]) -> Result<()> {
    let mut stmt = tx
        .prepare(
            "INSERT INTO open_threads(org_id,source_ref) VALUES(?,?)
         ON CONFLICT(org_id,source_ref) DO UPDATE SET status='open',snooze_until=NULL
         WHERE status='resolved'",
        )
        .map_err(err)?;
    for item in items {
        stmt.execute(params![item.org, item.id]).map_err(err)?;
    }
    Ok(())
}

pub(super) fn refresh(
    tx: &Transaction<'_>,
    org: &str,
    hidden: &[String],
    hidden_bots: &[String],
    now: i64,
) -> Result<Vec<OpenThreadItem>> {
    reconcile_open_threads(tx, org, hidden)?;
    let items = sources(tx, org, hidden, hidden_bots)?;
    record_active(tx, &items)?;
    let mut items = awake(tx, items, now)?;
    items.truncate(50);
    Ok(items)
}

fn awake(db: &Connection, mut items: Vec<OpenThreadItem>, now: i64) -> Result<Vec<OpenThreadItem>> {
    if has_table(db, "open_threads")? {
        let mut query = db
            .prepare(
                "SELECT org_id,source_ref FROM open_threads WHERE status='open' AND snooze_until>?",
            )
            .map_err(err)?;
        let snoozed = query
            .query_map([now], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(err)?
            .collect::<rusqlite::Result<HashSet<_>>>()
            .map_err(err)?;
        if !snoozed.is_empty() {
            items.retain(|item| !snoozed.contains(&(item.org.clone(), item.id.clone())));
        }
    }
    Ok(items)
}

pub(crate) fn scoped(
    db: &Connection,
    org: &str,
    hidden_bots: &[String],
    now: i64,
) -> Result<Vec<OpenThreadItem>> {
    if org.trim().is_empty() || org.trim() != org || org.eq_ignore_ascii_case("all") {
        return Err("Choose a single organization.".into());
    }
    awake(db, sources(db, org, &[], hidden_bots)?, now)
}

pub fn list(db: &Connection, org: &str, hidden: &[String]) -> Result<Vec<OpenThreadItem>> {
    if hidden.iter().any(|id| id == org) {
        return Ok(vec![]);
    }
    let hidden_bots = db
        .path()
        .and_then(|path| std::path::Path::new(path).parent())
        .map(|root| super::dialogue::privacy(root, org))
        .transpose()?
        .unwrap_or_default();
    let mut items = awake(
        db,
        sources(db, org, hidden, &hidden_bots)?,
        Local::now().timestamp(),
    )?;
    items.truncate(50);
    Ok(items)
}

pub fn snooze_open_thread(
    db: &mut Connection,
    org: &str,
    id: &str,
    snooze_until: Option<i64>,
    hidden_bots: &[String],
) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let item = sources(&tx, org, &[], hidden_bots)?
        .into_iter()
        .find(|i| i.org == org && i.id == id)
        .ok_or("No active open thread in this organization.")?;
    record_active(&tx, &[item])?;
    tx.execute(
        "UPDATE open_threads SET snooze_until=? WHERE org_id=? AND source_ref=?",
        params![snooze_until, org, id],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}

const BUCKETS: [&str; 4] = ["overdue", "due_today", "upcoming", "unscheduled"];

fn due_bucket<T: TimeZone>(due: Option<&str>, now: &DateTime<T>) -> &'static str {
    let Some(raw) = due else { return "unscheduled" };
    let date = if let Ok(at) = DateTime::parse_from_rfc3339(raw) {
        if at < *now {
            return "overdue";
        }
        at.with_timezone(&now.timezone()).date_naive()
    } else if let Ok(day) = NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
        day
    } else {
        return "unscheduled";
    };
    match date.cmp(&now.date_naive()) {
        std::cmp::Ordering::Less => "overdue",
        std::cmp::Ordering::Equal => "due_today",
        std::cmp::Ordering::Greater => "upcoming",
    }
}

pub fn group_by_due_bucket<T: TimeZone>(
    items: &[OpenThreadItem],
    now: DateTime<T>,
) -> BTreeMap<&'static str, Vec<&OpenThreadItem>> {
    let mut groups: BTreeMap<_, Vec<_>> = BUCKETS.into_iter().map(|name| (name, vec![])).collect();
    for item in items {
        groups
            .entry(due_bucket(item.due_at.as_deref(), &now))
            .or_default()
            .push(item);
    }
    groups
}

pub(crate) fn compact(text: &str, limit: usize) -> String {
    let mut chars = text
        .split_whitespace()
        .flat_map(|word| std::iter::once(' ').chain(word.chars()))
        .skip(1);
    let mut line: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() && limit > 0 {
        line.pop();
        line.truncate(line.trim_end().len());
        line.push('…');
    }
    line
}

pub fn render_open_threads_snapshot<T: TimeZone>(
    items: &[OpenThreadItem],
    now: DateTime<T>,
) -> String {
    render_groups(&group_by_due_bucket(items, now), 1500)
}

pub(super) fn render_groups(groups: &BTreeMap<&str, Vec<&OpenThreadItem>>, limit: usize) -> String {
    let mut output = String::from("## Open threads");
    let mut used = output.chars().count();
    for bucket in BUCKETS {
        for item in &groups[bucket] {
            let line = format!(
                "\n- [{bucket}] {} ({})",
                compact(&item.title, 100),
                compact(&item.source_ref, 160)
            );
            used += line.chars().count();
            if used > limit {
                return output;
            }
            output.push_str(&line);
        }
    }
    output
}
