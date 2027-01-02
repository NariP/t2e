use super::run_report::{self, LessonStatus};
use crate::workspace::tools::{error, number, Context, Result as ToolResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

const MAX_LESSONS_PER_SPACE: i64 = 30;

fn clip_one_line(text: &str, limit: usize) -> String {
    let single = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let count = single.chars().count();
    if count <= limit {
        return single;
    }
    let mut out: String = single.chars().take(limit.saturating_sub(1)).collect();
    out.push('…');
    out
}

struct LessonEntry<'a> {
    org: &'a str,
    space: &'a str,
    key: &'a str,
    method: &'a str,
    status: LessonStatus,
    detail: &'a str,
    duration_secs: Option<i64>,
    now: i64,
}

fn record_lesson(db: &Connection, entry: &LessonEntry<'_>) -> Result<(), String> {
    let key = clip_one_line(entry.key, 80);
    let method = clip_one_line(&run_report::masked(entry.method), 80);
    let detail = clip_one_line(&run_report::masked(entry.detail), 180);
    if key.is_empty() || method.is_empty() {
        return Ok(());
    }
    db.execute(
        "INSERT INTO run_lessons(org,space_id,key,method,state,detail,duration_secs,updated_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8)
         ON CONFLICT(org,space_id,key) DO UPDATE SET
           method=excluded.method,
           state=excluded.state,
           detail=excluded.detail,
           duration_secs=excluded.duration_secs,
           updated_at=excluded.updated_at",
        params![
            entry.org,
            entry.space,
            key,
            method,
            entry.status.as_str(),
            detail,
            entry.duration_secs,
            entry.now
        ],
    )
    .map_err(|e| e.to_string())?;
    db.execute(
        "DELETE FROM run_lessons WHERE org=?1 AND space_id=?2 AND key NOT IN (
            SELECT key FROM run_lessons WHERE org=?1 AND space_id=?2 ORDER BY updated_at DESC LIMIT ?3
         )",
        params![entry.org, entry.space, MAX_LESSONS_PER_SPACE],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(in crate::workspace) fn record_from_outcome(
    db: &Connection,
    thread: &str,
    org: &str,
    outcome: &Value,
    duration_secs: Option<i64>,
    now: i64,
) -> Result<(), String> {
    if !run_report::valid(outcome) {
        return Ok(());
    }
    let Some(status) = outcome["status"]
        .as_str()
        .and_then(LessonStatus::from_report)
    else {
        return Ok(());
    };
    let space: Option<String> = crate::workspace::model::thread_space(db, thread)
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(space) = space else {
        return Ok(());
    };
    if let Some(lesson) = outcome["lesson"].as_object() {
        let key = lesson
            .get("key")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let method = lesson
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let summary = lesson
            .get("summary")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if !key.is_empty() && !method.is_empty() && !summary.is_empty() {
            let status = lesson
                .get("outcome")
                .and_then(Value::as_str)
                .and_then(LessonStatus::from_lesson)
                .unwrap_or(status);
            return record_lesson(
                db,
                &LessonEntry {
                    org,
                    space: &space,
                    key,
                    method,
                    status,
                    detail: summary,
                    duration_secs,
                    now,
                },
            );
        }
    }
    let Some(basis) = outcome["basis"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Ok(());
    };
    let kind = outcome["evidenceKind"].as_str().unwrap_or("inferred");
    let summary = outcome["summary"].as_str().unwrap_or("");
    let detail = if summary.is_empty() {
        basis.to_owned()
    } else {
        format!("{summary} ({basis})")
    };
    let key = format!("outcome:{kind}:{}", clip_one_line(basis, 48));
    record_lesson(
        db,
        &LessonEntry {
            org,
            space: &space,
            key: &key,
            method: kind,
            status,
            detail: &detail,
            duration_secs,
            now,
        },
    )
}

pub(in crate::workspace) fn record_run_failure(
    db: &Connection,
    thread: &str,
    org: &str,
    runner: &str,
    error_text: &str,
    duration_secs: Option<i64>,
    now: i64,
) -> Result<(), String> {
    let space: Option<String> = crate::workspace::model::thread_space(db, thread)
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(space) = space else {
        return Ok(());
    };
    let key = format!("runner:{runner}:last_failure");
    let clean_error = if error_text.trim().is_empty() {
        "Runner failed."
    } else {
        error_text
    };
    record_lesson(
        db,
        &LessonEntry {
            org,
            space: &space,
            key: &key,
            method: runner,
            status: LessonStatus::Failed,
            detail: clean_error,
            duration_secs,
            now,
        },
    )
}

fn target_space(ctx: &Context, args: &Value) -> ToolResult<(String, String)> {
    let (thread_space, thread_org): (String, String) = ctx
        .db
        .query_row(
            "SELECT s.id,s.org FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=? AND s.connected=1",
            [ctx.thread],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(error)?;
    let Some(pid) = args["projectId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Ok((thread_space, thread_org));
    };
    let target_org: String = ctx
        .db
        .query_row(
            "SELECT org FROM spaces WHERE id=? AND kind='project' AND connected=1",
            [pid],
            |r| r.get(0),
        )
        .map_err(|_| "Choose a connected projectId in this organization.".to_owned())?;
    if !thread_org.is_empty() && target_org != thread_org {
        return Err("Choose a project in this conversation's organization.".into());
    }
    if let Some((bot_id, bot_org)) = crate::today::bots::calls::this_bot(ctx.db, ctx.thread)? {
        if !crate::today::bots::covers(ctx.db, &bot_id, &bot_org, pid)? {
            return Err("This project is outside the bot's approved scope.".into());
        }
    }
    Ok((pid.to_owned(), target_org))
}

pub(in crate::workspace) fn tool_read(ctx: &Context, args: &Value) -> ToolResult<Value> {
    let (space, org) = target_space(ctx, args)?;
    let query = args["query"]
        .as_str()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let limit = number(args, "limit", 10, 20) as usize;
    let mut stmt = ctx
        .db
        .prepare(
            "SELECT key,method,state AS status,detail,duration_secs,updated_at FROM run_lessons
             WHERE org=?1 AND space_id=?2 ORDER BY updated_at DESC LIMIT 30",
        )
        .map_err(error)?;
    let rows = stmt
        .query_map(params![org, space], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<i64>>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })
        .map_err(error)?;
    let mut lessons = Vec::new();
    for row in rows {
        let (key, method, status, detail, duration_secs, updated) = row.map_err(error)?;
        if let Some(q) = &query {
            let haystack = format!("{key} {method} {detail}").to_ascii_lowercase();
            if !haystack.contains(q) {
                continue;
            }
        }
        lessons.push(json!({
            "key": key,
            "method": method,
            "status": status,
            "detail": detail,
            "durationSecs": duration_secs,
            "updatedAt": updated
        }));
        if lessons.len() >= limit {
            break;
        }
    }

    let mut out_stmt = ctx
        .db
        .prepare(
            "SELECT o.body FROM run_outcomes o JOIN threads t ON t.id=o.thread_id
             WHERE t.space_id=?1 AND json_extract(o.body,'$.basis') IS NOT NULL
             ORDER BY o.rowid DESC LIMIT 10",
        )
        .map_err(error)?;
    let out_rows = out_stmt
        .query_map([&space], |r| r.get::<_, String>(0))
        .map_err(error)?;
    let mut recent_outcomes = Vec::new();
    for raw in out_rows {
        let raw = raw.map_err(error)?;
        let Ok(v) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let basis = v["basis"].as_str().unwrap_or("");
        let summary = v["summary"].as_str().unwrap_or("");
        if let Some(q) = &query {
            let haystack = format!("{summary} {basis}").to_ascii_lowercase();
            if !haystack.contains(q) {
                continue;
            }
        }
        recent_outcomes.push(json!({
            "status": v["status"],
            "summary": clip_one_line(&run_report::masked(summary), 160),
            "evidenceKind": v["evidenceKind"],
            "basis": clip_one_line(&run_report::masked(basis), 140),
            "caveats": v["caveats"],
            "counts": v["counts"]
        }));
        if recent_outcomes.len() >= limit.min(5) {
            break;
        }
    }
    Ok(json!({
        "spaceId": space,
        "lessons": lessons,
        "recentOutcomes": recent_outcomes
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::model::database;
    use crate::workspace::Options;
    use serde_json::json;
    use std::path::Path;
    use tempfile::tempdir;

    #[test]
    fn s3c_invalid_runner_status_is_never_saved_as_a_lesson() {
        let dir = tempdir().unwrap();
        let db = database(dir.path()).unwrap();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org) VALUES('p1','project','Proj','org1');
             INSERT INTO threads(id,space_id,title) VALUES('t1','p1','Task');",
        )
        .unwrap();

        let mut outcome = json!({
            "source":"agent_report",
            "status":"completed",
            "summary":"Ran the fixture",
            "evidence":["Fixture passed"],
            "remaining":[],
            "evidenceKind":"direct",
            "basis":"Fixture log",
            "lesson":{"key":"fixture","method":"run","outcome":"unknown","summary":"Fixture result"}
        });
        record_from_outcome(&db, "t1", "org1", &outcome, None, 1).unwrap();
        outcome["lesson"]["outcome"] = json!("fallback");
        outcome["status"] = json!("unknown");
        record_from_outcome(&db, "t1", "org1", &outcome, None, 2).unwrap();
        let count: i64 = db
            .query_row("SELECT count(*) FROM run_lessons", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0);

        outcome["status"] = json!("completed");
        record_from_outcome(&db, "t1", "org1", &outcome, None, 3).unwrap();
        let status: String = db
            .query_row("SELECT state AS status FROM run_lessons", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(status, "fallback");
    }

    #[test]
    fn lessons_respect_per_space_cap_mask_secrets_and_overwrite_for_run_evidence_tool() {
        let dir = tempdir().unwrap();
        let db = database(dir.path()).unwrap();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org) VALUES('p1','project','Proj','org1');
             INSERT INTO threads(id,space_id,title) VALUES('t1','p1','Task 1');",
        )
        .unwrap();
        let options: Options =
            serde_json::from_value(json!({"runner":"claude","model":""})).unwrap();
        let ctx = Context {
            db: &db,
            root: Path::new(dir.path()),
            thread: "t1",
            options: &options,
            notify: &|_| {},
            read_only: true,
        };
        let empty = tool_read(&ctx, &json!({})).unwrap();
        assert_eq!(empty["lessons"], json!([]));

        for i in 0..35 {
            let key = format!("k-{i}");
            let detail = format!("Run {i} Authorization: Bearer secret123");
            record_lesson(
                &db,
                &LessonEntry {
                    org: "org1",
                    space: "p1",
                    key: &key,
                    method: "vercel-cli",
                    status: LessonStatus::Completed,
                    detail: &detail,
                    duration_secs: Some(12),
                    now: 100 + i,
                },
            )
            .unwrap();
        }
        let count: i64 = db
            .query_row(
                "SELECT count(*) FROM run_lessons WHERE space_id='p1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 30);

        record_run_failure(
            &db,
            "t1",
            "org1",
            "browser-ui",
            "SSO timeout after 45s",
            Some(45),
            400,
        )
        .unwrap();
        record_from_outcome(
            &db,
            "t1",
            "org1",
            &json!({
                "source":"agent_report",
                "status":"completed",
                "summary":"Switched to CLI deploy",
                "evidence":["CLI exit 0"],
                "remaining":[],
                "evidenceKind":"direct",
                "basis":"CLI exit 0",
                "lesson":{
                    "key":"runner:browser-ui:last_failure",
                    "method":"cli-deploy",
                    "outcome":"fallback",
                    "summary":"CLI deploy succeeded in 4s after browser failure"
                }
            }),
            Some(4),
            500,
        )
        .unwrap();

        let evidence = tool_read(&ctx, &json!({"query":"browser-ui","limit":5})).unwrap();
        let lessons = evidence["lessons"].as_array().unwrap();
        assert_eq!(lessons.len(), 1);
        assert_eq!(lessons[0]["key"], "runner:browser-ui:last_failure");
        assert_eq!(lessons[0]["method"], "cli-deploy");
        assert_eq!(lessons[0]["status"], "fallback");
        assert_eq!(lessons[0]["durationSecs"], 4);

        let all = tool_read(&ctx, &json!({"limit":20})).unwrap();
        assert!(!all.to_string().contains("secret123"));
    }
}
