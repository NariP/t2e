use super::{err, Result};
use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(crate) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS bot_log(id INTEGER PRIMARY KEY,bot TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,org TEXT NOT NULL,key TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,date TEXT NOT NULL,source TEXT NOT NULL DEFAULT '',tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags)),created INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(bot,key));CREATE INDEX IF NOT EXISTS bot_log_recent ON bot_log(bot,date DESC,id DESC);";

pub(crate) const TITLE_MAX: usize = 80;
pub(crate) const BODY_MAX: usize = 4000;
const KEY_MAX: usize = 80;
const SOURCE_MAX: usize = 200;
const TAGS_MAX: usize = 8;
const TAG_MAX: usize = 32;
const PAGE_DEFAULT: usize = 10;
const PAGE_MAX: usize = 50;
pub(crate) const INDEX_ENTRIES: usize = 10;
pub(crate) const INDEX_DAYS: i64 = 30;

#[derive(Deserialize, Debug)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Call {
    Add {
        key: Option<String>,
        title: String,
        body: String,
        source: Option<String>,
        #[serde(default)]
        tags: Vec<String>,
    },
    List {
        limit: Option<usize>,
        before: Option<String>,
    },
    Read {
        key: String,
    },
    Search {
        query: String,
        limit: Option<usize>,
    },
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    pub key: String,
    pub title: String,
    pub date: String,
    pub source: String,
    pub tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    pub created: i64,
    pub updated: i64,
}

pub(crate) struct NewEntry<'a> {
    pub key: Option<&'a str>,
    pub title: &'a str,
    pub body: &'a str,
    pub source: &'a str,
    pub tags: &'a [String],
    pub date: NaiveDate,
}

const COLUMNS: &str = "key,title,date,source,tags,created,updated,body";

fn entry(row: &Row, with_body: bool) -> rusqlite::Result<Entry> {
    let tags: String = row.get(4)?;
    Ok(Entry {
        key: row.get(0)?,
        title: row.get(1)?,
        date: row.get(2)?,
        source: row.get(3)?,
        tags: serde_json::from_str(&tags).unwrap_or_default(),
        created: row.get(5)?,
        updated: row.get(6)?,
        body: if with_body { Some(row.get(7)?) } else { None },
    })
}

fn one_line(value: &str, name: &str, max: usize) -> Result<String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > max || value.contains(['\n', '\r']) {
        return Err(format!("{name} must be one line of 1 to {max} characters."));
    }
    Ok(value.to_owned())
}

fn slug(title: &str) -> String {
    let words: Vec<String> = title
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .take(6)
        .map(str::to_lowercase)
        .collect();
    words.join("-").chars().take(40).collect()
}

fn fresh_key(db: &Connection, bot: &str, date: NaiveDate, title: &str) -> Result<String> {
    let base = match slug(title) {
        s if s.is_empty() => date.to_string(),
        s => format!("{date}-{s}"),
    };
    let taken = |key: &str| -> Result<bool> {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM bot_log WHERE bot=? AND key=?)",
            params![bot, key],
            |r| r.get(0),
        )
        .map_err(err)
    };
    if !taken(&base)? {
        return Ok(base);
    }
    for n in 2.. {
        let key = format!("{base}-{n}");
        if !taken(&key)? {
            return Ok(key);
        }
    }
    unreachable!()
}

pub(crate) fn add(
    db: &Connection,
    org: &str,
    bot: &str,
    input: NewEntry,
    now: i64,
) -> Result<(Entry, bool)> {
    let title = one_line(input.title, "title", TITLE_MAX)?;
    let body = input.body.trim();
    if body.chars().count() > BODY_MAX {
        return Err(format!("body is at most {BODY_MAX} characters."));
    }
    let source = match input.source.trim() {
        "" => String::new(),
        s => one_line(s, "source", SOURCE_MAX)?,
    };
    if input.tags.len() > TAGS_MAX {
        return Err(format!("At most {TAGS_MAX} tags."));
    }
    let tags = input
        .tags
        .iter()
        .map(|t| one_line(t, "each tag", TAG_MAX))
        .collect::<Result<Vec<_>>>()?;
    let key = match input.key {
        Some(k) => one_line(k, "key", KEY_MAX)?,
        None => fresh_key(db, bot, input.date, &title)?,
    };
    let existed: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM bot_log WHERE bot=? AND key=?)",
            params![bot, key],
            |r| r.get(0),
        )
        .map_err(err)?;
    db.execute(
        "INSERT INTO bot_log(bot,org,key,title,body,date,source,tags,created,updated) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)
         ON CONFLICT(bot,key) DO UPDATE SET title=excluded.title,body=excluded.body,source=excluded.source,tags=excluded.tags,updated=excluded.updated",
        params![bot, org, key, title, body, input.date.to_string(), source, json!(tags).to_string(), now],
    )
    .map_err(err)?;
    let saved = read(db, org, bot, &key)?;
    Ok((saved, existed))
}

pub(crate) fn read(db: &Connection, org: &str, bot: &str, key: &str) -> Result<Entry> {
    db.query_row(
        &format!("SELECT {COLUMNS} FROM bot_log WHERE bot=? AND org=? AND key=?"),
        params![bot, org, key.trim()],
        |r| entry(r, true),
    )
    .optional()
    .map_err(err)?
    .ok_or_else(|| format!("No work log entry has the key \"{}\".", key.trim()))
}

fn page(limit: Option<usize>) -> usize {
    limit.unwrap_or(PAGE_DEFAULT).clamp(1, PAGE_MAX)
}

pub(crate) fn list(
    db: &Connection,
    org: &str,
    bot: &str,
    limit: Option<usize>,
    before: Option<&str>,
) -> Result<(Vec<Entry>, Option<String>)> {
    let limit = page(limit);
    let cursor: Option<(String, i64)> = match before {
        None => None,
        Some(key) => Some(
            db.query_row(
                "SELECT date,id FROM bot_log WHERE bot=? AND org=? AND key=?",
                params![bot, org, key.trim()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(err)?
            .ok_or_else(|| format!("No work log entry has the key \"{}\".", key.trim()))?,
        ),
    };
    let (date, id) = cursor.unwrap_or_else(|| ("9999-12-31".into(), i64::MAX));
    let mut stmt = db
        .prepare(&format!(
            "SELECT {COLUMNS} FROM bot_log WHERE bot=?1 AND org=?2 AND (date<?3 OR (date=?3 AND id<?4))
             ORDER BY date DESC,id DESC LIMIT ?5"
        ))
        .map_err(err)?;
    let mut rows = stmt
        .query_map(params![bot, org, date, id, limit as i64 + 1], |r| {
            entry(r, false)
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let more = rows.len() > limit;
    rows.truncate(limit);
    let next = more.then(|| rows.last().map(|e| e.key.clone())).flatten();
    Ok((rows, next))
}

pub(crate) fn search(
    db: &Connection,
    org: &str,
    bot: &str,
    query: &str,
    limit: Option<usize>,
) -> Result<Vec<Entry>> {
    let query = one_line(query, "query", 200)?;
    let pattern = format!(
        "%{}%",
        query
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let mut stmt = db
        .prepare(&format!(
            "SELECT {COLUMNS} FROM bot_log WHERE bot=?1 AND org=?2
             AND (key LIKE ?3 ESCAPE '\\' OR title LIKE ?3 ESCAPE '\\' OR body LIKE ?3 ESCAPE '\\')
             ORDER BY date DESC,id DESC LIMIT ?4"
        ))
        .map_err(err)?;
    let rows = stmt
        .query_map(params![bot, org, pattern, page(limit) as i64], |r| {
            entry(r, false)
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    Ok(rows)
}

pub(crate) fn index(db: &Connection, bot: &str, today: NaiveDate) -> Result<String> {
    let since = (today - chrono::Duration::days(INDEX_DAYS)).to_string();
    let mut stmt = db
        .prepare("SELECT key,title,date FROM bot_log WHERE bot=? AND date>=? ORDER BY date DESC,id DESC LIMIT ?")
        .map_err(err)?;
    let lines = stmt
        .query_map(params![bot, since, INDEX_ENTRIES as i64], |r| {
            Ok(format!(
                "- {} · {} · {}",
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    if lines.is_empty() {
        return Ok(String::new());
    }
    Ok(format!(
        "Latest entries of this bot's work log (key · title · date). Read one with bot_log {{\"action\":\"read\",\"key\":...}}; older entries stay searchable with bot_log search.\n{}",
        lines.join("\n")
    ))
}

pub(crate) fn call(
    db: &Connection,
    org: &str,
    bot: &str,
    call: Call,
    now: i64,
    today: NaiveDate,
) -> Result<Value> {
    match call {
        Call::Add {
            key,
            title,
            body,
            source,
            tags,
        } => {
            let (saved, updated) = add(
                db,
                org,
                bot,
                NewEntry {
                    key: key.as_deref(),
                    title: &title,
                    body: &body,
                    source: source.as_deref().unwrap_or(""),
                    tags: &tags,
                    date: today,
                },
                now,
            )?;
            Ok(json!({"entry":saved,"updated":updated}))
        }
        Call::List { limit, before } => {
            let (entries, next) = list(db, org, bot, limit, before.as_deref())?;
            Ok(json!({"entries":entries,"nextBefore":next}))
        }
        Call::Read { key } => Ok(json!({"entry":read(db, org, bot, &key)?})),
        Call::Search { query, limit } => {
            Ok(json!({"entries":search(db, org, bot, &query, limit)?,"query":query.trim()}))
        }
    }
}

pub(crate) fn view(
    db: &Connection,
    org: &str,
    bot: &str,
    query: Option<&str>,
    limit: Option<usize>,
    before: Option<&str>,
) -> Result<Value> {
    match query.map(str::trim).filter(|q| !q.is_empty()) {
        Some(q) => Ok(json!({"entries":search(db, org, bot, q, limit)?,"nextBefore":null})),
        None => {
            let (entries, next) = list(db, org, bot, limit, before)?;
            Ok(json!({"entries":entries,"nextBefore":next}))
        }
    }
}

#[cfg(test)]
#[path = "bot_log_tests.rs"]
mod tests;
