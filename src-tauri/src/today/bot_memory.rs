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
    if s.is_empty() || s.contains(['\n', '\r']) || s.chars().count() > 8000 {
        return Err("Provide one nonempty memory line.".into());
    }
    Ok(s)
}
fn index(lines: &[String], query: &str) -> Result<usize> {
    let q = line(query)?;
    if q.chars().count() < 4 {
        return Err("Identify a line with at least four characters.".into());
    }
    let mut matches = lines.iter().enumerate().filter(|(_, s)| s.contains(q));
    let first = matches.next().ok_or("No memory line matches.")?.0;
    if matches.next().is_some() {
        return Err("More than one memory line matches.".into());
    }
    Ok(first)
}
pub(super) fn apply(db: &Connection, org: &str, id: &str, patch: Patch) -> Result<()> {
    let (_, prior) = basic(db, org, id)?;
    let mut lines = prior.lines().map(str::to_owned).collect::<Vec<_>>();
    if patch.add.len() + patch.remove.len() + patch.replace.len() > 100 {
        return Err("Too many line edits.".into());
    }
    for q in patch.remove {
        let i = index(&lines, &q)?;
        lines.remove(i);
    }
    for r in patch.replace {
        let i = index(&lines, &r.from)?;
        lines[i] = line(&r.to)?.into();
    }
    for s in patch.add {
        let s = line(&s)?.to_owned();
        if !lines.contains(&s) {
            lines.push(s);
        }
    }
    let text = lines.join("\n");
    if text.chars().count() > 8000 {
        return Err("Bot memory is limited to 8,000 characters.".into());
    }
    db.execute(
        "UPDATE spaces SET memory=? WHERE id=? AND org=? AND kind='bot'",
        params![text, id, org],
    )
    .map_err(err)?;
    Ok(())
}
