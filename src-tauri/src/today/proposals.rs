use super::{err, Result};
use chrono::{Datelike, Days, Local, NaiveTime, TimeZone, Timelike};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
#[cfg(test)]
#[path = "proposal_tests.rs"]
mod tests;

pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS proposal_activity(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,at INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS proposal_activity_at ON proposal_activity(at);CREATE TABLE IF NOT EXISTS proposal_tool(id INTEGER PRIMARY KEY,org TEXT NOT NULL,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,connector TEXT NOT NULL,action TEXT NOT NULL,at INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS proposal_tool_at ON proposal_tool(at);CREATE TABLE IF NOT EXISTS proposal_data(id INTEGER PRIMARY KEY REFERENCES today_proposals(id) ON DELETE CASCADE,org TEXT NOT NULL,kind TEXT NOT NULL,fingerprint TEXT NOT NULL,spaces TEXT NOT NULL,action_names TEXT NOT NULL,UNIQUE(org,kind,fingerprint));CREATE TABLE IF NOT EXISTS proposal_scan(org TEXT PRIMARY KEY,day TEXT NOT NULL);CREATE TABLE IF NOT EXISTS proposal_card(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,proposal INTEGER NOT NULL REFERENCES today_proposals(id) ON DELETE CASCADE,message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS proposal_details(id INTEGER PRIMARY KEY REFERENCES today_proposals(id) ON DELETE CASCADE,day TEXT NOT NULL,details TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS proposal_day ON proposal_details(day);
CREATE TABLE IF NOT EXISTS proposal_judgments(id INTEGER PRIMARY KEY,org TEXT NOT NULL,day TEXT NOT NULL,kind TEXT NOT NULL,fingerprint TEXT NOT NULL,outcome TEXT NOT NULL,record TEXT NOT NULL,at INTEGER NOT NULL DEFAULT(unixepoch()));";

const DIRECT_REQUEST: &str = "m.internal=0 AND m.role='user'
    AND NOT EXISTS(SELECT 1 FROM routine_runs WHERE id=m.request)
    AND NOT EXISTS(SELECT 1 FROM bot_auto WHERE id=m.request)
    AND NOT EXISTS(SELECT 1 FROM tasks WHERE request=m.request)
    AND NOT EXISTS(SELECT 1 FROM bot_flow_jobs WHERE request=m.request)
    AND NOT EXISTS(SELECT 1 FROM restart_resume_links WHERE target=m.request)
    AND NOT EXISTS(SELECT 1 FROM runner_switches WHERE target=m.request)
    AND NOT EXISTS(SELECT 1 FROM followups WHERE thread=m.thread AND request=m.request)";

pub(crate) fn last_words(db: &Connection, thread: &str) -> Result<Option<String>> {
    let last: Option<(String, bool)> = db
        .query_row(
            &format!(
                "SELECT m.body,({DIRECT_REQUEST}) FROM messages m
                 WHERE m.thread=? AND m.role='user' ORDER BY m.id DESC LIMIT 1"
            ),
            [thread],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    Ok(last.filter(|(_, direct)| *direct).map(|(text, _)| text))
}

pub fn note(db: &Connection, id: i64, at: i64) -> Result<()> {
    let noted = db
        .execute(
            &format!("INSERT OR IGNORE INTO proposal_activity SELECT m.id,?2 FROM messages m WHERE m.id=?1 AND {DIRECT_REQUEST}"),
            params![id, at],
        )
        .map_err(err)?;
    if noted == 1 {
        if let Err(reason) = super::feedback::on_user_message(db, id, at) {
            eprintln!("Correction check failed: {reason}");
        }
    }
    Ok(())
}
pub fn validate_context(
    db: &Connection,
    org: &str,
    thread: &str,
    project: Option<&str>,
) -> Result<()> {
    let ok:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND (s.org=? OR (s.id='today' AND s.kind='today' AND s.org='')) AND s.connected=1 AND t.archived=0 AND (CASE WHEN s.kind='project' THEN s.id ELSE NULL END) IS ?)",params![thread,org,project],|r|r.get(0)).map_err(err)?;
    if ok {
        Ok(())
    } else {
        Err("Choose the conversation owning this connector action.".into())
    }
}
pub fn record(
    db: &Connection,
    org: &str,
    thread: &str,
    connector: &str,
    action: &str,
    at: i64,
) -> Result<()> {
    db.execute("INSERT INTO proposal_tool(org,thread,connector,action,at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND (s.org=? OR (s.id='today' AND s.org='')))",params![org,thread,connector,action,at,thread,org]).map_err(err)?;
    Ok(())
}
#[derive(Debug)]
struct Work {
    space: String,
    at: i64,
    words: BTreeSet<String>,
    intent: BTreeSet<String>,
    title: String,
    message: i64,
}
const LONG_PROMPT_WORDS: usize = 12;
const INTENT_WORDS: usize = 12;
const PARTICLES: [&str; 14] = [
    "에서", "으로", "에게", "까지", "부터", "을", "를", "이", "가", "은", "는", "로", "에", "도",
];
fn intent(words: &[String]) -> BTreeSet<String> {
    let mut seen = BTreeSet::new();
    for word in words {
        let stem = PARTICLES
            .iter()
            .find_map(|p| {
                word.strip_suffix(p)
                    .filter(|rest| rest.chars().count() >= 2)
            })
            .unwrap_or(word);
        seen.insert(stem.to_owned());
        if seen.len() == INTENT_WORDS {
            break;
        }
    }
    seen
}
fn similar(a: &Work, b: &Work) -> bool {
    if a.words.intersection(&b.words).count() * 2 >= a.words.union(&b.words).count() {
        return true;
    }
    a.words.len() >= LONG_PROMPT_WORDS
        && b.words.len() >= LONG_PROMPT_WORDS
        && a.intent.intersection(&b.intent).count() * 2 >= a.intent.len().min(b.intent.len())
}
struct Candidate {
    kind: &'static str,
    evidence: Value,
    signature: String,
    spaces: BTreeSet<String>,
    steps: Vec<String>,
}
fn tokens(text: &str) -> Vec<String> {
    text.split_whitespace()
        .filter(|w| !w.contains(['/', ':', '@', '=']) && !w.starts_with("sk-"))
        .flat_map(|w| w.split(|c: char| !c.is_alphanumeric()))
        .filter(|w| (2..=35).contains(&w.chars().count()) && !w.chars().all(|c| c.is_ascii_digit()))
        .take(45)
        .map(str::to_lowercase)
        .collect()
}
fn candidates(db: &Connection, org: &str, since: i64) -> Result<Vec<Candidate>> {
    let mut result = Vec::new();
    let mut q=db.prepare(&format!("SELECT t.space,a.at,substr(m.body,1,1024),m.id FROM proposal_activity a JOIN messages m ON m.id=a.message JOIN threads t ON t.id=m.thread JOIN spaces s ON s.id=t.space WHERE (CASE WHEN s.id='today' AND s.org='' THEN 'personal' ELSE s.org END)=? AND s.connected=1 AND a.at>=? AND {DIRECT_REQUEST} ORDER BY a.at DESC,a.message DESC LIMIT 300")).map_err(err)?;
    let jobs = q
        .query_map(params![org, since], |r| {
            let words = tokens(&r.get::<_, String>(2)?);
            let title = words.iter().take(40).cloned().collect::<Vec<_>>().join(" ");
            Ok(Work {
                space: r.get(0)?,
                at: r.get(1)?,
                intent: intent(&words),
                words: words.into_iter().collect(),
                title,
                message: r.get(3)?,
            })
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut used = BTreeSet::new();
    for (i, job) in jobs.iter().enumerate() {
        if used.contains(&i) || job.words.len() < 2 {
            continue;
        }
        let group: Vec<_> = jobs
            .iter()
            .enumerate()
            .skip(i)
            .filter(|(j, v)| !used.contains(j) && v.words.len() >= 2 && similar(job, v))
            .collect();
        if group.len() < 3 {
            continue;
        }
        let mut days = BTreeSet::new();
        let mut times = BTreeMap::new();
        let mut weekdays = BTreeMap::new();
        let mut spaces = BTreeSet::new();
        for (_, v) in &group {
            if let Some(time) = Local.timestamp_opt(v.at, 0).single() {
                days.insert(time.date_naive());
                *times.entry(time.hour()).or_insert(0) += 1;
                *weekdays
                    .entry(time.weekday().num_days_from_monday())
                    .or_insert(0) += 1;
            }
            spaces.insert(v.space.clone());
        }
        if days.len() < 2 {
            continue;
        }
        let kind = if times.values().chain(weekdays.values()).any(|n| *n >= 3) {
            "routine"
        } else if spaces.len() > 1 {
            "bot"
        } else {
            "skill"
        };
        let evidence = json!(group
            .iter()
            .take(8)
            .map(|(_, w)| json!({"message":w.message,"text":w.title}))
            .collect::<Vec<_>>());
        let mut signature = job.words.clone();
        let mut shared = BTreeMap::<&String, usize>::new();
        for (j, v) in &group {
            used.insert(*j);
            signature.retain(|w| v.words.contains(w));
            for word in &v.intent {
                *shared.entry(word).or_default() += 1;
            }
        }
        if signature.is_empty() {
            signature = shared
                .into_iter()
                .filter(|(_, n)| n * 2 > group.len())
                .map(|(w, _)| w.clone())
                .collect();
        }
        if signature.is_empty() {
            continue;
        }
        result.push(Candidate {
            kind,
            evidence,
            signature: signature.into_iter().collect::<Vec<_>>().join(" "),
            spaces,
            steps: vec![],
        });
    }
    let mut receipts=db.prepare("SELECT p.thread,t.space,p.connector,p.action FROM (SELECT * FROM proposal_tool WHERE org=? AND at>=? ORDER BY id DESC LIMIT 2000)p JOIN threads t ON t.id=p.thread JOIN spaces s ON s.id=t.space WHERE (s.org=? OR (s.id='today' AND s.org='')) AND s.connected=1 ORDER BY p.id").map_err(err)?;
    let mut sequences = BTreeMap::<(String, String), Vec<String>>::new();
    for row in receipts
        .query_map(params![org, since, org], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(err)?
    {
        let (thread, space, connector, action) = row.map_err(err)?;
        sequences
            .entry((thread, space))
            .or_default()
            .push(format!("{connector}/{action}"));
    }
    let mut groups = BTreeMap::<Vec<String>, Vec<String>>::new();
    for ((_, space), sequence) in sequences {
        if (3..=12).contains(&sequence.len()) {
            groups.entry(sequence).or_default().push(space);
        }
    }
    for (sequence, spaces) in groups {
        if spaces.len() < 3 {
            continue;
        }
        let steps = sequence
            .iter()
            .filter_map(|s| s.split_once('/').map(|(_, action)| action.to_owned()))
            .collect::<Vec<_>>();
        result.push(Candidate {
            kind: "script",
            evidence: json!(sequence),
            signature: sequence.join("|"),
            spaces: spaces.into_iter().collect(),
            steps,
        });
    }
    Ok(result)
}
#[path = "proposal_scan.rs"]
mod scan;
pub use scan::{tick, tick_with};
#[path = "proposal_card.rs"]
mod cards;
#[cfg(test)]
use cards::pending;
pub use cards::{brief_items, card, choose, decide};

#[cfg(test)]
pub(crate) fn pending_for_tests(db: &Connection, org: &str) -> Vec<(String, String)> {
    pending(db, org, &[])
        .unwrap()
        .into_iter()
        .map(|p| (p.kind, p.title))
        .collect()
}

pub(crate) struct Improvement<'a> {
    pub org: &'a str,
    pub day: &'a str,
    pub id: i64,
    pub space: &'a str,
    pub title: &'a str,
    pub procedure: &'a str,
    pub message: i64,
}

pub(crate) fn surface_improvement(db: &Connection, item: &Improvement) -> Result<bool> {
    let key = format!("improvement:{}", item.id);
    let known: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM proposal_data WHERE org=? AND fingerprint=?)",
            params![item.org, key],
            |r| r.get(0),
        )
        .map_err(err)?;
    if known || !scan::remaining(db, item.day)? {
        return Ok(false);
    }
    db.execute(
        "INSERT INTO today_proposals(org,title,state) VALUES(?,?,'pending')",
        params![item.org, item.title],
    )
    .map_err(err)?;
    let id = db.last_insert_rowid();
    db.execute(
        "INSERT INTO proposal_data VALUES(?,?,'skill',?,?,'[]')",
        params![id, item.org, key, json!([item.space]).to_string()],
    )
    .map_err(err)?;
    let details = json!({"summary":"대화 반응에서 나온 고칠 점","procedure":item.procedure,
        "evidence":[{"message":item.message,"text":item.title}]});
    db.execute(
        "INSERT INTO proposal_details VALUES(?,?,?)",
        params![id, item.day, details.to_string()],
    )
    .map_err(err)?;
    Ok(true)
}

pub(crate) fn json_body(text: &str) -> &str {
    let text = text.trim();
    text.strip_prefix("```json")
        .or_else(|| text.strip_prefix("```"))
        .and_then(|body| body.strip_suffix("```"))
        .unwrap_or(text)
        .trim()
}
