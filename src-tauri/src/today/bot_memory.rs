use super::*;
use crate::today::memory_sections::{
    line, Lesson, Memory, Slot, LESSONS_MAX, LESSONS_MAX_CHARS, LINES_MAX_CHARS,
};

pub(crate) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS bot_memory_sections(bot TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,data TEXT NOT NULL CHECK(json_valid(data)));";

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Patch {
    section: Option<String>,
    add: Vec<String>,
    remove: Vec<String>,
    replace: Vec<Replacement>,
    lessons: Vec<LessonInput>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Replacement {
    from: String,
    to: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LessonInput {
    key: String,
    text: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SectionsInput {
    soul: Vec<String>,
    facts: Vec<String>,
    do_not: Vec<String>,
    other: Vec<String>,
    lesson_keys: Vec<String>,
}

const LISTED: usize = 12;
fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
fn usage(memory: &Memory) -> String {
    format!(
        "Nothing was changed. usedChars={}, maxChars={LINES_MAX_CHARS}.",
        memory.line_chars()
    )
}
fn listing<'a>(mut lines: impl Iterator<Item = &'a String>) -> String {
    let mut text: String = lines
        .by_ref()
        .take(LISTED)
        .map(|s| {
            let head: String = s.chars().take(60).collect();
            format!("\n- {head} ({} characters)", s.chars().count())
        })
        .collect();
    let more = lines.count();
    if more > 0 {
        text.push_str(&format!("\n- {more} more; read them with bots."));
    }
    text
}
fn full(prior: &Memory, size: usize) -> String {
    let mut longest = prior
        .all_lines()
        .into_iter()
        .map(|(_, _, l)| l)
        .collect::<Vec<_>>();
    longest.sort_by_key(|s| std::cmp::Reverse(s.chars().count()));
    format!(
        "Bot memory is full: this edit would make it {size} characters. {} Retry once with one call that also frees at least {} characters: list stale lines in remove, or use replace to swap a long line for a shorter summary. Move work history and status lines to bot_log first. Longest lines:{}",
        usage(prior),
        size - LINES_MAX_CHARS,
        listing(longest.into_iter())
    )
}
const REPORTED: usize = 5;
fn slot_name(slot: Slot) -> &'static str {
    match slot {
        Slot::Soul => "soul",
        Slot::Facts => "facts",
        Slot::DoNot => "doNot",
        Slot::Lessons => "lessons",
        Slot::Other => "other",
    }
}
fn described(i: usize, line: &str) -> Value {
    json!({"index":i,"chars":line.chars().count(),"excerpt":line.chars().take(60).collect::<String>()})
}
fn full_report(prior: &Memory, size: usize) -> Value {
    let mut sections = serde_json::Map::new();
    for slot in [Slot::Other, Slot::Soul, Slot::Facts, Slot::DoNot] {
        let lines = prior.lines(slot).cloned().unwrap_or_default();
        if lines.is_empty() {
            continue;
        }
        let mut longest: Vec<(usize, &String)> = lines.iter().enumerate().collect();
        longest.sort_by_key(|(i, l)| (std::cmp::Reverse(l.chars().count()), *i));
        sections.insert(
            slot_name(slot).into(),
            json!({
                "oldest": lines.iter().enumerate().take(REPORTED).map(|(i, l)| described(i, l)).collect::<Vec<_>>(),
                "longest": longest.into_iter().take(REPORTED).map(|(i, l)| described(i, l)).collect::<Vec<_>>(),
            }),
        );
    }
    let work_log: Vec<Value> = prior
        .all_lines()
        .into_iter()
        .filter_map(|(slot, i, l)| {
            let (log, reason) = super::migration::classify(l, false);
            log.then(|| {
                let mut item = described(i, l);
                item["section"] = json!(slot_name(slot));
                item["reason"] = json!(reason);
                item
            })
        })
        .take(10)
        .collect();
    json!({
        "usedChars": prior.line_chars(),
        "maxChars": LINES_MAX_CHARS,
        "afterChars": size,
        "needToFree": size - LINES_MAX_CHARS,
        "sections": sections,
        "workLog": work_log,
        "suggestion": "Nothing was changed. In this same turn, copy work history and status lines (see workLog) into bot_log add, then retry bot_remember once with remove for those lines, or replace a long line with a shorter one, together with your add. Excerpts are the first 60 characters and can be used as remove text.",
    })
}
fn index(memory: &Memory, query: &str) -> Result<(Slot, usize)> {
    let q = line(query)?;
    if q.chars().count() < 4 {
        return Err("Identify a line with at least four characters.".into());
    }
    let all = memory.all_lines();
    let matches: Vec<_> = all.iter().filter(|(_, _, l)| l.contains(q)).collect();
    let shown: String = q.chars().take(80).collect();
    match matches[..] {
        [(slot, i, _)] => Ok((*slot, *i)),
        [] => Err(format!(
            "No memory line contains \"{shown}\". Retry once with text copied exactly from one of the current lines:{}",
            listing(all.iter().map(|(_, _, l)| *l))
        )),
        _ => Err(format!(
            "More than one memory line contains \"{shown}\". Retry once with longer text that only one of them contains:{}",
            listing(matches.iter().map(|(_, _, l)| *l))
        )),
    }
}

fn stored(db: &Connection, bot: &str) -> Result<(String, Option<Memory>)> {
    let (text, data): (String, Option<String>) = db
        .query_row(
            "SELECT s.memory,m.data FROM spaces s LEFT JOIN bot_memory_sections m ON m.bot=s.id WHERE s.id=? AND s.kind='bot'",
            [bot],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "Choose a bot in this organization.")?;
    let data = data.and_then(|raw| serde_json::from_str(&raw).ok());
    Ok((text, data))
}

pub(crate) fn load(db: &Connection, bot: &str) -> Result<Memory> {
    let (text, data) = stored(db, bot)?;
    match data {
        Some(memory) if memory.render() == text => Ok(memory),
        Some(memory) => Ok(Memory::parse(&text, &memory.lessons, now())),
        None => Ok(Memory::parse(&text, &[], now())),
    }
}

pub(crate) fn store(db: &Connection, org: &str, bot: &str, memory: &Memory) -> Result<String> {
    memory.check()?;
    let text = memory.render();
    let data = serde_json::to_string(memory).map_err(err)?;
    let changed = db
        .execute(
            "UPDATE spaces SET memory=?1 WHERE id=?2 AND org=?3 AND kind='bot' AND memory IS NOT ?1",
            params![text, bot, org],
        )
        .map_err(err)?;
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=? AND org=? AND kind='bot')",
            params![bot, org],
            |r| r.get(0),
        )
        .map_err(err)?;
    if changed == 0 && !exists {
        return Err("Choose a bot in this organization.".into());
    }
    db.execute(
        "INSERT INTO bot_memory_sections(bot,data) VALUES(?,?) ON CONFLICT(bot) DO UPDATE SET data=excluded.data",
        params![bot, data],
    )
    .map_err(err)?;
    Ok(text)
}

pub(crate) fn save_text(db: &Connection, org: &str, bot: &str, text: &str) -> Result<String> {
    let prior = load(db, bot)?;
    store(db, org, bot, &Memory::parse(text, &prior.lessons, now()))
}

pub(crate) fn save_sections(
    db: &Connection,
    org: &str,
    bot: &str,
    input: SectionsInput,
) -> Result<String> {
    let prior = load(db, bot)?;
    let clean = |lines: Vec<String>| -> Result<Vec<String>> {
        lines
            .iter()
            .filter(|l| !l.trim().is_empty())
            .map(|l| line(l).map(str::to_owned))
            .collect()
    };
    let lessons: Vec<Lesson> = prior
        .lessons
        .into_iter()
        .filter(|l| input.lesson_keys.contains(&l.key))
        .collect();
    let memory = Memory {
        soul: clean(input.soul)?,
        facts: clean(input.facts)?,
        do_not: clean(input.do_not)?,
        other: clean(input.other)?,
        lessons,
    };
    store(db, org, bot, &memory)
}

pub(crate) fn record_lesson(
    db: &Connection,
    org: &str,
    bot: &str,
    key: &str,
    text: &str,
    source: &str,
) -> Result<()> {
    let mut memory = load(db, bot)?;
    memory.upsert_lesson(key, text, source, now())?;
    store(db, org, bot, &memory).map(|_| ())
}

pub(super) fn apply(db: &Connection, org: &str, id: &str, patch: Patch) -> Result<()> {
    edit(db, org, id, patch)?.map_err(|(message, _)| message)
}

pub(super) fn apply_reporting(
    db: &Connection,
    org: &str,
    id: &str,
    patch: Patch,
) -> Result<Option<Value>> {
    Ok(edit(db, org, id, patch)?
        .err()
        .map(|(message, report)| json!({"error":message,"memoryFull":report})))
}

type Edited = std::result::Result<(), (String, Value)>;

fn edit(db: &Connection, org: &str, id: &str, patch: Patch) -> Result<Edited> {
    basic(db, org, id)?;
    let prior = load(db, id)?;
    let mut memory = prior.clone();
    if patch.add.len() + patch.remove.len() + patch.replace.len() + patch.lessons.len() > 100 {
        return Err("Too many line edits.".into());
    }
    let slot = Slot::parse(patch.section.as_deref().unwrap_or("other"))?;
    if slot == Slot::Lessons {
        if !patch.add.is_empty() || !patch.replace.is_empty() {
            return Err("For lessons send lessons:[{key,text}] and remove:[key].".into());
        }
        for key in &patch.remove {
            let before = memory.lessons.len();
            memory.lessons.retain(|l| &l.key != key);
            if memory.lessons.len() == before {
                let keys: Vec<&str> = prior.lessons.iter().map(|l| l.key.as_str()).collect();
                return Err(format!(
                    "No lesson has the key \"{key}\". Keys: {}",
                    keys.join(", ")
                ));
            }
        }
        for lesson in &patch.lessons {
            memory.upsert_lesson(&lesson.key, &lesson.text, "bot", now())?;
        }
        return store(db, org, id, &memory).map(|_| Ok(()));
    }
    if !patch.lessons.is_empty() {
        return Err("Send lessons with section \"lessons\".".into());
    }
    let find = |m: &Memory, q: &str| index(m, q).map_err(|e| format!("{} {e}", usage(&prior)));
    for q in &patch.remove {
        let (from, i) = find(&memory, q)?;
        memory.lines_mut(from).ok_or("Unknown section.")?.remove(i);
    }
    for r in &patch.replace {
        let (from, i) = find(&memory, &r.from)?;
        memory.lines_mut(from).ok_or("Unknown section.")?[i] = line(&r.to)?.into();
    }
    let target = memory.lines_mut(slot).ok_or("Unknown section.")?;
    for s in &patch.add {
        let s = line(s)?.to_owned();
        if !target.contains(&s) {
            target.push(s);
        }
    }
    let size = memory.line_chars();
    if size > LINES_MAX_CHARS {
        return Ok(Err((full(&prior, size), full_report(&prior, size))));
    }
    store(db, org, id, &memory).map(|_| Ok(()))
}

pub(crate) fn open_threads(db: &Connection, bot: &str) -> Result<Value> {
    let raw: String = db
        .query_row(
            "SELECT json_group_array(json(item)) FROM (
            SELECT json_object('kind',CASE WHEN o.status='needs_input' THEN 'needsInput' ELSE 'task' END,
              'id',c.id,'title',c.title,'detail',coalesce(o.summary,'')) item
            FROM tasks k JOIN threads p ON p.id=k.parent JOIN threads c ON c.id=k.child
            LEFT JOIN (SELECT thread,json_extract(body,'$.status') status,json_extract(body,'$.summary') summary,
              row_number() OVER (PARTITION BY thread ORDER BY rowid DESC) n FROM run_outcomes) o ON o.thread=c.id AND o.n=1
            WHERE p.space=?1 AND c.archived=0 AND (k.state='ready' OR (k.state='done' AND o.status='needs_input'))
            UNION ALL
            SELECT json_object('kind',q.kind,'id',c.id,'title',c.title,'detail',substr(q.prompt,1,200))
            FROM thread_decisions q JOIN tasks k ON k.child=q.thread JOIN threads p ON p.id=k.parent JOIN threads c ON c.id=k.child
            WHERE p.space=?1 AND q.state='pending'
            LIMIT 30)",
            [bot],
            |r| r.get(0),
        )
        .map_err(err)?;
    serde_json::from_str(&raw).map_err(err)
}

pub(crate) fn view(db: &Connection, org: &str, bot: &str) -> Result<Value> {
    basic(db, org, bot)?;
    Ok(json!({
        "sections": load(db, bot)?,
        "openThreads": open_threads(db, bot)?,
        "limits": {"lineChars": LINES_MAX_CHARS, "lessons": LESSONS_MAX, "lessonChars": LESSONS_MAX_CHARS},
    }))
}

#[cfg(test)]
#[path = "bot_memory_tests.rs"]
mod tests;
