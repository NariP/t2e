use super::*;
use crate::{artifacts, today::bots};

pub(super) fn approve(
    db: &Connection,
    org: &str,
    thread: &str,
    runner: &str,
    data: &Value,
    result: &mut Value,
) -> Result<()> {
    let id = result["id"].as_i64().ok_or("Missing suggestion.")?;
    let name = format!("repeat-{id}");
    let title = result["title"].as_str().ok_or("Missing title.")?.to_owned();
    let summary = data["summary"].as_str().unwrap_or(&title);
    let profile = profile(db)?;
    match result["kind"].as_str() {
        Some("routine") => {
            result["open"] = json!("routines");
            result["prompt"] = json!(data["evidence"][0]["text"].as_str().unwrap_or(&title));
        }
        Some("bot") => {
            let mut q=db.prepare("SELECT s.id FROM spaces s JOIN proposal_data d ON d.proposal_id=? WHERE s.org=? AND s.kind='project' AND s.connected=1 AND s.id IN(SELECT value FROM json_each(d.spaces))").map_err(err)?;
            let projects = q
                .query_map(params![id, org], |r| r.get(0))
                .map_err(err)?
                .collect::<rusqlite::Result<Vec<String>>>()
                .map_err(err)?;
            let messages = data["evidence"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v["message"].as_i64())
                .collect();
            let definition = bots::Definition {
                name: title.clone(),
                duty: summary.into(),
                skills: vec![],
                projects,
                runner: Some(runner.parse()?),
            };
            let proposal = bots::calls::propose_bot(
                db,
                thread,
                org,
                bots::calls::Creation {
                    key: name,
                    definition,
                    reason: summary.into(),
                    messages,
                },
            )?;
            let body = proposal["show"]
                .as_str()
                .ok_or("Bot proposal unavailable.")?;
            crate::workspace::messages::append_assistant(db, thread, body).map_err(err)?;
            result["bot"] = proposal["id"].clone();
        }
        Some("skill") => {
            let procedure = data["procedure"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or(summary);
            let description = json!(format!("{title} · {summary}"));
            let content =
                format!("---\nname: {name}\ndescription: {description}\n---\n\n{procedure}\n");
            let change = serde_json::from_value(
                json!({"op":"create","folder":name,"scope":"User","content":content}),
            )
            .map_err(err)?;
            crate::external_logs::skills::handle(&profile, None, runner.into(), change)?;
            let fingerprint: String = db
                .query_row(
                    "SELECT fingerprint FROM proposal_data WHERE proposal_id=? AND org=?",
                    params![id, org],
                    |row| row.get(0),
                )
                .map_err(err)?;
            if let Some(improvement) = fingerprint
                .strip_prefix("improvement:")
                .and_then(|key| key.parse::<i64>().ok())
            {
                crate::skill_improvement::mark_applied(db, org, improvement, runner, &name)?;
            }
        }
        Some("script") => {
            let context = json!({"organization":org});
            let mut calls = Vec::new();
            for item in data["evidence"]
                .as_array()
                .ok_or("Missing connector sequence.")?
            {
                let (connector, action) = item
                    .as_str()
                    .and_then(|s| s.split_once('/'))
                    .ok_or("Invalid connector action.")?;
                let source = artifacts::handle(
                    &profile.0,
                    json!({"op":"get","context":context,"id":connector}),
                )?;
                let available = source["bundle"]["manifest"]["actions"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|v| v["id"] == action));
                if !available {
                    return Err("This connector action is unavailable.".into());
                }
                calls.push(json!({"connector":connector,"revision":source["revision"],"action":action,"input":format!("step{}",calls.len()+1)}));
            }
            if calls.is_empty() {
                return Err("Missing connector actions.".into());
            }
            let manifest = json!({"schemaVersion":1,"kind":"script","name":title,"packageId":name,"version":"1.0.0","steps":result["steps"],"calls":calls});
            let saved = artifacts::handle(
                &profile.0,
                json!({"op":"create","requestId":uuid::Uuid::new_v4(),"context":context,"bundle":{"manifest":manifest,"files":{}}}),
            )?;
            result["script"] = saved["id"].clone();
        }
        _ => return Err("Unsupported suggestion.".into()),
    }
    Ok(())
}
