use super::*;
fn words(s: &str) -> BTreeSet<String> {
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|s| s.chars().count() > 1)
        .map(str::to_lowercase)
        .collect()
}
pub(super) fn handoff(
    db: &Connection,
    org: &str,
    source: &str,
    requested: Option<&str>,
    text: &str,
    request: &str,
    hidden: &[String],
) -> Result<Value> {
    let source_space: Option<(String, String)> = db
        .query_row(
            "SELECT s.id,s.kind FROM threads t JOIN spaces s ON s.id=t.space WHERE t.id=? AND s.kind IN ('today','project') AND s.org=? AND t.archived=0",
            params![source, org],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    let Some((src_space_id, src_kind)) = source_space else {
        return Err(
            "Choose the current organization's Today or project conversation and a task.".into(),
        );
    };
    if uuid::Uuid::parse_str(request).is_err()
        || text.trim().is_empty()
        || text.chars().count() > 16000
    {
        return Err(
            "Choose the current organization's Today or project conversation and a task.".into(),
        );
    }
    let prior: Option<(String, String, String)> = db
        .query_row(
            "SELECT h.bot,h.thread,h.prompt FROM bot_handoffs h WHERE h.source=? AND h.request=?",
            params![source, request],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(err)?;
    if let Some((bot, thread, previous)) = prior {
        if previous != text || hidden.contains(&bot) {
            return Err("This handoff has changed.".into());
        }
        return Ok(json!({"bot":bot,"thread":thread,"duplicate":true}));
    }
    let terms = words(text);
    let mut candidates = Vec::new();
    for row in roster(db)?.as_array().into_iter().flatten() {
        let id = row["id"].as_str().unwrap_or_default();
        if row["paused"] == true || row["org"] != org || hidden.iter().any(|v| v == id) {
            continue;
        }
        let d = definition(db, org, id)?;
        if src_kind == "project" && !covers(db, id, org, &src_space_id)? {
            continue;
        }
        let rank = if let Some(name) = requested {
            if !d.name.eq_ignore_ascii_case(name) {
                continue;
            }
            usize::MAX
        } else {
            let tags = words(&format!("{} {} {}", d.name, d.duty, d.skills.join(" ")));
            let score = terms.intersection(&tags).count();
            if score < 2 {
                continue;
            }
            score
        };
        candidates.push((rank, id.to_owned(), d));
    }
    candidates.sort_by_key(|row| std::cmp::Reverse(row.0));
    if candidates.len() > 1 && candidates[0].0 == candidates[1].0 {
        return if requested.is_some() {
            Err("More than one bot matches. Choose a unique bot name.".into())
        } else {
            Ok(Value::Null)
        };
    }
    let Some((_, bot, d)) = candidates.into_iter().next() else {
        return if requested.is_some() {
            Err("No matching bot is available in this organization.".into())
        } else {
            Ok(Value::Null)
        };
    };
    let title: String = text.trim().chars().take(80).collect();
    let target: String = db
        .query_row(
            "INSERT INTO threads(space,title,draft)VALUES(?,?,?) RETURNING id",
            params![bot, title, text],
            |r| r.get(0),
        )
        .map_err(err)?;
    db.execute(
        "INSERT INTO messages(thread,role,body)VALUES(?,'user',?)",
        params![source, text],
    )
    .map_err(err)?;
    db.execute(
        "INSERT INTO messages(thread,role,body)VALUES(?,'system',?)",
        params![source, format!("→ {}", d.name)],
    )
    .map_err(err)?;
    db.execute(
        "INSERT INTO bot_handoffs(request,source,bot,thread,prompt) VALUES(?,?,?,?,?)",
        params![request, source, bot, target, text],
    )
    .map_err(err)?;
    Ok(json!({"bot":bot,"thread":target,"runner":d.runner,"duplicate":false}))
}
