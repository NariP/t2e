use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::BTreeMap;
pub fn restore(
    db: &Connection,
    body: &Value,
    target: &str,
    mapped_project: &str,
    owner: &str,
    orgs: &BTreeMap<String, String>,
) -> Result<(), String> {
    let source_scope = &body["scope"];
    let matches_org = |source: &str| orgs.get(source).is_some_and(|mapped| mapped == owner);
    let mut projects = Vec::new();
    let park = match source_scope["kind"].as_str() {
        Some("all") => false,
        Some("orgs") => !source_scope["orgs"]
            .as_array()
            .ok_or("Invalid bot organization list.")?
            .iter()
            .filter_map(Value::as_str)
            .any(matches_org),
        None => {
            projects.push(mapped_project.to_owned());
            false
        }
        Some("projects") => {
            let ids = source_scope["ids"]
                .as_array()
                .ok_or("Invalid bot project list.")?;
            for id in ids {
                let old = id.as_str().ok_or("Invalid bot project reference.")?;
                let mut stmt=db.prepare("SELECT m.target FROM migration_ids m JOIN spaces s ON s.id=m.target AND s.kind='project' WHERE m.kind='project' AND m.source=? AND s.org=?").map_err(|e|e.to_string())?;
                let rows = stmt
                    .query_map(params![old, owner], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                for r in rows {
                    let id = r.map_err(|e| e.to_string())?;
                    if !projects.contains(&id) {
                        projects.push(id);
                    }
                }
            }
            projects.is_empty()
        }
        Some(_) => true,
    };
    let paused = park || body["status"].as_str() != Some("active");
    if park {
        projects.push(mapped_project.to_owned());
    }
    let skills = body["skills"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let runner = body["provider"]
        .as_str()
        .filter(|r| ["claude", "codex", "gemini"].contains(r));
    let d = json!({"name":body["name"],"duty":body["responsibility"].as_str().unwrap_or(""),"skills":skills,"runner":runner,"projects":projects});
    db.execute(
        "INSERT INTO bot_config(bot,definition)VALUES(?,?)",
        params![target, d.to_string()],
    )
    .map_err(|e| e.to_string())?;
    let autonomy = match body["autonomy"].as_str() {
        Some("quiet") => "quiet",
        _ => "suggest",
    };
    db.execute(
        "INSERT INTO bot_renderer_settings(bot,meta,paused) VALUES(?,?,?)",
        params![target, json!({"autonomy":autonomy}).to_string(), paused],
    )
    .map_err(|e| e.to_string())?;
    let report = &body["dailyReport"];
    if !report.is_null() {
        let time =
            chrono::NaiveTime::parse_from_str(report["time"].as_str().unwrap_or("18:00"), "%H:%M")
                .map_err(|_| "Invalid report time in the source bot.")?;
        db.execute(
            "INSERT INTO bot_report(bot,hm,enabled,language,last_day)VALUES(?,?,?,?,?)",
            params![
                target,
                time.format("%H:%M").to_string(),
                report["enabled"].as_bool().unwrap_or(true) && !paused,
                "ko",
                report["lastDate"].as_str()
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub(super) fn recover(tx: &rusqlite::Transaction) -> Result<(), String> {
    tx.execute_batch(
        "INSERT INTO bot_renderer_settings(bot,paused)
        SELECT s.id,1 FROM spaces s JOIN migration_ids m ON m.target=s.id
        WHERE m.kind='bot' AND s.kind='bot' AND s.connected=0
        ON CONFLICT(bot) DO UPDATE SET paused=1;
        UPDATE bot_report SET enabled=0 WHERE bot IN (
            SELECT s.id FROM spaces s JOIN migration_ids m ON m.target=s.id
            WHERE m.kind='bot' AND s.kind='bot' AND s.connected=0);
        UPDATE spaces SET connected=1 WHERE kind='bot' AND connected=0 AND id IN
            (SELECT target FROM migration_ids WHERE kind='bot');",
    )
    .map_err(|e| e.to_string())
}

pub(crate) fn recover_imported_bots(db: &mut Connection) -> Result<(), String> {
    let missing:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM spaces s JOIN migration_ids m ON m.target=s.id WHERE m.kind='bot' AND s.kind='bot' AND s.connected=0)",[],|r|r.get(0)).map_err(|e|e.to_string())?;
    if missing {
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        recover(&tx)?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    Ok(())
}
