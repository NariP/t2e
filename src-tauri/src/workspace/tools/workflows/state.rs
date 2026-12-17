use crate::artifacts::workflow_definition::{Action, Check, Compare, Condition, Do, Step};
use crate::err;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

pub const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS workflow_runs(
    id TEXT PRIMARY KEY, artifact TEXT NOT NULL, org TEXT NOT NULL, thread TEXT NOT NULL,
    body TEXT NOT NULL, state TEXT NOT NULL, updated INTEGER NOT NULL DEFAULT (unixepoch())
); CREATE INDEX IF NOT EXISTS workflow_runs_state ON workflow_runs(state,updated);";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Running,
    Check,
    Approval,
    Failed,
    Uncertain,
    Stopped,
    Done,
}
impl Status {
    pub fn name(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Check => "check",
            Self::Approval => "approval",
            Self::Failed => "failed",
            Self::Uncertain => "uncertain",
            Self::Stopped => "stopped",
            Self::Done => "done",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Outcome {
    Pending,
    Claimed { epoch: Uuid, read: bool },
    Waiting { kind: String, id: String },
    Approval(Value),
    Failed(String),
    Uncertain(String),
    Done(Value),
    Accepted(Value),
    Skipped,
    Planned(Value),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Item {
    pub id: Uuid,
    pub input: Value,
    #[serde(default)]
    pub approved: bool,
    #[serde(default)]
    pub request: Uuid,
    pub outcome: Outcome,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: Uuid,
    pub artifact: Uuid,
    pub revision: u64,
    pub title: String,
    pub org: String,
    pub thread: String,
    pub auto: bool,
    pub test: bool,
    pub options: crate::workspace::Options,
    pub parent: Option<Uuid>,
    pub inputs: Map<String, Value>,
    pub steps: Vec<Step>,
    pub cursor: usize,
    pub status: Status,
    pub items: BTreeMap<String, Vec<Item>>,
    pub checks: BTreeSet<String>,
}

const CLOSED: &str = "The app closed before an answer arrived.";

pub type Result<T> = std::result::Result<T, String>;

pub fn insert(db: &Connection, run: &Run) -> Result<()> {
    db.execute(
        "INSERT INTO workflow_runs(id,artifact,org,thread,body,state) VALUES(?,?,?,?,?,?)",
        params![
            run.id.to_string(),
            run.artifact.to_string(),
            run.org,
            run.thread,
            serde_json::to_string(run).map_err(err)?,
            run.status.name()
        ],
    )
    .map_err(err)?;
    Ok(())
}

pub fn load(db: &Connection, id: Uuid) -> Result<Option<(String, Run)>> {
    let body: Option<String> = db
        .query_row(
            "SELECT body FROM workflow_runs WHERE id=?",
            [id.to_string()],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    body.map(|text| {
        let run = serde_json::from_str(&text).map_err(err)?;
        Ok((text, run))
    })
    .transpose()
}

pub fn save(db: &Connection, before: &str, run: &Run) -> Result<bool> {
    let body = serde_json::to_string(run).map_err(err)?;
    if before == body {
        return Ok(false);
    }
    Ok(db
        .execute(
            "UPDATE workflow_runs SET body=?,state=?,updated=unixepoch() WHERE id=? AND body=?",
            params![body, run.status.name(), run.id.to_string(), before],
        )
        .map_err(err)?
        == 1)
}

pub(crate) fn owns(db: &Connection, thread: &str, child: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM workflow_runs r,json_each(r.body,'$.items') s,json_each(s.value) i
         WHERE r.thread=?1 AND r.state NOT IN ('done','stopped')
         AND json_extract(i.value,'$.outcome.Waiting.kind')='conversation'
         AND json_extract(i.value,'$.outcome.Waiting.id')=?2)",
        [thread, child],
        |r| r.get(0),
    )
    .map_err(err)
}

fn render(value: &Value, env: &Value, test: bool) -> Result<Value> {
    super::super::scripts::render(value, env, test)
}

fn condition(condition: &Condition, env: &Value) -> Result<bool> {
    let left = render(&condition.left, env, false)?;
    let right = render(condition.right.as_ref().unwrap_or(&Value::Null), env, false)?;
    Ok(match condition.op {
        Compare::Eq => left == right,
        Compare::Gt => left
            .as_f64()
            .zip(right.as_f64())
            .is_some_and(|(a, b)| a > b),
        Compare::Contains => match left {
            Value::Array(values) => values.contains(&right),
            Value::String(text) => right.as_str().is_some_and(|value| text.contains(value)),
            _ => false,
        },
        Compare::Empty => match left {
            Value::Null => true,
            Value::String(text) => text.is_empty(),
            Value::Array(values) => values.is_empty(),
            Value::Object(values) => values.is_empty(),
            _ => false,
        },
    })
}

fn outputs(items: &[Item]) -> Vec<Value> {
    items
        .iter()
        .filter_map(|item| {
            let (Outcome::Done(value) | Outcome::Accepted(value)) = &item.outcome else {
                return None;
            };
            let mut row = value
                .as_object()
                .cloned()
                .unwrap_or_else(|| Map::from_iter([("result".into(), value.clone())]));
            row.insert("id".into(), json!(item.id));
            Some(Value::Object(row))
        })
        .collect()
}

fn brief(value: &Value) -> Value {
    match value {
        Value::String(text) if text.chars().count() > 2000 => {
            json!(text.chars().take(2000).chain(['…']).collect::<String>())
        }
        Value::Array(items) => items.iter().take(50).map(brief).collect(),
        Value::Object(fields) => fields
            .iter()
            .map(|(key, value)| (key.clone(), brief(value)))
            .collect(),
        other => other.clone(),
    }
}

impl Run {
    pub fn view(&self) -> Value {
        let current = self.steps.get(self.cursor);
        let rows = current.and_then(|step| self.items.get(&step.id));
        let completed_items = |items: &[Item]| {
            items
                .iter()
                .filter(|i| matches!(i.outcome, Outcome::Done(_) | Outcome::Accepted(_)))
                .count()
        };
        let (successes, total_items) = if self.status == Status::Done {
            self.items.values().fold((0, 0), |(done, total), items| {
                (done + completed_items(items), total + items.len())
            })
        } else {
            (
                rows.map_or(0, |items| completed_items(items)),
                rows.map_or(0, Vec::len),
            )
        };
        let (items, approvals) = match current.map(|step| &step.action) {
            Some(Action::Check(check)) => (
                self.items
                    .get(&check.redo)
                    .map(|items| {
                        outputs(
                            &items
                                .iter()
                                .filter(|i| matches!(i.outcome, Outcome::Done(_)))
                                .cloned()
                                .collect::<Vec<_>>(),
                        )
                    })
                    .unwrap_or_default(),
                vec![],
            ),
            _ => (
                vec![],
                rows.into_iter()
                    .flatten()
                    .filter_map(|item| {
                        if let Outcome::Approval(value) = &item.outcome {
                            Some(json!({"id":item.id,"review":value}))
                        } else {
                            None
                        }
                    })
                    .collect(),
            ),
        };
        let summaries: Vec<_> = self
            .steps
            .iter()
            .filter_map(|step| {
                self.items.get(&step.id).map(|rows| {
                    json!({"id":step.id,"items":rows.iter().map(|row| match &row.outcome {
                Outcome::Failed(error) => json!({"id":row.id,"error":error}),
                Outcome::Planned(value) => json!({"id":row.id,"plan":value}),
                Outcome::Done(value) if self.test => json!({"id":row.id,"result":brief(value)}),
                Outcome::Uncertain(reason) => json!({"id":row.id,"uncertain":true,"reason":reason}),
                _ => json!({"id":row.id}),
            }).collect::<Vec<_>>()})
                })
            })
            .collect();
        let results = self
            .steps
            .iter()
            .rev()
            .filter(|_| self.status == Status::Done && !self.test)
            .filter_map(|step| self.items.get(&step.id))
            .map(|items| outputs(items))
            .find(|rows| !rows.is_empty())
            .map(|rows| brief(&Value::Array(rows)))
            .unwrap_or_else(|| json!([]));
        json!({
            "results":results,
            "id":self.id,"workflow":self.artifact,"title":self.title,"thread":self.thread,
            "test":self.test,"auto":self.auto,"state":self.status,"step":current.map(|s| &s.id),
            "completed":self.cursor,"total":self.steps.len(),
            "count":successes,"itemsTotal":total_items,
            "items":items,"approvals":approvals,"steps":summaries,
        })
    }

    fn env(&self) -> Value {
        let prior = self.steps[..self.cursor.min(self.steps.len())]
            .iter()
            .filter_map(|step| {
                let items = self.items.get(&step.id)?;
                if self.test
                    && items
                        .iter()
                        .any(|item| matches!(item.outcome, Outcome::Planned(_)))
                {
                    return None;
                }

                let values = outputs(items);
                let mut result = items
                    .first()
                    .and_then(|i| match &i.outcome {
                        Outcome::Done(v) | Outcome::Accepted(v) => v.as_object().cloned(),
                        _ => None,
                    })
                    .unwrap_or_default();
                result.insert("results".into(), json!(values));
                Some((step.id.clone(), Value::Object(result)))
            })
            .collect::<Map<_, _>>();
        json!({"inputs":self.inputs,"steps":prior})
    }

    fn inputs_for(&self, action: &Do) -> Result<Vec<Item>> {
        let mut env = self.env();
        if let Some(when) = &action.when {
            match condition(when, &env) {
                Ok(false) => return Ok(vec![]),
                Err(_) if self.test => (),
                other => {
                    other?;
                }
            }
        }
        let values = if let Some(each) = &action.each {
            match render(&json!(each), &env, self.test)? {
                Value::Array(values) => values,
                unresolved if self.test => vec![unresolved],
                _ => return Err("each must resolve to a list".into()),
            }
        } else {
            vec![Value::Null]
        };
        let input = Value::Object(action.input.clone());
        values
            .into_iter()
            .map(|value| {
                env["item"] = value;
                Ok(Item {
                    id: Uuid::new_v4(),
                    approved: false,
                    request: Uuid::nil(),
                    input: render(&input, &env, self.test)?,
                    outcome: Outcome::Pending,
                })
            })
            .collect()
    }

    pub fn advance(&mut self) -> Result<Option<Do>> {
        while self.status == Status::Running {
            let Some(step) = self.steps.get(self.cursor) else {
                self.status = Status::Done;
                break;
            };
            match &step.action {
                Action::Check(check) => {
                    if self.test
                        || self.checks.contains(&step.id)
                        || self.items.get(&check.redo).is_none_or(Vec::is_empty)
                    {
                        self.cursor += 1;
                    } else {
                        self.status = Status::Check;
                    }
                }
                Action::Do(action) => {
                    if !self.items.contains_key(&step.id) {
                        let items = match self.inputs_for(action) {
                            Ok(items) => items,
                            Err(error) => vec![Item {
                                id: Uuid::new_v4(),
                                approved: false,
                                request: Uuid::nil(),
                                input: Value::Null,
                                outcome: Outcome::Failed(error),
                            }],
                        };
                        self.items.insert(step.id.clone(), items);
                    }
                    let rows = &self.items[&step.id];
                    if rows
                        .iter()
                        .any(|row| matches!(row.outcome, Outcome::Uncertain(_)))
                    {
                        self.status = Status::Uncertain;
                    } else if rows.iter().any(|row| {
                        matches!(
                            row.outcome,
                            Outcome::Waiting { .. } | Outcome::Claimed { .. } | Outcome::Pending
                        )
                    }) {
                        return Ok(Some(action.clone()));
                    } else if rows
                        .iter()
                        .any(|row| matches!(row.outcome, Outcome::Approval(_)))
                    {
                        self.status = Status::Approval;
                    } else if rows
                        .iter()
                        .any(|row| matches!(row.outcome, Outcome::Failed(_)))
                    {
                        self.status = Status::Failed;
                    } else {
                        self.cursor += 1;
                    }
                }
            }
        }
        Ok(None)
    }

    pub fn current_items(&mut self) -> Option<&mut Vec<Item>> {
        self.steps
            .get(self.cursor)
            .and_then(|s| self.items.get_mut(&s.id))
    }

    pub fn set_auto(&mut self, enabled: bool) {
        self.auto = enabled;
        if !enabled || !matches!(self.status, Status::Approval | Status::Running) {
            return;
        }
        for item in self.current_items().into_iter().flatten() {
            if matches!(item.outcome, Outcome::Approval(_)) {
                item.outcome = Outcome::Pending;
            }
        }
        self.status = Status::Running;
    }

    pub fn approve(&mut self, ids: &[Uuid]) -> Result<()> {
        if !matches!(self.status, Status::Approval | Status::Running) {
            return Err("Approval is no longer pending".into());
        }
        let mut found = false;
        for item in self.current_items().into_iter().flatten() {
            let Outcome::Approval(review) = &item.outcome else {
                continue;
            };
            if !ids.contains(&item.id) {
                continue;
            }
            if review["input"].is_object() {
                item.input = review["input"].clone();
            }
            item.approved = true;
            item.outcome = Outcome::Pending;
            found = true;
        }
        if !found {
            return Err("Approval is no longer pending".into());
        }
        self.status = Status::Running;
        Ok(())
    }

    pub fn resolve(&mut self, id: Uuid, again: bool) -> Result<()> {
        if self.status != Status::Uncertain {
            return Err("Nothing needs review.".into());
        }
        let items = self.current_items().ok_or("No step to review")?;
        let item = items
            .iter_mut()
            .find(|i| i.id == id && matches!(i.outcome, Outcome::Uncertain(_)))
            .ok_or("Unknown item")?;
        item.outcome = if again {
            Outcome::Pending
        } else {
            Outcome::Done(json!({}))
        };
        if !items
            .iter()
            .any(|i| matches!(i.outcome, Outcome::Uncertain(_)))
        {
            self.status = Status::Running;
        }
        Ok(())
    }

    pub fn retry(&mut self) -> Result<()> {
        if self.status != Status::Failed {
            return Err("Only failed items can be retried.".into());
        }
        if let Some(items) = self.current_items() {
            for item in items {
                if matches!(item.outcome, Outcome::Failed(_)) && !item.input.is_null() {
                    item.outcome = Outcome::Pending;
                }
            }
        }
        self.status = Status::Running;
        Ok(())
    }

    pub fn answer(&mut self, step: &str, picks: &BTreeMap<Uuid, String>) -> Result<()> {
        let current = self.steps.get(self.cursor).ok_or("No step to check")?;
        let Action::Check(Check { redo, .. }) = &current.action else {
            return Err("No step to check".into());
        };
        if self.status != Status::Check || current.id != step {
            return Err("This check has changed.".into());
        }
        let redo_at = self
            .steps
            .iter()
            .position(|s| s.id == *redo)
            .ok_or("Missing redo step")?;
        let items = self.items.get_mut(redo).ok_or("Missing check items")?;
        let expected = items
            .iter()
            .filter(|i| matches!(i.outcome, Outcome::Done(_)))
            .map(|i| i.id)
            .collect::<BTreeSet<_>>();
        if picks.keys().copied().collect::<BTreeSet<_>>() != expected
            || picks
                .values()
                .any(|v| !["accept", "redo", "skip"].contains(&v.as_str()))
        {
            return Err("Choose accept, redo or skip for each current item ID.".into());
        }
        for item in items {
            match picks.get(&item.id).map(String::as_str) {
                Some("redo") => item.outcome = Outcome::Pending,
                Some("skip") => item.outcome = Outcome::Skipped,
                Some("accept") => {
                    if let Outcome::Done(value) = &item.outcome {
                        item.outcome = Outcome::Accepted(value.clone());
                    }
                }
                _ => (),
            }
        }
        if picks.values().any(|v| v == "redo") {
            self.cursor = redo_at;
        } else {
            self.checks.insert(current.id.clone());
            self.cursor += 1;
        }
        self.status = Status::Running;
        Ok(())
    }
}

pub fn recover(item: &mut Item, epoch: Uuid) {
    if let Outcome::Claimed { epoch: owner, read } = item.outcome {
        if owner != epoch {
            item.outcome = if read {
                Outcome::Pending
            } else {
                Outcome::Uncertain(CLOSED.into())
            };
        }
    }
}
