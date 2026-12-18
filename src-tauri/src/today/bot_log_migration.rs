use super::{err, log, memory, Result};
use crate::today::memory_sections::Memory;
use chrono::{Datelike, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

const KEEP_MARKERS: [&str; 18] = [
    "교훈",
    "원칙",
    "규칙",
    "금지",
    "하지 말",
    "말 것",
    "말기",
    "않는다",
    "안 한다",
    "항상",
    "반드시",
    "절대",
    "선호",
    "주의",
    "피드백",
    "싫어",
    "원한다",
    "기본값",
];
const KEEP_WORDS: [&str; 6] = ["never", "always", "must", "lesson", "lessons", "rule"];
const KEEP_PHRASES: [&str; 2] = ["do not", "don't"];
const LEADING: usize = 20;
const STRONG_MARKERS: [&str; 10] = [
    "완료",
    "머지",
    "배포",
    "발송",
    "제출",
    "끝냄",
    "출시",
    "진행 중",
    "진행중",
    "미완",
];
const WEAK_MARKERS: [&str; 8] = [
    "확인", "저장", "보고", "대기", "확정", "반영", "종료", "마감",
];
const STATUS_WORDS: [&str; 12] = [
    "done",
    "merged",
    "deployed",
    "shipped",
    "released",
    "completed",
    "finished",
    "submitted",
    "reported",
    "pending",
    "fixed",
    "verified",
];
const STATUS_STARTS: [&str; 6] = [
    "남은 일",
    "미완",
    "결정 대기",
    "진행 중",
    "다음 할 일",
    "todo",
];

fn bare(line: &str) -> &str {
    let s = line.trim();
    ["- ", "* ", "• "]
        .iter()
        .find_map(|p| s.strip_prefix(p))
        .unwrap_or(s)
        .trim()
}

fn heading(line: &str) -> Option<String> {
    let s = line.trim();
    if let Some(rest) = s.strip_prefix('#') {
        let text = rest.trim_start_matches('#').trim();
        return (!text.is_empty() && rest.trim_start_matches('#').starts_with(' '))
            .then(|| text.to_owned());
    }
    let inner = s.strip_prefix('[')?.strip_suffix(']')?.trim();
    (!inner.is_empty()).then(|| inner.to_owned())
}

fn ascii_words(s: &str) -> Vec<String> {
    s.split(|c: char| !(c.is_ascii_alphanumeric() || c == '\''))
        .filter(|w| !w.is_empty())
        .map(str::to_ascii_lowercase)
        .collect()
}

fn digits_at(chars: &[char], at: usize, min: usize, max: usize) -> Option<(u32, usize)> {
    let mut end = at;
    while end < chars.len() && end - at < max && chars[end].is_ascii_digit() {
        end += 1;
    }
    if end - at < min || (end < chars.len() && chars[end].is_ascii_digit()) {
        return None;
    }
    let n: String = chars[at..end].iter().collect();
    Some((n.parse().ok()?, end))
}

fn boundary(c: Option<&char>) -> bool {
    c.is_none_or(|c| !(c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '-' | ':')))
}

fn iso_date(s: &str) -> Option<NaiveDate> {
    let chars: Vec<char> = s.chars().collect();
    (0..chars.len()).find_map(|i| {
        if i > 0 && !boundary(chars.get(i - 1)) {
            return None;
        }
        let (y, a) = digits_at(&chars, i, 4, 4)?;
        if chars.get(a) != Some(&'-') {
            return None;
        }
        let (m, b) = digits_at(&chars, a + 1, 2, 2)?;
        if chars.get(b) != Some(&'-') {
            return None;
        }
        let (d, c) = digits_at(&chars, b + 1, 2, 2)?;
        if !boundary(chars.get(c)) {
            return None;
        }
        NaiveDate::from_ymd_opt(y as i32, m, d)
    })
}

fn month_day(s: &str) -> Option<(u32, u32)> {
    let chars: Vec<char> = s.chars().collect();
    (0..chars.len()).find_map(|i| {
        if i > 0 && !boundary(chars.get(i - 1)) {
            return None;
        }
        let (m, a) = digits_at(&chars, i, 1, 2)?;
        let d = match chars.get(a) {
            Some('/') => {
                let (d, b) = digits_at(&chars, a + 1, 1, 2)?;
                boundary(chars.get(b)).then_some(d)?
            }
            Some('월') => {
                let start = if chars.get(a + 1) == Some(&' ') {
                    a + 2
                } else {
                    a + 1
                };
                let (d, b) = digits_at(&chars, start, 1, 2)?;
                (chars.get(b) == Some(&'일')).then_some(d)?
            }
            _ => return None,
        };
        ((1..=12).contains(&m) && (1..=31).contains(&d)).then_some((m, d))
    })
}

fn version(s: &str) -> bool {
    let chars: Vec<char> = s.chars().collect();
    (0..chars.len()).any(|i| {
        matches!(chars[i], 'v' | 'V')
            && (i == 0 || !chars[i - 1].is_ascii_alphanumeric())
            && chars.get(i + 1).is_some_and(char::is_ascii_digit)
    })
}

fn task_id(s: &str) -> bool {
    let chars: Vec<char> = s.chars().collect();
    let pr = (0..chars.len()).any(|i| {
        chars[i] == '#'
            && (i == 0 || !chars[i - 1].is_ascii_alphanumeric())
            && chars.get(i + 1).is_some_and(char::is_ascii_digit)
    });
    let hex = s.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| {
        (7..=40).contains(&w.len())
            && w.chars()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            && w.chars().any(|c| c.is_ascii_digit())
            && w.chars().any(|c| c.is_ascii_alphabetic())
    });
    let long_number = s
        .split(|c: char| !c.is_ascii_digit())
        .any(|w| w.len() >= 10);
    pr || hex || long_number
}

fn has_any(text: &str, markers: &[&str]) -> Option<String> {
    markers
        .iter()
        .find(|m| text.contains(*m))
        .map(|m| (*m).to_owned())
}

fn keep_marker(text: &str) -> Option<(String, bool)> {
    let lower = text.to_lowercase();
    let lead: String = lower.chars().take(LEADING).collect();
    let found = has_any(text, &KEEP_MARKERS)
        .or_else(|| has_any(&lower, &KEEP_PHRASES))
        .or_else(|| {
            let words = ascii_words(text);
            KEEP_WORDS
                .iter()
                .find(|w| words.iter().any(|x| x == *w))
                .map(|w| (*w).to_owned())
        })?;
    let leading = lead.contains(&found.to_lowercase());
    Some((found, leading))
}

fn strong_status(text: &str) -> bool {
    let words = ascii_words(text);
    has_any(text, &STRONG_MARKERS).is_some()
        || STATUS_WORDS.iter().any(|w| words.iter().any(|x| x == w))
}

pub(crate) fn classify(line: &str, dated_heading: bool) -> (bool, String) {
    let text = bare(line);
    let marker = keep_marker(text);
    if let Some((word, true)) = &marker {
        return (false, format!("rule or lesson marker \"{word}\""));
    }
    let lower = text.to_lowercase();
    if STATUS_STARTS.iter().any(|p| lower.starts_with(p)) {
        return (true, "status line".into());
    }
    let date = iso_date(text).is_some() || month_day(text).is_some();
    let strong = strong_status(text);
    let weak = has_any(text, &WEAK_MARKERS).is_some();
    let signals = [
        (date, "date"),
        (!date && dated_heading && strong, "date in heading"),
        (version(text), "version"),
        (task_id(text), "task, commit or PR id"),
        (strong, "status word"),
        (weak && !strong, "check or decision word"),
    ];
    let found: Vec<&str> = signals
        .iter()
        .filter(|(on, _)| *on)
        .map(|(_, n)| *n)
        .collect();
    let [_, heading_date, ver, id, _, _] = signals.map(|(on, _)| on);
    let log = match &marker {
        Some(_) => strong && date && (id || ver),
        None => {
            (strong && (date || heading_date || ver || id))
                || (weak && (date || id))
                || (id && (date || ver))
                || (date && ver)
        }
    };
    let reason = match (log, &marker, found.is_empty()) {
        (true, Some((word, _)), _) => {
            format!("{} outweigh the later \"{word}\"", found.join(" + "))
        }
        (true, None, _) => found.join(" + "),
        (false, Some((word, _)), _) => format!("rule or lesson marker \"{word}\""),
        (false, None, true) => "no work-log signal".into(),
        (false, None, false) => format!("only {}, kept as a fact", found.join(" + ")),
    };
    (log, reason)
}

#[derive(Serialize, Clone, Debug)]
pub(crate) struct Judged {
    pub line: String,
    pub reason: String,
}

#[derive(Serialize, Clone, Debug)]
pub(crate) struct Planned {
    pub key: String,
    pub title: String,
    pub date: String,
    #[serde(skip)]
    pub body: String,
    pub lines: usize,
}

pub(crate) struct Plan {
    pub moved: Vec<Judged>,
    pub keep: Vec<Judged>,
    pub entries: Vec<Planned>,
    pub after: Memory,
}

fn entry_date(texts: &[&str], today: NaiveDate) -> NaiveDate {
    if let Some(d) = texts.iter().find_map(|t| iso_date(t)) {
        return d;
    }
    let Some((m, d)) = texts.iter().find_map(|t| month_day(t)) else {
        return today;
    };
    let this = NaiveDate::from_ymd_opt(today.year(), m, d);
    match this {
        Some(date) if date <= today => date,
        _ => NaiveDate::from_ymd_opt(today.year() - 1, m, d).unwrap_or(today),
    }
}

fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect::<String>().trim().to_owned()
}

fn planned(bot: &str, title: &str, lines: &[String], today: NaiveDate) -> Vec<Planned> {
    let mut chunks: Vec<Vec<&String>> = vec![vec![]];
    let mut size = 0;
    for line in lines {
        let n = line.chars().count() + 1;
        if size + n > log::BODY_MAX && !chunks.last().is_some_and(Vec::is_empty) {
            chunks.push(vec![]);
            size = 0;
        }
        if let Some(chunk) = chunks.last_mut() {
            chunk.push(line);
        }
        size += n;
    }
    chunks
        .into_iter()
        .map(|chunk| {
            let body = clip(
                &chunk
                    .iter()
                    .map(|l| l.as_str())
                    .collect::<Vec<_>>()
                    .join("\n"),
                log::BODY_MAX,
            );
            let mut texts: Vec<&str> = vec![title];
            texts.extend(chunk.iter().map(|l| l.as_str()));
            let hash = crate::sha256_hex(format!("{bot}\n{title}\n{body}").as_bytes());
            Planned {
                key: format!("migration-{}", &hash[..12]),
                title: title.to_owned(),
                date: entry_date(&texts, today).to_string(),
                lines: chunk.len(),
                body,
            }
        })
        .collect()
}

pub(crate) fn plan(bot: &str, memory: &Memory, today: NaiveDate) -> Plan {
    struct Row {
        line: String,
        block: usize,
        heading: bool,
        log: bool,
        reason: String,
    }
    let mut rows: Vec<Row> = vec![];
    let mut titles: Vec<Option<String>> = vec![None];
    let mut dated = false;
    for line in &memory.other {
        if let Some(title) = heading(line) {
            dated = iso_date(&title).is_some() || month_day(&title).is_some();
            titles.push(Some(title));
            rows.push(Row {
                line: line.clone(),
                block: titles.len() - 1,
                heading: true,
                log: false,
                reason: String::new(),
            });
            continue;
        }
        let (log, reason) = classify(line, dated);
        rows.push(Row {
            line: line.clone(),
            block: titles.len() - 1,
            heading: false,
            log,
            reason,
        });
    }
    for block in 1..titles.len() {
        let body: Vec<&Row> = rows
            .iter()
            .filter(|r| r.block == block && !r.heading)
            .collect();
        let all = !body.is_empty() && body.iter().all(|r| r.log);
        if let Some(row) = rows.iter_mut().find(|r| r.block == block && r.heading) {
            row.log = all;
            row.reason = if all {
                "heading of a block that moves entirely".into()
            } else {
                "heading of lines that stay".into()
            };
        }
    }
    let mut entries = vec![];
    let mut run: Vec<String> = vec![];
    let mut run_block = 0;
    let flush = |run: &mut Vec<String>, block: usize, entries: &mut Vec<Planned>| {
        if run.is_empty() {
            return;
        }
        let title = titles[block]
            .clone()
            .unwrap_or_else(|| bare(&run[0]).to_owned());
        entries.extend(planned(bot, &clip(&title, log::TITLE_MAX), run, today));
        run.clear();
    };
    for row in rows.iter().filter(|r| !r.heading) {
        if !row.log || row.block != run_block {
            flush(&mut run, run_block, &mut entries);
        }
        run_block = row.block;
        if row.log {
            run.push(row.line.clone());
        }
    }
    flush(&mut run, run_block, &mut entries);
    let mut after = memory.clone();
    after.other = rows
        .iter()
        .filter(|r| !r.log)
        .map(|r| r.line.clone())
        .collect();
    let judged = |log: bool| -> Vec<Judged> {
        rows.iter()
            .filter(|r| r.log == log)
            .map(|r| Judged {
                line: r.line.clone(),
                reason: r.reason.clone(),
            })
            .collect()
    };
    Plan {
        moved: judged(true),
        keep: judged(false),
        entries,
        after,
    }
}

fn current(db: &Connection, bot: &str) -> Result<Memory> {
    let sections: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='bot_memory_sections')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    if sections {
        return memory::load(db, bot);
    }
    let text: String = db
        .query_row(
            "SELECT memory FROM spaces WHERE id=? AND kind='bot'",
            [bot],
            |r| r.get(0),
        )
        .map_err(|_| "Choose a bot in this organization.")?;
    Ok(Memory::parse(&text, &[], 0))
}

fn report(db: &Connection, bot: &str, name: &str, today: NaiveDate) -> Result<Value> {
    let memory = current(db, bot)?;
    let plan = plan(bot, &memory, today);
    Ok(json!({
        "bot": bot,
        "name": name,
        "moveToLog": plan.moved,
        "keep": plan.keep,
        "entries": plan.entries,
        "beforeChars": memory.line_chars(),
        "afterChars": plan.after.line_chars(),
    }))
}

fn bots(db: &Connection, org: Option<&str>) -> Result<Vec<(String, String)>> {
    let mut stmt = db
        .prepare("SELECT id,name FROM spaces WHERE kind='bot' AND connected=1 AND (?1 IS NULL OR org=?1) ORDER BY org,id")
        .map_err(err)?;
    let rows = stmt
        .query_map([org], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    Ok(rows)
}

pub(crate) fn preview(
    db: &Connection,
    org: &str,
    bot: Option<&str>,
    hidden: &[String],
    today: NaiveDate,
) -> Result<Value> {
    let chosen: Vec<(String, String)> = bots(db, Some(org))?
        .into_iter()
        .filter(|(id, _)| !hidden.contains(id) && bot.is_none_or(|b| b == id))
        .collect();
    if bot.is_some() && chosen.is_empty() {
        return Err("Choose a bot in this organization.".into());
    }
    let reports = chosen
        .iter()
        .map(|(id, name)| report(db, id, name, today))
        .collect::<Result<Vec<_>>>()?;
    Ok(Value::Array(reports))
}

#[cfg(test)]
pub(crate) fn preview_all(db: &Connection, today: NaiveDate) -> Result<Value> {
    let reports = bots(db, None)?
        .iter()
        .map(|(id, name)| report(db, id, name, today))
        .collect::<Result<Vec<_>>>()?;
    Ok(Value::Array(reports))
}

fn move_lines(db: &Connection, org: &str, bot: &str, today: NaiveDate, now: i64) -> Result<Value> {
    let known: Option<String> = db
        .query_row(
            "SELECT name FROM spaces WHERE id=? AND org=? AND kind='bot' AND connected=1",
            params![bot, org],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    known.ok_or("Choose a bot in this organization.")?;
    let before = memory::load(db, bot)?;
    let plan = plan(bot, &before, today);
    let tags = vec!["migration".to_owned()];
    for entry in &plan.entries {
        let date = NaiveDate::parse_from_str(&entry.date, "%Y-%m-%d").map_err(err)?;
        log::add(
            db,
            org,
            bot,
            log::NewEntry {
                key: Some(&entry.key),
                title: &entry.title,
                body: &entry.body,
                source: "migration",
                tags: &tags,
                date,
            },
            now,
        )?;
    }
    if !plan.moved.is_empty() {
        memory::store(db, org, bot, &plan.after)?;
    }
    Ok(json!({
        "bot": bot,
        "moved": plan.moved.len(),
        "entries": plan.entries.len(),
        "beforeChars": before.line_chars(),
        "afterChars": plan.after.line_chars(),
    }))
}

pub(crate) fn apply(
    db: &Connection,
    org: &str,
    bot: &str,
    today: NaiveDate,
    now: i64,
) -> Result<Value> {
    db.execute_batch("SAVEPOINT bot_log_migration")
        .map_err(err)?;
    match move_lines(db, org, bot, today, now) {
        Ok(result) => {
            db.execute_batch("RELEASE bot_log_migration").map_err(err)?;
            Ok(result)
        }
        Err(e) => {
            db.execute_batch("ROLLBACK TO bot_log_migration; RELEASE bot_log_migration")
                .map_err(err)?;
            Err(e)
        }
    }
}

#[cfg(test)]
#[path = "bot_log_migration_tests.rs"]
mod tests;
