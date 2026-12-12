use super::*;
#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Patch {
    add: Vec<String>,
    remove: Vec<String>,
    replace: Vec<Replacement>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Replacement {
    from: String,
    to: String,
}
fn line(raw: &str) -> Result<&str> {
    let s = raw.trim();
    if s.is_empty() || s.contains(['\n', '\r']) || s.chars().count() > MAX_CHARS {
        return Err("Provide one nonempty memory line.".into());
    }
    Ok(s)
}
const MAX_CHARS: usize = 8000;
const LISTED: usize = 12;
fn usage(lines: &[String]) -> String {
    let used = lines.join("\n").chars().count();
    format!("Nothing was changed. usedChars={used}, maxChars={MAX_CHARS}.")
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
fn full(prior: &[String], size: usize) -> String {
    let mut longest = prior.iter().collect::<Vec<_>>();
    longest.sort_by_key(|s| std::cmp::Reverse(s.chars().count()));
    format!(
        "Bot memory is full: this edit would make it {size} characters. {} Retry once with one call that also frees at least {} characters: list stale lines in remove, or use replace to swap a long line for a shorter summary. Longest lines:{}",
        usage(prior),
        size - MAX_CHARS,
        listing(longest.into_iter())
    )
}
fn index(lines: &[String], query: &str) -> Result<usize> {
    let q = line(query)?;
    if q.chars().count() < 4 {
        return Err("Identify a line with at least four characters.".into());
    }
    let matches: Vec<usize> = (0..lines.len()).filter(|i| lines[*i].contains(q)).collect();
    let shown: String = q.chars().take(80).collect();
    match matches[..] {
        [only] => Ok(only),
        [] => Err(format!(
            "No memory line contains \"{shown}\". Retry once with text copied exactly from one of the current lines:{}",
            listing(lines.iter())
        )),
        _ => Err(format!(
            "More than one memory line contains \"{shown}\". Retry once with longer text that only one of them contains:{}",
            listing(matches.iter().map(|i| &lines[*i]))
        )),
    }
}
pub(super) fn apply(db: &Connection, org: &str, id: &str, patch: Patch) -> Result<()> {
    let (_, prior) = basic(db, org, id)?;
    let prior = prior.lines().map(str::to_owned).collect::<Vec<_>>();
    let find =
        |lines: &[String], q: &str| index(lines, q).map_err(|e| format!("{} {e}", usage(&prior)));
    let mut lines = prior.clone();
    if patch.add.len() + patch.remove.len() + patch.replace.len() > 100 {
        return Err("Too many line edits.".into());
    }
    for q in patch.remove {
        let i = find(&lines, &q)?;
        lines.remove(i);
    }
    for r in patch.replace {
        let i = find(&lines, &r.from)?;
        lines[i] = line(&r.to)?.into();
    }
    for s in patch.add {
        let s = line(&s)?.to_owned();
        if !lines.contains(&s) {
            lines.push(s);
        }
    }
    let text = lines.join("\n");
    let size = text.chars().count();
    if size > MAX_CHARS {
        return Err(full(&prior, size));
    }
    db.execute(
        "UPDATE spaces SET memory=? WHERE id=? AND org=? AND kind='bot'",
        params![text, id, org],
    )
    .map_err(err)?;
    Ok(())
}
