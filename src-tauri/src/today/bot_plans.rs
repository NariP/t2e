use super::{err, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub(crate) struct Step {
    pub title: String,
    pub after: Vec<usize>,
}

pub(crate) fn save(db: &Connection, bot: &str, title: &str, steps: &[Step]) -> Result<Value> {
    let label = |s: &str, max: usize| {
        !s.trim().is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control)
    };
    if !label(title, 200) || steps.is_empty() || steps.len() > 20 {
        return Err("Give the plan a title and 1 to 20 steps.".into());
    }
    let mut rows = vec![];
    for (index, step) in steps.iter().enumerate() {
        if !label(&step.title, 300) {
            return Err(format!("Step {} needs a short title.", index + 1));
        }
        if step.after.iter().any(|n| *n == 0 || *n > index) {
            return Err(format!(
                "Step {} can wait only for earlier step numbers.",
                index + 1
            ));
        }
        let mut after = step.after.clone();
        after.sort_unstable();
        after.dedup();
        rows.push(json!({
            "id":format!("s{}",index+1),
            "title":step.title.trim(),
            "after":after.iter().map(|n|format!("s{n}")).collect::<Vec<_>>(),
            "sessionId":Value::Null,
        }));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let plan = json!({"id":id,"title":title.trim(),"createdAt":crate::clock::moment().to_rfc3339(),"steps":rows});
    db.execute(
        "INSERT INTO bot_plans(id,bot_id,body) VALUES(?,?,?)",
        params![id, bot, plan.to_string()],
    )
    .map_err(err)?;
    Ok(json!({
        "planId":id,
        "steps":(1..=steps.len()).map(|n|format!("s{n}")).collect::<Vec<_>>(),
        "instruction":"Progress is shown automatically in the task bar above the composer. Delegate ready steps with bot_run planId and stepId together.",
    }))
}

pub(crate) fn link(
    db: &Connection,
    bot: &str,
    plan: &str,
    step: &str,
    child: Option<&str>,
) -> Result<()> {
    let body: Option<String> = db
        .query_row(
            "SELECT body FROM bot_plans WHERE id=? AND bot_id=?",
            params![plan, bot],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let mut plan_body: Value =
        serde_json::from_str(&body.ok_or("planId is not a plan of this bot.")?).map_err(err)?;
    let label = plan_body["title"].clone();
    let found = plan_body["steps"]
        .as_array_mut()
        .and_then(|steps| steps.iter_mut().find(|s| s["id"] == step))
        .ok_or("stepId is not a step of this plan.")?;
    let Some(child) = child else {
        return Ok(());
    };
    found["sessionId"] = json!(child);
    found["planId"] = json!(plan);
    found["planTitle"] = label;

    db.execute(
        "UPDATE bot_plans SET body=? WHERE id=?",
        params![plan_body.to_string(), plan],
    )
    .map_err(err)?;
    Ok(())
}
