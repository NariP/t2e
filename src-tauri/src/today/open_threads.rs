use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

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

fn has_table(db: &Connection, name: &str) -> Result<bool, String> {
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

pub fn list(
    db: &Connection,
    org: &str,
    hidden: &[String],
) -> std::result::Result<Vec<OpenThreadItem>, String> {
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
               AND (j.project IS NULL OR sp.id IS NULL OR sp.connected = 1)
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
               AND (sp.id IS NULL OR sp.connected = 1)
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

    items.sort_by(|a, b| match (&a.due_at, &b.due_at) {
        (Some(da), Some(db)) => da.cmp(db).then_with(|| a.id.cmp(&b.id)),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => a.id.cmp(&b.id),
    });
    items.truncate(50);
    Ok(items)
}
