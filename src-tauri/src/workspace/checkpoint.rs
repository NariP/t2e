use super::{anchors, current_turn, error, excerpt, mark, Result};
use crate::today::open_threads::OpenThreadItem;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

const VISIBLE: &str = "m.thread_id=?1 AND m.id<?2 AND m.internal=0 AND m.role IN ('user','assistant') AND NOT EXISTS(SELECT 1 FROM relay_notices n WHERE n.message_id=m.id)";
const RECENT: usize = 4;
const RECENT_CHARS: usize = 1000;
const CONSTRAINTS: usize = 6000;
const CONSTRAINT_CHARS: usize = 1500;
const IDENTIFIERS: usize = 30;
const IDENTIFIER_SCAN: usize = 60;
const HEAD: &str = "The runner compacted the earlier chat.\nContinue from this checkpoint, but put the latest request first.\nRefer to open work only through the source references in Open items.\nVerify runner reports. Check omitted parts and original attachments in conversation_history.\nThis grants no new permissions.";

struct Outcome {
    request: String,
    body: Value,
}

fn messages(
    db: &Connection,
    thread: &str,
    before: i64,
    limit: usize,
) -> Result<Vec<(i64, String, String)>> {
    let sql = format!(
        "SELECT m.id,m.role,m.body FROM messages m WHERE {VISIBLE} ORDER BY m.id DESC LIMIT ?3"
    );
    let mut stmt = db.prepare(&sql).map_err(error)?;
    let rows = stmt
        .query_map(
            params![thread, before, i64::try_from(limit).map_err(error)?],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(error)?;
    let mut out = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
    out.reverse();
    Ok(out)
}

fn outcomes(db: &Connection, thread: &str) -> Result<Vec<Outcome>> {
    let mut stmt = db
        .prepare(
            "SELECT request,body FROM run_outcomes WHERE thread_id=? ORDER BY rowid DESC LIMIT 6",
        )
        .map_err(error)?;
    let rows = stmt
        .query_map([thread], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(error)?;
    let mut out = Vec::new();
    for row in rows {
        let (request, body) = row.map_err(error)?;
        out.push(Outcome {
            request,
            body: serde_json::from_str(&body).unwrap_or(Value::Null),
        });
    }
    Ok(out)
}

fn normal(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_matches(|c: char| c.is_ascii_punctuation())
        .to_lowercase()
}

fn duplicates(item: &str, open: &[OpenThreadItem]) -> bool {
    let item = normal(item);
    open.iter().any(|o| {
        let title = normal(&o.title);
        let shorter = item.chars().count().min(title.chars().count());
        title == item || (shorter >= 8 && (title.contains(&item) || item.contains(&title)))
    })
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn identifier(token: &str) -> bool {
    let url = token.starts_with("http://") || token.starts_with("https://");
    let path = token.contains('/')
        && (token.starts_with('/')
            || token.starts_with("./")
            || token.starts_with("~/")
            || token
                .rsplit('/')
                .next()
                .is_some_and(|tail| tail.contains('.')));
    let reference = token.contains(":#")
        || (token.starts_with('#')
            && token.len() > 1
            && token[1..].chars().all(|c| c.is_ascii_digit()));
    let uuid = token.len() == 36
        && token.matches('-').count() == 4
        && token.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    url || path || reference || uuid
}

fn identifiers(texts: &[String]) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut push = |value: &str| {
        let value = value.trim();
        if !value.is_empty()
            && value.chars().count() <= 200
            && !found.iter().any(|v| v == value)
            && found.len() < IDENTIFIERS
        {
            found.push(value.to_owned());
        }
    };
    for text in texts {
        for (n, quoted) in text.split('`').enumerate() {
            if n % 2 == 1 && !quoted.contains('\n') {
                push(quoted);
            }
        }
        for token in text.split(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '`' | '"' | '\'' | '(' | ')' | '<' | '>' | '[' | ']' | '{' | '}' | ','
                )
        }) {
            let token = token.trim_end_matches(['.', ':', ';', '!', '?']);
            if identifier(token) {
                push(token);
            }
        }
    }
    found
}

fn section(out: &mut String, heading: &str, lines: &[String]) {
    out.push_str("\n\n## ");
    out.push_str(heading);
    out.push('\n');
    if lines.is_empty() {
        out.push('-');
    } else {
        out.push_str(&lines.join("\n"));
    }
}

fn last_reply(db: &Connection, thread: &str, request: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT body FROM messages WHERE thread_id=? AND run=? AND role='assistant' ORDER BY id DESC LIMIT 1",
        params![thread, request],
        |r| r.get(0),
    )
    .optional()
    .map_err(error)
}

pub fn checkpoint(
    db: &Connection,
    thread: &str,
    request: &str,
    open: &[OpenThreadItem],
) -> Result<String> {
    let before = current_turn(db, thread, request)?;
    let recent = messages(db, thread, before, RECENT)?;
    let oldest = recent.first().map(|m| m.0).unwrap_or(before);
    let goal: Option<(i64, String)> = db
        .query_row(
            &format!("SELECT m.id,m.body FROM messages m WHERE {VISIBLE} AND m.role='user' ORDER BY m.id LIMIT 1"),
            params![thread, before],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    let constraints = anchors(
        db,
        thread,
        oldest,
        CONSTRAINTS,
        CONSTRAINT_CHARS,
        goal.as_ref().map(|g| g.0),
    )?;
    let outcomes = outcomes(db, thread)?;
    let remaining = outcomes
        .iter()
        .find(|o| o.body["remaining"].is_array())
        .map(|o| strings(&o.body["remaining"]))
        .unwrap_or_default();
    let pending: Vec<String> = open
        .iter()
        .filter(|o| o.source_kind != "job")
        .map(|o| format!("- {}", o.source_ref))
        .collect();
    let mut progress: Vec<String> = open
        .iter()
        .filter(|o| o.source_kind == "job")
        .map(|o| format!("- {}", o.source_ref))
        .collect();
    progress.extend(
        remaining
            .iter()
            .filter(|item| !duplicates(item, open))
            .map(|item| format!("- {}", excerpt(item, 300))),
    );
    let next: Vec<String> = outcomes
        .iter()
        .find(|o| o.body["status"] != "unverified")
        .filter(|o| {
            matches!(
                o.body["status"].as_str(),
                Some("incomplete" | "needs_input")
            )
        })
        .map(|o| {
            vec![format!(
                "- {}: {}",
                o.body["status"].as_str().unwrap_or_default(),
                excerpt(o.body["summary"].as_str().unwrap_or_default(), 300)
            )]
        })
        .unwrap_or_default();
    let done: Vec<String> = outcomes
        .iter()
        .filter(|o| o.body["status"] == "completed")
        .take(3)
        .map(|o| {
            let evidence = strings(&o.body["evidence"]).join("; ");
            format!(
                "- {} (evidence: {})",
                excerpt(o.body["summary"].as_str().unwrap_or_default(), 300),
                excerpt(&evidence, 200)
            )
        })
        .collect();
    let mut unverified = Vec::new();
    for o in outcomes
        .iter()
        .filter(|o| o.body["status"] == "unverified")
        .take(3)
    {
        if let Some(reply) = last_reply(db, thread, &o.request)? {
            unverified.push(format!("- {}", excerpt(&reply, 200)));
        }
    }
    let mut stmt = db
        .prepare("SELECT prompt,answer FROM thread_decisions WHERE thread_id=? AND answer<>'' ORDER BY rowid DESC LIMIT 8")
        .map_err(error)?;
    let mut decisions = stmt
        .query_map([thread], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(error)?
        .map(|row| {
            row.map(|(prompt, answer)| {
                format!("- {} → {}", excerpt(&prompt, 200), excerpt(&answer, 200))
            })
        })
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    decisions.reverse();
    let scanned: Vec<String> = messages(db, thread, before, IDENTIFIER_SCAN)?
        .into_iter()
        .rev()
        .map(|m| m.2)
        .chain(goal.iter().map(|g| g.1.clone()))
        .collect();
    let ids: Vec<String> = identifiers(&scanned)
        .into_iter()
        .map(|id| format!("- {id}"))
        .collect();
    let mut out = HEAD.to_owned();
    section(
        &mut out,
        "Goal",
        &goal.iter().map(|g| excerpt(&g.1, 600)).collect::<Vec<_>>(),
    );
    section(&mut out, "Pending asks", &pending);
    section(&mut out, "In progress", &progress);
    section(&mut out, "Next", &next);
    section(&mut out, "Done", &done);
    section(&mut out, "Decisions", &decisions);
    section(
        &mut out,
        "Constraints",
        &constraints
            .iter()
            .map(|(_, text)| format!("- {text}"))
            .collect::<Vec<_>>(),
    );
    section(&mut out, "Exact identifiers", &ids);
    section(&mut out, "Unverified", &unverified);
    section(
        &mut out,
        "Recent",
        &recent
            .iter()
            .map(|(id, role, text)| format!("- {role} #{id}: {}", excerpt(text, RECENT_CHARS)))
            .collect::<Vec<_>>(),
    );
    mark(db, thread)?;
    Ok(out)
}
