use super::{err, Result};
use chrono::{Datelike, Days, Local, NaiveTime, TimeZone, Timelike};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
#[cfg(test)]
#[path = "proposal_tests.rs"]
mod tests;

pub const SCHEMA:&str="CREATE TABLE IF NOT EXISTS proposal_activity(message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,at INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS proposal_activity_at ON proposal_activity(at);CREATE TABLE IF NOT EXISTS proposal_tool(id INTEGER PRIMARY KEY,org TEXT NOT NULL,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,connector TEXT NOT NULL,action TEXT NOT NULL,at INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS proposal_tool_at ON proposal_tool(at);CREATE TABLE IF NOT EXISTS proposal_data(id INTEGER PRIMARY KEY REFERENCES today_proposals(id) ON DELETE CASCADE,org TEXT NOT NULL,kind TEXT NOT NULL,fingerprint TEXT NOT NULL,spaces TEXT NOT NULL,action_names TEXT NOT NULL,UNIQUE(org,kind,fingerprint));CREATE TABLE IF NOT EXISTS proposal_scan(org TEXT PRIMARY KEY,day TEXT NOT NULL);CREATE TABLE IF NOT EXISTS proposal_card(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,proposal INTEGER NOT NULL REFERENCES today_proposals(id) ON DELETE CASCADE,message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE);";

pub fn note(db: &Connection, id: i64, at: i64) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO proposal_activity VALUES(?,?)",
        params![id, at],
    )
    .map_err(err)?;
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
    db.execute("INSERT INTO proposal_tool(org,thread,connector,action,at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND s.org=?)",params![org,thread,connector,action,at,thread,org]).map_err(err)?;
    Ok(())
}
#[derive(Debug)]
struct Work {
    space: String,
    at: i64,
    words: BTreeSet<String>,
    title: String,
}
struct Candidate {
    kind: &'static str,
    title: String,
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
    let mut q=db.prepare("SELECT t.space,a.at,substr(m.body,1,1024) FROM proposal_activity a JOIN messages m ON m.id=a.message JOIN threads t ON t.id=m.thread JOIN spaces s ON s.id=t.space WHERE s.org=? AND s.connected=1 AND a.at>=? AND m.role='user' ORDER BY a.at DESC,a.message DESC LIMIT 300").map_err(err)?;
    let jobs = q
        .query_map(params![org, since], |r| {
            let words = tokens(&r.get::<_, String>(2)?);
            let title = words.iter().take(12).cloned().collect::<Vec<_>>().join(" ");
            Ok(Work {
                space: r.get(0)?,
                at: r.get(1)?,
                words: words.into_iter().collect(),
                title,
            })
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut used = BTreeSet::new();
    for (i, job) in jobs.iter().enumerate() {
        if used.contains(&i) || job.words.len() < 3 {
            continue;
        }
        let group: Vec<_> = jobs
            .iter()
            .enumerate()
            .skip(i)
            .filter(|(j, v)| {
                !used.contains(j)
                    && v.words.len() >= 3
                    && job.words.intersection(&v.words).count() * 2
                        >= job.words.union(&v.words).count()
            })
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
        let mut signature = job.words.clone();
        for (j, v) in group {
            used.insert(j);
            signature.retain(|w| v.words.contains(w));
        }
        if signature.is_empty() {
            continue;
        }
        result.push(Candidate {
            kind,
            title: job.title.clone(),
            signature: signature.into_iter().collect::<Vec<_>>().join(" "),
            spaces,
            steps: vec![],
        });
    }
    let mut receipts=db.prepare("SELECT p.thread,t.space,p.connector,p.action FROM (SELECT * FROM proposal_tool WHERE org=? AND at>=? ORDER BY id DESC LIMIT 2000)p JOIN threads t ON t.id=p.thread JOIN spaces s ON s.id=t.space WHERE s.org=? AND s.connected=1 ORDER BY p.id").map_err(err)?;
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
            title: steps.join(" → "),
            signature: sequence.join("|"),
            spaces: spaces.into_iter().collect(),
            steps,
        });
    }
    Ok(result)
}
pub fn tick(db: &mut Connection, now: i64) -> Result<Option<i64>> {
    let time = Local
        .timestamp_opt(now, 0)
        .single()
        .ok_or("Invalid clock")?;
    let date = time.date_naive();
    let since = now - 30 * 86400;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    tx.execute("DELETE FROM proposal_tool WHERE at<?", [since])
        .map_err(err)?;
    tx.execute("DELETE FROM proposal_activity WHERE at<?", [since])
        .map_err(err)?;
    let orgs=tx.prepare("SELECT DISTINCT s.org FROM proposal_activity a JOIN messages m ON m.id=a.message JOIN threads t ON t.id=m.thread JOIN spaces s ON s.id=t.space WHERE s.org<>'' AND s.connected=1 AND a.at>=? UNION SELECT DISTINCT org FROM proposal_tool WHERE at>=?").map_err(err)?.query_map(params![since,since],|r|r.get::<_,String>(0)).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    if orgs.is_empty() {
        tx.commit().map_err(err)?;
        return Ok(None);
    }
    if time.hour() >= 4 {
        for org in orgs {
            let inserted=tx.execute("INSERT INTO proposal_scan VALUES(?,?) ON CONFLICT(org) DO UPDATE SET day=excluded.day WHERE proposal_scan.day<excluded.day",params![org,date.to_string()]).map_err(err)?;
            if inserted == 0 {
                continue;
            }
            let mut created = 0;
            for item in candidates(&tx, &org, since)? {
                let key = format!("{:x}", Sha256::digest(item.signature.as_bytes()));
                let known:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM proposal_data WHERE org=? AND kind=? AND fingerprint=?)",params![org,item.kind,key],|r|r.get(0)).map_err(err)?;
                if known {
                    continue;
                }
                tx.execute(
                    "INSERT INTO today_proposals(org,title,state) VALUES(?,?,'pending')",
                    params![org, item.title],
                )
                .map_err(err)?;
                tx.execute(
                    "INSERT INTO proposal_data VALUES(?,?,?,?,?,?)",
                    params![
                        tx.last_insert_rowid(),
                        org,
                        item.kind,
                        key,
                        json!(item.spaces).to_string(),
                        json!(item.steps).to_string()
                    ],
                )
                .map_err(err)?;
                created += 1;
                if created == 3 {
                    break;
                }
            }
        }
    }
    tx.commit().map_err(err)?;
    let next = if time.hour() < 4 {
        date
    } else {
        date.checked_add_days(Days::new(1)).ok_or("Invalid day")?
    };
    super::reports::stamp(
        next,
        NaiveTime::from_hms_opt(4, 0, 0).ok_or("Invalid hour")?,
    )
    .map(Some)
}
#[path = "proposal_card.rs"]
mod cards;
pub use cards::{card, choose, decide, pending};
