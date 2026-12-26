use super::state::{load, recover, save, unresolved, Item, Outcome, Result, Run, Status, CODE};
use rusqlite::Connection;
use uuid::Uuid;

pub trait Tools {
    fn read_only(&self, run: &Run, action: &str, input: &serde_json::Value) -> bool;
    fn execute(&self, run: &Run, action: &str, items: &[Item]) -> Vec<(Uuid, Outcome)>;
    fn observe(&self, run: &Run, kind: &str, id: &str) -> Result<Option<Outcome>>;
}

pub fn tick(db: &Connection, id: Uuid, epoch: Uuid, tools: &impl Tools) -> Result<Option<Run>> {
    let Some((before, mut run)) = load(db, id)? else {
        return Ok(None);
    };
    if run.state != Status::Running {
        return Ok(None);
    }
    if let Some(parent) = run.parent {
        match load(db, parent)? {
            Some((_, parent)) if parent.state != Status::Stopped => (),
            _ => {
                run.state = Status::Stopped;
                return Ok(save(db, &before, &run)?.then_some(run));
            }
        }
    }
    let snapshot = run.clone();
    if let Some(rows) = run.current_items() {
        for row in rows {
            recover(row, epoch);
            if let Outcome::Waiting { kind, id } = &row.outcome {
                if let Some(result) = tools.observe(&snapshot, kind, id)? {
                    row.outcome = result;
                }
            }
        }
    }
    let Some(action) = run.advance(crate::language::Language::for_database(db))? else {
        return Ok(save(db, &before, &run)?.then_some(run));
    };
    let rows = run.current_items().ok_or("Missing workflow step items")?;
    let busy = rows
        .iter()
        .filter(|r| matches!(r.outcome, Outcome::Waiting { .. } | Outcome::Claimed { .. }))
        .count();
    let mut claimed = vec![];
    for row in rows
        .iter_mut()
        .filter(|r| matches!(r.outcome, Outcome::Pending))
        .take(3usize.saturating_sub(busy))
    {
        let read = tools.read_only(&snapshot, &action.tool, &row.input);
        if snapshot.test && (unresolved(&action.tool, &row.input) || !read && action.tool != CODE) {
            row.outcome =
                Outcome::Planned(serde_json::json!({"tool":action.tool,"input":row.input}));
        } else {
            row.request = Uuid::new_v4();
            row.outcome = Outcome::Claimed { epoch, read };
            claimed.push(row.clone());
        }
    }
    if !save(db, &before, &run)? || claimed.is_empty() {
        return Ok(None);
    }
    let results = tools.execute(&run, &action.tool, &claimed);
    while let Some((before, mut latest)) = load(db, id)? {
        if let Some(rows) = latest.current_items() {
            for row in rows {
                if matches!(row.outcome,Outcome::Claimed{epoch:owner,..} if owner==epoch)
                    && claimed.iter().any(|i| i.id == row.id)
                {
                    row.outcome = results
                        .iter()
                        .find(|(id, _)| *id == row.id)
                        .map(|(_, v)| v.clone())
                        .unwrap_or_else(|| Outcome::Uncertain(String::new()));
                }
            }
        }
        if serde_json::to_string(&latest).map_err(crate::err)? == before {
            return Ok(None);
        }
        if save(db, &before, &latest)? {
            return Ok(Some(latest));
        }
    }
    Ok(None)
}
