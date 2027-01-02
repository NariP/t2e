use super::*;
use crate::language::words;
use crate::today::memory_sections::{
    line, Lesson, Memory, Slot, LESSONS_MAX, LESSONS_MAX_CHARS, LINES_MAX_CHARS,
};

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
    crate::clock::moment().timestamp()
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
            let (log, reason) = super::work_log_lines::classify(l);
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
            "SELECT s.memory,m.data FROM spaces s LEFT JOIN bot_memory_sections m ON m.bot_id=s.id WHERE s.id=? AND s.kind='bot'",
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
        "INSERT INTO bot_memory_sections(bot_id,data) VALUES(?,?) ON CONFLICT(bot_id) DO UPDATE SET data=excluded.data",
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
            FROM tasks k JOIN threads p ON p.id=k.parent_thread_id JOIN threads c ON c.id=k.child_thread_id
            LEFT JOIN (SELECT thread_id AS thread,json_extract(body,'$.status') status,json_extract(body,'$.summary') summary,
              row_number() OVER (PARTITION BY thread_id ORDER BY rowid DESC) n FROM run_outcomes) o ON o.thread=c.id AND o.n=1
            WHERE p.space_id=?1 AND c.archived=0 AND (k.state='ready' OR (k.state='done' AND o.status='needs_input'))
            UNION ALL
            SELECT json_object('kind',q.kind,'id',c.id,'title',c.title,'detail',substr(q.prompt,1,200))
            FROM thread_decisions q JOIN tasks k ON k.child_thread_id=q.thread_id JOIN threads p ON p.id=k.parent_thread_id JOIN threads c ON c.id=k.child_thread_id
            WHERE p.space_id=?1 AND q.state='pending'
            LIMIT 30)",
            [bot],
            |r| r.get(0),
        )
        .map_err(err)?;
    let mut items: Vec<Value> = serde_json::from_str(&raw).map_err(err)?;
    let mut stmt = db
        .prepare(&format!(
            "SELECT l.thread,c.title,l.outcome FROM ({}) l JOIN threads p ON p.id=l.parent JOIN threads c ON c.id=l.thread WHERE p.space_id=?1 ORDER BY c.rowid DESC",
            crate::workspace::model::delegation::LEFTOVER_TASKS
        ))
        .map_err(err)?;
    let rows = stmt
        .query_map([bot], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(err)?;
    for row in rows {
        let (id, title, raw) = row.map_err(err)?;
        let outcome = raw.and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
        if items.len() >= 30 {
            break;
        }
        if let Some((kind, left)) =
            crate::workspace::model::delegation::Leftover::of(outcome.as_ref())
        {
            items.push(json!({"kind":kind.code(),"id":id,"title":title,"detail":left.first().cloned().unwrap_or_default(),"count":left.len()}));
        }
    }
    Ok(Value::Array(items))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ResetOptions {
    #[serde(default = "default_reset_mode")]
    pub mode: String,
    #[serde(default)]
    pub dry_run: bool,
    #[serde(default)]
    pub keep_soul: Option<bool>,
    #[serde(default)]
    pub reground: bool,
    #[serde(default = "default_prune_keep")]
    pub prune_project_runs_keep: Option<usize>,
}

fn default_reset_mode() -> String {
    "smart_clean".into()
}

fn default_prune_keep() -> Option<usize> {
    Some(30)
}

fn has_uuid_pair(line: &str) -> bool {
    let mut hits = 0usize;
    for token in line.split(|c: char| !c.is_ascii_hexdigit() && c != '-') {
        let parts: Vec<&str> = token.split('-').collect();
        if parts.len() == 5
            && parts[0].len() == 8
            && parts[1].len() == 4
            && parts[2].len() == 4
            && parts[3].len() == 4
            && parts[4].len() == 12
        {
            hits += 1;
            if hits >= 2 {
                return true;
            }
        }
    }
    false
}

const MEMORY_CLEANED: &str = "[Bot memory cleaned] Lasting rules and facts from earlier chats moved into the cleaned bot memory and a journal backup.\nWork only from the latest repository state and the current request.";

fn is_stale_other_line(line: &str) -> bool {
    if super::work_log_lines::classify(line).0 {
        return true;
    }
    let lower = line.to_ascii_lowercase();
    words("stale_markers")
        .iter()
        .any(|word| lower.contains(word))
        || has_uuid_pair(line)
}

fn is_prohibition_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    words("prohibitions")
        .iter()
        .any(|word| lower.contains(word))
}

fn chunk_text_for_log(text: &str, max_chars: usize) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut current = String::new();
    for line in text.lines() {
        if line.chars().count() > max_chars {
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
            }
            let mut slice = String::new();
            for ch in line.chars() {
                slice.push(ch);
                if slice.chars().count() >= max_chars {
                    chunks.push(std::mem::take(&mut slice));
                }
            }
            if !slice.is_empty() {
                chunks.push(slice);
            }
            continue;
        }
        let added = line.chars().count() + usize::from(!current.is_empty());
        if !current.is_empty() && current.chars().count() + added > max_chars {
            chunks.push(std::mem::take(&mut current));
        }
        if !current.is_empty() {
            current.push('\n');
        }
        current.push_str(line);
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

fn covered_projects(
    db: &Connection,
    org: &str,
    bot: &str,
) -> Result<Vec<(String, String, Option<String>)>> {
    let projects = definition(db, org, bot)?.projects;
    let mut stmt = db
        .prepare("SELECT id,name,path FROM spaces WHERE org=? AND kind='project' AND connected=1 ORDER BY name,id")
        .map_err(err)?;
    let rows = stmt
        .query_map([org], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    Ok(rows
        .into_iter()
        .filter(|(id, _, _)| projects.is_empty() || projects.iter().any(|p| p == id))
        .collect())
}

fn reground_project_facts(projects: &[(String, String, Option<String>)]) -> Vec<String> {
    let mut lines = Vec::new();
    for (_, name, path) in projects.iter().take(5) {
        let Some(raw) = path.as_deref() else {
            continue;
        };
        let dir = std::path::Path::new(raw);
        if !dir.is_dir() {
            continue;
        }
        let mut docs = Vec::new();
        for candidate in ["AGENTS.md", "CLAUDE.md", "package.json", "Cargo.toml"] {
            if dir.join(candidate).is_file() {
                docs.push(candidate);
            }
        }
        let summary = if docs.is_empty() {
            format!("- Project {name}: {raw}")
        } else {
            format!("- Project {name} ({raw}): reference {}", docs.join(", "))
        };
        let trimmed: String = summary.chars().take(180).collect();
        lines.push(trimmed);
    }
    lines
}

fn count_or_prune_project_runs(
    db: &Connection,
    projects: &[(String, String, Option<String>)],
    keep: usize,
    dry_run: bool,
) -> Result<usize> {
    let mut total = 0usize;
    for (space_id, _, _) in projects {
        if dry_run {
            let count: i64 = db
                .query_row(
                    "SELECT count(*) FROM memories WHERE space_id=?1 AND category='run'
                     AND id NOT IN (SELECT id FROM memories WHERE space_id=?1 AND category='run' ORDER BY id DESC LIMIT ?2)",
                    params![space_id, keep as i64],
                    |r| r.get(0),
                )
                .map_err(err)?;
            total += count.max(0) as usize;
        } else {
            let deleted = db
                .execute(
                    "DELETE FROM memories WHERE space_id=?1 AND category='run'
                     AND id NOT IN (SELECT id FROM memories WHERE space_id=?1 AND category='run' ORDER BY id DESC LIMIT ?2)",
                    params![space_id, keep as i64],
                )
                .map_err(err)?;
            total += deleted;
        }
    }
    Ok(total)
}

pub(crate) fn reset(db: &Connection, org: &str, bot: &str, opts: ResetOptions) -> Result<Value> {
    if !matches!(opts.mode.as_str(), "smart_clean" | "hard_reset") {
        return Err("mode must be smart_clean or hard_reset.".into());
    }
    let (_, raw_memory) = basic(db, org, bot)?;
    if !opts.dry_run {
        let busy: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM followups f JOIN threads t ON t.id=f.thread_id WHERE t.space_id=?1 AND f.state IN ('sending','running'))",
                [bot],
                |r| r.get(0),
            )
            .map_err(err)?;
        if busy {
            return Err(
                "Bot conversation is currently running; wait or stop it before resetting memory."
                    .into(),
            );
        }
    }
    let prior = load(db, bot)?;
    let mut removed_lines = Vec::new();
    let mut next = match opts.mode.as_str() {
        "hard_reset" => {
            removed_lines.extend(prior.all_lines().into_iter().map(|(_, _, l)| l.clone()));
            let keep_soul = opts.keep_soul.unwrap_or(false);
            Memory {
                soul: if keep_soul {
                    prior.soul.clone()
                } else {
                    Vec::new()
                },
                facts: Vec::new(),
                do_not: Vec::new(),
                lessons: Vec::new(),
                other: Vec::new(),
            }
        }
        _ => {
            let mut facts = prior.facts.clone();
            let mut do_not = prior.do_not.clone();
            for item in &prior.other {
                if is_stale_other_line(item) {
                    removed_lines.push(item.clone());
                } else if is_prohibition_line(item) {
                    if !do_not.contains(item) {
                        do_not.push(item.clone());
                    }
                } else if !facts.contains(item) {
                    facts.push(item.clone());
                }
            }
            Memory {
                soul: prior.soul.clone(),
                facts,
                do_not,
                lessons: prior.lessons.clone(),
                other: Vec::new(),
            }
        }
    };
    let projects = covered_projects(db, org, bot)?;
    if opts.reground {
        for fact in reground_project_facts(&projects) {
            if !next.facts.contains(&fact) {
                next.facts.push(fact);
                if next.line_chars() > LINES_MAX_CHARS {
                    next.facts.pop();
                    break;
                }
            }
        }
    }
    next.check()?;
    let before_chars = raw_memory.chars().count();
    let after_chars = next.render().chars().count();
    let keep_runs = opts.prune_project_runs_keep.unwrap_or(30);
    if opts.dry_run {
        let to_delete = if keep_runs > 0 {
            count_or_prune_project_runs(db, &projects, keep_runs, true)?
        } else {
            0
        };
        return Ok(json!({
            "dryRun": true,
            "mode": opts.mode,
            "beforeChars": before_chars,
            "afterChars": after_chars,
            "removedCount": removed_lines.len(),
            "removedLines": removed_lines,
            "keptSections": next,
            "projectRunsToDelete": to_delete,
        }));
    }
    let ts = now();
    let local_date = crate::clock::date_now(db);
    let language = crate::language::Language::for_database(db);
    let mut backup_keys = Vec::new();
    if !raw_memory.trim().is_empty() {
        let chunks = chunk_text_for_log(&raw_memory, 3500);
        let total = chunks.len();
        let tags = vec!["memory-backup".to_owned()];
        for (idx, chunk) in chunks.into_iter().enumerate() {
            let key = format!("memory-backup-{ts}-p{}", idx + 1);
            let title = language.fill(
                "Original memory backup before reset ({part}/{total})",
                "메모리 리셋 전 원문 백업 ({part}/{total})",
                &[("part", &(idx + 1)), ("total", &total)],
            );
            super::log::add(
                db,
                org,
                bot,
                super::log::NewEntry {
                    key: Some(&key),
                    title: &title,
                    body: &chunk,
                    source: "bot_memory_reset",
                    tags: &tags,
                    date: local_date,
                },
                ts,
            )?;
            backup_keys.push(key);
        }
    }
    store(db, org, bot, &next)?;
    let mut stmt = db
        .prepare("SELECT id FROM threads WHERE space_id=?1 AND archived=0")
        .map_err(err)?;
    let home_threads = stmt
        .query_map([bot], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(stmt);
    let mut refreshed_threads = 0usize;
    for tid in &home_threads {
        let max_id: i64 = db
            .query_row(
                "SELECT coalesce(max(id), 0) FROM messages WHERE thread_id=?1",
                [tid],
                |r| r.get(0),
            )
            .map_err(err)?;
        if max_id > 0 {
            crate::workspace::model::history::save(db, tid, max_id, MEMORY_CLEANED)?;
            crate::workspace::model::history::mark_compacted(db, tid)?;
        }
        db.execute("DELETE FROM thread_sessions WHERE thread_id=?1", [tid])
            .map_err(err)?;
        db.execute(
            "DELETE FROM thread_context_sections WHERE thread_id=?1",
            [tid],
        )
        .map_err(err)?;
        refreshed_threads += 1;
    }
    let project_runs_deleted = if keep_runs > 0 {
        count_or_prune_project_runs(db, &projects, keep_runs, false)?
    } else {
        0
    };
    Ok(json!({
        "dryRun": false,
        "mode": opts.mode,
        "beforeChars": before_chars,
        "afterChars": after_chars,
        "removedCount": removed_lines.len(),
        "backupKeys": backup_keys,
        "refreshedThreads": refreshed_threads,
        "projectRunsDeleted": project_runs_deleted,
        "sections": next,
    }))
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
