use super::{delegation, error, Result};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Choice {
    thread: String,
    message: i64,
    source: String,
    option: usize,
}

fn contains_card(body: &str, source: &str) -> bool {
    let mut lines = body.lines();
    while let Some(line) = lines.next() {
        let Some(tag) = line.strip_prefix("```") else {
            continue;
        };
        let mut content = Vec::new();
        for next in lines.by_ref() {
            if next.trim_end() == "```" {
                if matches!(tag.trim(), "soffy-next" | "t2e-next")
                    && content.join("\n").trim() == source.trim()
                {
                    return true;
                }
                break;
            }
            content.push(next);
        }
    }
    false
}
pub fn prepare(db: &rusqlite::Transaction<'_>, choice: Choice) -> Result<Value> {
    if choice.source.len() > 20000 || choice.option >= 3 {
        return Err("Invalid card choice.".into());
    }
    let (body,space,kind,org):(String,String,String,String)=db.query_row("SELECT m.body,s.id,s.kind,s.org FROM messages m JOIN threads t ON t.id=m.thread_id JOIN spaces s ON s.id=t.space_id WHERE m.id=? AND m.thread_id=? AND m.role='assistant' AND t.archived=0 AND s.connected=1",params![choice.message,choice.thread],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(error)?;
    if !contains_card(&body, &choice.source) {
        return Err("This action is absent from the saved response.".into());
    }
    let data: Value = serde_json::from_str(&choice.source).map_err(error)?;
    let options = data
        .as_array()
        .or_else(|| data["options"].as_array())
        .ok_or("Invalid card options.")?;
    let action = options
        .get(choice.option)
        .filter(|o| o["type"] == "bot_run")
        .ok_or("Choose a bot task.")?;
    let bot = action["botId"].as_str().ok_or("Missing bot.")?;
    let project = action["projectId"].as_str().ok_or("Missing project.")?;
    let prompt = action["prompt"]
        .as_str()
        .filter(|v| !v.trim().is_empty() && v.chars().count() <= 4000)
        .ok_or("Invalid task prompt.")?;
    let profile = db
        .path()
        .and_then(|p| Path::new(p).parent())
        .ok_or("Missing local profile.")?;
    let changes = crate::organizations::project_git::named_changes(&action["changes"])?;
    if let Some(names) = &changes {
        crate::organizations::project_git::check_changes(db, project, names)?;
    }
    let hidden = crate::today::dialogue::privacy(profile, &org)?;
    let target:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM spaces WHERE kind='project' AND connected=1 AND org=? AND id=?)",params![org,project],|r|r.get(0)).map_err(error)?;
    if !target
        || (kind == "project" && space != project)
        || hidden.iter().any(|id| id == bot || id == &space)
        || !crate::today::bots::covers(db, bot, &org, project)?
    {
        return Err("This task is outside the approved scope.".into());
    }
    let key = format!(
        "card-{}",
        crate::sha256_hex(
            format!(
                "{}:{}:{}:{}",
                choice.thread, choice.message, choice.option, choice.source
            )
            .as_bytes()
        )
    );
    let previous: Option<(String, String)> = db
        .query_row(
            "SELECT child_thread_id AS child,state FROM tasks WHERE request=?",
            [&key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    if let Some((child, state)) = previous {
        return Ok(json!({"id":child,"request":key,"prompt":prompt,"state":state}));
    }
    let parent = if space == bot {
        choice.thread.clone()
    } else {
        let title: String = prompt.chars().take(80).collect();
        db.query_row(
            "INSERT INTO threads(space_id,title) VALUES(?,?) RETURNING id",
            params![bot, title],
            |r| r.get(0),
        )
        .map_err(error)?
    };
    let child = delegation::create_in_tx(db, &parent, project, prompt, &key)?;
    if let Some(id) = child["id"].as_str() {
        use crate::organizations::project_git;
        let spec = project_git::selection(db, project, &choice.thread, &action["feature"], false)?;
        project_git::bind_feature(
            profile,
            db,
            id,
            &spec,
            changes.as_ref().is_none_or(|v| !v.is_empty()),
        )?;
    }
    if let (Some(names), Some(id)) = (&changes, child["id"].as_str()) {
        crate::organizations::project_git::apply_changes(profile, db, id, Some(names))?;
    }
    Ok(json!({"id":child["id"],"request":key,"prompt":prompt,"state":"ready"}))
}
