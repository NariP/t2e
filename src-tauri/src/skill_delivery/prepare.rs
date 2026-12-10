use super::*;
pub(super) fn prepare(
    root: &ProfileRoot,
    db: &Connection,
    thread: &str,
    topic: Option<&str>,
    extra: Option<&str>,
    generate: &mut impl FnMut(&str, &str, &str, &str) -> Result<String>,
) -> Result<Value> {
    let space = thread_actor(db, thread)?;
    let (_, own) = actor(db, &space)?;
    let topic = match topic {
        Some(s) if !s.is_empty() && s.len() <= 150 => s.to_lowercase(),
        None => db
            .query_row(
                "SELECT topic FROM skill_last WHERE thread=?",
                [thread],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?
            .ok_or("Run a project skill in this conversation first.")?,
        _ => return Err("Invalid skill name.".into()),
    };
    let mut targets = vec![own.clone()];
    if let Some(org) = extra {
        if org != own {
            targets.push(org.to_owned());
        }
    }
    let mut results = vec![];
    for target in targets {
        let mut generate_for = || -> Result<Value> {
            let r=db.query_row(&format!("SELECT {FIELDS} FROM skill_routes WHERE actor=? AND topic=? AND organization=?"),params![space,topic,target],route).optional().map_err(err)?.ok_or("This actor has no grant for the target skill.")?;
            let (workflow, document, path) = authorized(root, db, &r)?;
            let revision = document["revision"]
                .as_str()
                .ok_or("Missing skill revision.")?;
            let cached = if extra.is_some() {
                db.query_row(
                    "SELECT report FROM skill_drafts WHERE thread=? AND route=? AND revision=?",
                    params![thread, r.id, revision],
                    |v| v.get::<_, String>(0),
                )
                .optional()
                .map_err(err)?
            } else {
                None
            };
            let text = match cached {
                Some(s) => s,
                None => {
                    let content = document["content"]
                        .as_str()
                        .ok_or("Missing skill instructions.")?;
                    let s=generate(thread,&r.runner,&path,&format!("Create the requested report using this project's approved skill. Return only the report text. Delivery will be reviewed separately.\n{content}"))?;
                    if s.is_empty() || s.len() > 16_000 {
                        return Err("The report must be 1 to 16000 bytes.".into());
                    }
                    db.execute("INSERT INTO skill_drafts(thread,route,revision,report) VALUES(?,?,?,?) ON CONFLICT(thread,route) DO UPDATE SET revision=excluded.revision,report=excluded.report",params![thread,r.id,revision,s]).map_err(err)?;
                    s
                }
            };
            if target == own {
                db.execute("INSERT INTO skill_last(thread,topic) VALUES(?,?) ON CONFLICT(thread) DO UPDATE SET topic=excluded.topic",params![thread,topic]).map_err(err)?;
            }
            Ok(
                json!({"organization":target,"source":r.source,"workflow":workflow,"report":text,"guard":{"thread":thread,"route":r.id,"skillRevision":revision}}),
            )
        };
        match (generate_for)() {
            Ok(v) => results.push(v),
            Err(e) => results.push(json!({"organization":target,"error":e})),
        }
    }
    Ok(json!(results))
}
