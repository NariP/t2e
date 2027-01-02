use super::*;
use serde::Serialize;
#[derive(Serialize)]
pub struct Proposal {
    pub id: i64,
    pub title: String,
    pub kind: String,
    pub state: String,
    pub steps: Vec<String>,
    #[serde(skip)]
    spaces: Vec<String>,
}
fn list(
    db: &Connection,
    org: &str,
    hidden: &[String],
    selected: Option<i64>,
) -> Result<Vec<Proposal>> {
    let sql="SELECT p.id,p.title,coalesce(d.kind,''),p.state,coalesce(d.spaces,'[]'),coalesce(d.action_names,'[]') FROM today_proposals p LEFT JOIN proposal_data d ON p.id=d.proposal_id WHERE p.org=?1 AND (p.id=?2 OR (?2 IS NULL AND p.state='pending')) ORDER BY p.id DESC";
    let mut q = db.prepare(sql).map_err(err)?;
    let rows = q
        .query_map(params![org, selected], |r| {
            Ok(Proposal {
                id: r.get(0)?,
                title: r.get(1)?,
                kind: r.get(2)?,
                state: r.get(3)?,
                spaces: serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or_default(),
                steps: serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default(),
            })
        })
        .map_err(err)?;
    rows.filter_map(|r| match r {
        Ok(p) if p.spaces.iter().any(|id| hidden.contains(id)) => None,
        res => Some(res.map_err(err)),
    })
    .collect()
}
pub fn pending(db: &Connection, org: &str, hidden: &[String]) -> Result<Vec<Proposal>> {
    list(db, org, hidden, None)
}
fn scope(db: &Connection, org: &str, thread: &str) -> Result<()> {
    let ok:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM threads t JOIN spaces s ON t.space_id=s.id WHERE t.id=? AND s.kind='today' AND (s.org=? OR (s.id='today' AND s.org='')) AND t.archived=0)",params![thread,org],|r|r.get(0)).map_err(err)?;
    if ok {
        Ok(())
    } else {
        Err("Choose this organization's Today conversation.".into())
    }
}
pub fn choose(
    db: &mut Connection,
    org: &str,
    thread: &str,
    selector: &str,
    hidden: &[String],
) -> Result<Value> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    scope(&tx, org, thread)?;
    let selector = selector.trim().trim_start_matches('#');
    let candidates = pending(&tx, org, hidden)?;
    let mut matches = candidates
        .iter()
        .filter(|p| p.id.to_string() == selector || p.title.eq_ignore_ascii_case(selector));
    let chosen = matches
        .next()
        .ok_or("Choose a pending suggestion by its number or full title.")?;
    if matches.next().is_some() {
        return Err("Choose the suggestion number printed in the briefing.".into());
    }
    crate::workspace::messages::append_user(&tx, thread, &format!("#{selector}")).map_err(err)?;
    crate::workspace::messages::append_assistant(
        &tx,
        thread,
        &format!(
            "```t2e-suggestion\n{}\n```",
            json!({"id":format!("repeat-{}",chosen.id)})
        ),
    )
    .map_err(err)?;
    tx.execute("INSERT INTO proposal_card(thread_id,proposal_id,message_id) VALUES(?,?,?) ON CONFLICT(thread_id) DO UPDATE SET proposal_id=excluded.proposal_id,message_id=excluded.message_id",params![thread,chosen.id,tx.last_insert_rowid()]).map_err(err)?;
    tx.commit().map_err(err)?;
    card(db, org, thread, hidden)
}
pub fn card(db: &Connection, org: &str, thread: &str, hidden: &[String]) -> Result<Value> {
    scope(db, org, thread)?;
    let selected: Option<(i64, i64)> = db
        .query_row(
            "SELECT proposal_id AS proposal,message_id AS message FROM proposal_card WHERE thread_id=?",
            [thread],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    let Some((id, message)) = selected else {
        return Ok(Value::Null);
    };
    let Some(p) = list(db, org, hidden, Some(id))?.into_iter().next() else {
        return Ok(Value::Null);
    };
    let data = details(db, id)?;
    let last: Option<String> = db
        .query_row(
            "SELECT json_extract(settings,'$.runner') FROM thread_run_settings WHERE thread_id=?",
            [thread],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .flatten();
    let runner = match last {
        Some(runner) => json!(runner),
        None => profile(db)?
            .read("onboarding")
            .map_err(err)?
            .unwrap_or_default()["runner"]
            .clone(),
    };
    Ok(
        json!({"id":id,"message":message,"kind":p.kind,"title":p.title,"state":p.state,"steps":p.steps,"summary":data["summary"],"procedure":data["procedure"],"runner":runner}),
    )
}
fn profile(db: &Connection) -> Result<crate::profile::ProfileRoot> {
    let root = db
        .path()
        .and_then(|s| std::path::Path::new(s).parent())
        .ok_or("Missing profile")?;
    Ok(crate::profile::ProfileRoot(root.to_owned()))
}
fn details(db: &Connection, id: i64) -> Result<Value> {
    let raw: Option<String> = db
        .query_row(
            "SELECT details FROM proposal_details WHERE proposal_id=?",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    serde_json::from_str(raw.as_deref().unwrap_or("{}")).map_err(err)
}
pub fn decide(
    db: &mut Connection,
    org: &str,
    thread: &str,
    id: i64,
    decision: &str,
    runner: &str,
    hidden: &[String],
) -> Result<Value> {
    if !matches!(decision, "save" | "dismiss")
        || runner.parse::<crate::onboarding::RunnerId>().is_err()
    {
        return Err("Choose a suggestion action.".into());
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let current = card(&tx, org, thread, hidden)?;
    if current["id"] != id {
        return Err("Open this suggestion before changing it.".into());
    }
    let state = if decision == "save" {
        "saved"
    } else {
        "dismissed"
    };
    let mut result = current;
    if result["state"] == "pending" {
        if decision == "save" {
            let data = details(&tx, id)?;
            save::approve(&tx, org, thread, runner, &data, &mut result)?;
        }
        result["state"] = json!(state);
        tx.execute(
            "UPDATE today_proposals SET state=? WHERE org=? AND id=?",
            params![state, org, id],
        )
        .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(result)
}

#[path = "proposal_save.rs"]
mod save;

pub fn brief_items(
    db: &Connection,
    org: Option<&str>,
    hidden_orgs: &[String],
    hidden_bots: &[String],
    ko: bool,
) -> Result<Vec<String>> {
    let mut q=db.prepare("SELECT p.id,p.title,coalesce(d.kind,'') FROM today_proposals p LEFT JOIN proposal_data d ON p.id=d.proposal_id WHERE p.state='pending' AND (?1 IS NULL OR p.org=?1) AND p.org NOT IN (SELECT value FROM json_each(?2)) AND NOT EXISTS(SELECT 1 FROM json_each(d.spaces) WHERE value IN (SELECT value FROM json_each(?3))) ORDER BY p.id DESC LIMIT 5").map_err(err)?;
    let rows = q
        .query_map(
            params![
                org,
                json!(hidden_orgs).to_string(),
                json!(hidden_bots).to_string()
            ],
            |r| {
                let (id, title, kind) = (
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                );
                let shown = if ko {
                    crate::language::Language::Korean
                } else {
                    crate::language::Language::English
                };
                let (label, action) =
                    shown.text(("Suggestion", "open suggestion"), ("제안", "제안 보기"));
                if kind.is_empty() {
                    return Ok(format!("{label} · {title}"));
                }
                Ok(format!("{label} · #{id} {kind} · {title} ({action} #{id})"))
            },
        )
        .map_err(err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PendingProposal {
    pub id: i64,
    pub org: String,
    pub kind: String,
    pub title: String,
}

pub fn pending_overview(
    db: &Connection,
    org: Option<&str>,
    hidden_orgs: &[String],
    hidden_bots: &[String],
) -> Result<Vec<PendingProposal>> {
    let mut query = db.prepare("SELECT p.id,p.org,p.title,coalesce(d.kind,'') FROM today_proposals p LEFT JOIN proposal_data d ON p.id=d.proposal_id WHERE p.state='pending' AND (?1 IS NULL OR p.org=?1) AND p.org NOT IN (SELECT value FROM json_each(?2)) AND NOT EXISTS(SELECT 1 FROM json_each(d.spaces) WHERE value IN (SELECT value FROM json_each(?3))) ORDER BY p.id DESC LIMIT 100").map_err(err)?;
    let rows = query
        .query_map(
            params![
                org,
                json!(hidden_orgs).to_string(),
                json!(hidden_bots).to_string()
            ],
            |row| {
                Ok(PendingProposal {
                    id: row.get(0)?,
                    org: row.get(1)?,
                    title: row.get(2)?,
                    kind: row.get(3)?,
                })
            },
        )
        .map_err(err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
}

pub fn dismiss(db: &mut Connection, org: &str, id: i64, hidden: &[String]) -> Result<Value> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let changed = tx.execute(
        "UPDATE today_proposals SET state='dismissed' WHERE org=?1 AND id=?2 AND state='pending'
         AND NOT EXISTS (SELECT 1 FROM proposal_data d, json_each(d.spaces) s
         WHERE d.proposal_id=?2 AND s.value IN (SELECT value FROM json_each(?3)))",
        params![org,id,json!(hidden).to_string()]
    ).map_err(err)?;
    if changed != 1 {
        return Err(crate::language::Language::for_database(&tx)
            .text("Choose a visible suggestion.", "표시된 제안을 선택하세요.")
            .into());
    }
    tx.commit().map_err(err)?;
    Ok(Value::Null)
}
