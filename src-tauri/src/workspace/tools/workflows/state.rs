use crate::artifacts::workflow_definition::{
    self, Action, Ask, AskKind, Check, Code, Compare, Condition, Line, Op, Step,
};
use crate::err;
use crate::language::Language;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Running,
    Check,
    Ask,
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
            Self::Ask => "ask",
            Self::Approval => "approval",
            Self::Failed => "failed",
            Self::Uncertain => "uncertain",
            Self::Stopped => "stopped",
            Self::Done => "done",
        }
    }
    pub fn open(self) -> bool {
        !matches!(self, Self::Stopped | Self::Done)
    }
    pub fn needs_user(self) -> bool {
        self.open() && self != Self::Running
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
    #[serde(rename = "sessionId", alias = "thread")]
    pub thread_id: String,
    pub auto: bool,
    pub test: bool,
    pub options: crate::workspace::Options,
    pub parent: Option<Uuid>,
    pub inputs: Map<String, Value>,
    pub steps: Vec<Step>,
    pub cursor: usize,
    #[serde(alias = "status")]
    pub state: Status,
    pub items: BTreeMap<String, Vec<Item>>,
    pub checks: BTreeSet<String>,
    #[serde(default)]
    pub loops: BTreeMap<String, Round>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Round {
    pub done: u32,
    pub vars: Map<String, Value>,
}

pub const CODE: &str = "code";
const KEPT_ROUNDS: u32 = 20;

pub struct Work {
    pub tool: String,
    input: Map<String, Value>,
    each: Option<String>,
    when: Option<Condition>,
    code: Option<Code>,
}

impl Work {
    fn of(action: &Action) -> Option<Self> {
        match action {
            Action::Do(work) => Some(Self {
                tool: work.tool.clone(),
                input: work.input.clone(),
                each: work.each.clone(),
                when: work.when.clone(),
                code: None,
            }),
            Action::Code(work) => Some(Self {
                tool: CODE.into(),
                input: work.input.clone(),
                each: work.each.clone(),
                when: work.when.clone(),
                code: Some(work.clone()),
            }),
            _ => None,
        }
    }
    fn wrap(&self, input: Value) -> Value {
        match &self.code {
            Some(code) => json!({
                "code":code.code,"input":input,"minutes":code.minutes,"repeatable":code.repeatable,
            }),
            None => input,
        }
    }
}

pub fn unresolved(tool: &str, input: &Value) -> bool {
    let given = if tool == CODE { &input["input"] } else { input };
    given.to_string().contains("{{")
}

fn failed_item(error: String) -> Item {
    Item {
        id: Uuid::new_v4(),
        approved: false,
        request: Uuid::nil(),
        input: Value::Null,
        outcome: Outcome::Failed(error),
    }
}
pub const CLOSED: &str = "The app closed before an answer arrived.";

pub type Result<T> = std::result::Result<T, String>;

pub fn insert(db: &Connection, run: &Run) -> Result<()> {
    db.execute(
        "INSERT INTO workflow_runs(id,artifact,org,thread_id,body,state) VALUES(?,?,?,?,?,?)",
        params![
            run.id.to_string(),
            run.artifact.to_string(),
            run.org,
            run.thread_id,
            serde_json::to_string(run).map_err(err)?,
            run.state.name()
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
            "UPDATE workflow_runs SET body=?,state=?,updated_at=unixepoch() WHERE id=? AND body=?",
            params![body, run.state.name(), run.id.to_string(), before],
        )
        .map_err(err)?
        == 1)
}

pub(crate) fn owns(db: &Connection, thread: &str, child: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM workflow_runs r,json_each(r.body,'$.items') s,json_each(s.value) i
         WHERE r.thread_id=?1 AND r.state NOT IN ('done','stopped')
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

fn order(left: &Value, right: &Value) -> Option<std::cmp::Ordering> {
    left.as_f64()?.partial_cmp(&right.as_f64()?)
}

fn same(left: &Value, right: &Value) -> bool {
    left == right || order(left, right) == Some(std::cmp::Ordering::Equal)
}

fn condition(condition: &Condition, env: &Value) -> Result<bool> {
    let left = render(&condition.left, env, false)?;
    let right = render(condition.right.as_ref().unwrap_or(&Value::Null), env, false)?;
    Ok(match condition.op {
        Compare::Eq => same(&left, &right),
        Compare::Not => !same(&left, &right),
        Compare::Gt => order(&left, &right) == Some(std::cmp::Ordering::Greater),
        Compare::Lt => order(&left, &right) == Some(std::cmp::Ordering::Less),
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

fn answer(ask: &Ask, value: &Value) -> Result<Value> {
    let text = match value {
        Value::String(text) => text.trim().to_owned(),
        Value::Number(number) => number.to_string(),
        _ => return Err("Answer with text or a number.".into()),
    };
    if text.is_empty() || text.chars().count() > 4000 {
        return Err("Answer with 1 to 4000 characters.".into());
    }
    match ask.kind {
        AskKind::Text | AskKind::File => Ok(json!(text)),
        AskKind::Choice if ask.choices.contains(&text) => Ok(json!(text)),
        AskKind::Choice => Err("Choose one of the listed options.".into()),
        AskKind::Number => {
            let plain = text.replace(',', "");
            let number: serde_json::Number = plain
                .parse()
                .map_err(|_| "Answer with a number.".to_owned())?;
            Ok(Value::Number(number))
        }
    }
}

impl Run {
    pub fn lines(&self) -> Vec<Line> {
        workflow_definition::lines(&self.steps)
    }

    fn place(&self, within: &[String], id: &str) -> String {
        let mut rounds = vec![];
        for (depth, name) in within.iter().enumerate() {
            let key = self.place(&within[..depth], name);
            rounds.push((self.loops.get(&key).map_or(0, |r| r.done) + 1).to_string());
        }
        if rounds.is_empty() {
            id.to_owned()
        } else {
            format!("{id}#{}", rounds.join("."))
        }
    }

    fn here(&self, line: &Line) -> String {
        self.place(&line.within, &line.step.id)
    }

    pub fn view(&self) -> Value {
        let lines = self.lines();
        let current = lines.get(self.cursor);
        let rows = current.and_then(|line| self.items.get(&self.here(line)));
        let completed = |items: &[Item]| {
            items
                .iter()
                .filter(|i| matches!(i.outcome, Outcome::Done(_) | Outcome::Accepted(_)))
                .count()
        };
        let (successes, total_items) = if self.state == Status::Done {
            self.items.values().fold((0, 0), |(done, total), items| {
                (done + completed(items), total + items.len())
            })
        } else {
            (
                rows.map_or(0, |items| completed(items)),
                rows.map_or(0, Vec::len),
            )
        };
        let checking = match current.map(|line| (line, &line.step.action)) {
            Some((line, Action::Check(check))) => self
                .items
                .get(&self.place(&line.within, &check.redo))
                .map(|items| {
                    let fresh: Vec<_> = items
                        .iter()
                        .filter(|i| matches!(i.outcome, Outcome::Done(_)))
                        .cloned()
                        .collect();
                    brief(&Value::Array(outputs(&fresh)))
                }),
            _ => None,
        };
        let approvals: Vec<_> = rows
            .into_iter()
            .flatten()
            .filter_map(|item| match &item.outcome {
                Outcome::Approval(value) => Some(json!({"id":item.id,"review":value})),
                _ => None,
            })
            .collect();
        let question = match (self.state, current) {
            (Status::Ask, Some(line)) => self.question(line, &lines),
            _ => Value::Null,
        };
        let rounds: Vec<_> = current
            .map(|line| line.within.as_slice())
            .unwrap_or_default()
            .iter()
            .enumerate()
            .filter_map(|(depth, id)| {
                let line = current?;
                let key = self.place(&line.within[..depth], id);
                let max = lines.iter().find_map(|l| match &l.step.action {
                    Action::Repeat(r) if l.step.id == *id => Some(r.repeat.max),
                    _ => None,
                });
                Some(json!({"id":id,"round":self.loops.get(&key)?.done + 1,"max":max}))
            })
            .collect();
        let is_work = |line: &&Line| line.op == Op::Run;
        json!({
            "results":self.results(&lines),
            "id":self.id,"workflow":self.artifact,"title":self.title,"sessionId":self.thread_id,
            "test":self.test,"auto":self.auto,"state":self.state,
            "step":current.map(|line| &line.step.id),
            "completed":lines.iter().take(self.cursor).filter(is_work).count(),
            "total":lines.iter().filter(is_work).count(),
            "count":successes,"itemsTotal":total_items,"rounds":rounds,"question":question,
            "items":checking.unwrap_or_else(|| json!([])),"approvals":approvals,
            "steps":self.summaries(&lines),"marks":self.marks(&lines),
        })
    }

    fn marks(&self, lines: &[Line]) -> Map<String, Value> {
        let mut marks = Map::new();
        for line in lines.iter().filter(|line| line.op == Op::Run) {
            let Some(items) = self.latest(&line.step.id) else {
                continue;
            };
            let has = |wanted: fn(&Outcome) -> bool| items.iter().any(|i| wanted(&i.outcome));
            let mark = if has(|o| matches!(o, Outcome::Failed(_) | Outcome::Uncertain(_))) {
                "failed"
            } else if has(|o| matches!(o, Outcome::Planned(_))) {
                "skipped"
            } else if items
                .iter()
                .all(|i| matches!(i.outcome, Outcome::Done(_) | Outcome::Accepted(_)))
            {
                "done"
            } else {
                continue;
            };
            marks.insert(line.step.id.clone(), json!(mark));
        }
        let moving = self.state.open() && self.state != Status::Failed;
        if moving {
            if let Some(line) = lines.get(self.cursor) {
                marks.insert(line.step.id.clone(), json!("now"));
            }
        }
        marks
    }

    fn latest(&self, id: &str) -> Option<&Vec<Item>> {
        let round = |key: &str| -> Vec<u32> {
            key.split('#')
                .nth(1)
                .unwrap_or_default()
                .split('.')
                .filter_map(|part| part.parse().ok())
                .collect()
        };
        self.items
            .iter()
            .filter(|(key, _)| key.split('#').next() == Some(id))
            .max_by_key(|(key, _)| round(key))
            .map(|(_, items)| items)
    }

    pub fn detail(&self, id: &str) -> Value {
        let rows: Vec<_> = self
            .latest(id)
            .into_iter()
            .flatten()
            .take(20)
            .map(|item| {
                let mut row = json!({"input":brief(&item.input)});
                match &item.outcome {
                    Outcome::Done(value) => row["result"] = brief(value),
                    Outcome::Failed(error) => row["error"] = json!(error),
                    Outcome::Planned(value) => row["plan"] = brief(value),
                    _ => {}
                }
                row
            })
            .collect();
        json!(rows)
    }

    fn summaries(&self, lines: &[Line]) -> Vec<Value> {
        let order = |key: &str| {
            let id = key.split('#').next().unwrap_or(key);
            lines.iter().position(|line| line.step.id == id)
        };
        let mut keys: Vec<_> = self.items.keys().collect();
        keys.sort_by_key(|key| order(key));
        keys.into_iter()
            .map(|key| {
                let mut parts = key.splitn(2, '#');
                let rows: Vec<_> = self.items[key]
                    .iter()
                    .map(|row| match &row.outcome {
                        Outcome::Failed(error) => json!({"id":row.id,"error":error}),
                        Outcome::Planned(value) => json!({"id":row.id,"plan":value}),
                        Outcome::Done(value) if self.test => {
                            json!({"id":row.id,"result":brief(value)})
                        }
                        Outcome::Uncertain(reason) => {
                            json!({"id":row.id,"uncertain":true,"reason":reason})
                        }
                        Outcome::Waiting { .. } | Outcome::Claimed { .. } => {
                            json!({"id":row.id,"running":true})
                        }
                        Outcome::Done(_) | Outcome::Accepted(_) => json!({"id":row.id,"done":true}),
                        _ => json!({"id":row.id}),
                    })
                    .collect();
                json!({"key":key,"id":parts.next(),"round":parts.next(),"items":rows})
            })
            .collect()
    }

    fn results(&self, lines: &[Line]) -> Value {
        if self.state != Status::Done || self.test {
            return json!([]);
        }
        for line in lines.iter().rev().filter(|line| line.within.is_empty()) {
            if matches!(line.op, Op::Loop { .. }) {
                if let Some(round) = self.loops.get(&line.step.id) {
                    if !round.vars.is_empty() {
                        return json!([{"id":line.step.id,"result":brief(&json!(round.vars))}]);
                    }
                }
            }
            let rows = self
                .items
                .get(&line.step.id)
                .map(|items| outputs(items))
                .unwrap_or_default();
            if !rows.is_empty() {
                return brief(&Value::Array(rows));
            }
        }
        json!([])
    }

    fn env(&self, lines: &[Line]) -> Value {
        let within: &[String] = lines
            .get(self.cursor)
            .map(|line| line.within.as_slice())
            .unwrap_or_default();
        let mut prior = Map::new();
        for line in lines.iter().take(self.cursor) {
            if !within.starts_with(&line.within) {
                continue;
            }
            let key = self.here(line);
            if matches!(line.op, Op::Loop { .. }) {
                if let Some(round) = self.loops.get(&key) {
                    prior.insert(line.step.id.clone(), json!(round.vars));
                }
                continue;
            }
            let Some(items) = self.items.get(&key) else {
                continue;
            };
            let planned = items
                .iter()
                .any(|item| matches!(item.outcome, Outcome::Planned(_)));
            if self.test && planned {
                continue;
            }
            let mut result = items
                .first()
                .and_then(|i| match &i.outcome {
                    Outcome::Done(v) | Outcome::Accepted(v) => v.as_object().cloned(),
                    _ => None,
                })
                .unwrap_or_default();
            result.insert("results".into(), json!(outputs(items)));
            prior.insert(line.step.id.clone(), Value::Object(result));
        }
        let vars = within.split_last().and_then(|(name, outer)| {
            self.loops
                .get(&self.place(outer, name))
                .map(|round| &round.vars)
        });
        json!({"inputs":self.inputs,"steps":prior,"loop":vars})
    }

    fn inputs_for(&self, work: &Work, lines: &[Line]) -> Result<Vec<Item>> {
        let mut env = self.env(lines);
        if let Some(when) = &work.when {
            match condition(when, &env) {
                Ok(false) => return Ok(vec![]),
                Err(_) if self.test => (),
                other => {
                    other?;
                }
            }
        }
        let values = if let Some(each) = &work.each {
            match render(&json!(each), &env, self.test)? {
                Value::Array(values) => values,
                unresolved if self.test => vec![unresolved],
                _ => return Err("each must resolve to a list".into()),
            }
        } else {
            vec![Value::Null]
        };
        let input = Value::Object(work.input.clone());
        values
            .into_iter()
            .map(|value| {
                env["item"] = value;
                Ok(Item {
                    id: Uuid::new_v4(),
                    approved: false,
                    request: Uuid::nil(),
                    input: work.wrap(render(&input, &env, self.test)?),
                    outcome: Outcome::Pending,
                })
            })
            .collect()
    }

    fn halt(&mut self, key: String, error: String) {
        if self.test {
            self.items.insert(
                key,
                vec![Item {
                    outcome: Outcome::Planned(json!({"unknown":error})),
                    ..failed_item(String::new())
                }],
            );
            self.state = Status::Done;
        } else {
            self.items.insert(key, vec![failed_item(error)]);
            self.state = Status::Failed;
        }
    }

    fn turn(&mut self, line: &Line, lines: &[Line], language: Language) -> Result<()> {
        let key = self.here(line);
        match (line.op, &line.step.action) {
            (Op::Jump(to), _) => self.cursor = to,
            (Op::Branch { otherwise }, Action::If(branch)) => {
                self.cursor = if condition(&branch.test, &self.env(lines))? {
                    self.cursor + 1
                } else {
                    otherwise
                };
            }
            (Op::Loop { end }, Action::Repeat(repeat)) => {
                let rounds = &repeat.repeat;
                let mut env = self.env(lines);
                if !self.loops.contains_key(&key) {
                    let start = render(&Value::Object(rounds.start.clone()), &env, false)?;
                    let vars = start.as_object().cloned().unwrap_or_default();
                    self.loops.insert(key.clone(), Round { done: 0, vars });
                }
                let round = &self.loops[&key];
                env["loop"] = json!(round.vars);
                if !condition(&rounds.test, &env)? {
                    self.cursor = end;
                } else if round.done >= rounds.max {
                    let max = rounds.max;
                    return Err(language.fill(
                        "Stopped after repeating more than {max} times.",
                        "{max}번을 넘겨 멈췄어요.",
                        &[("max", &max)],
                    ));
                } else {
                    self.cursor += 1;
                }
            }
            (Op::Next { start }, Action::Repeat(repeat)) => {
                let env = self.env(lines);
                let next = render(&Value::Object(repeat.repeat.next.clone()), &env, false)?;
                let outer = &line.within[..line.within.len() - 1];
                let key = self.place(outer, &line.step.id);
                let old = self.loops.get(&key).map_or(0, |r| r.done + 1);
                if let Some(expired) = old.checked_sub(KEPT_ROUNDS).filter(|n| *n > 0) {
                    let prefix = key.split_once('#').map_or("", |(_, rounds)| rounds);
                    let tail = if prefix.is_empty() {
                        format!("#{expired}")
                    } else {
                        format!("#{prefix}.{expired}")
                    };
                    let gone =
                        |key: &String| key.ends_with(&tail) || key.contains(&format!("{tail}."));
                    self.items.retain(|key, _| !gone(key));
                    self.loops.retain(|key, _| !gone(key));
                }
                let round = self.loops.entry(key).or_default();
                round.done += 1;
                round
                    .vars
                    .extend(next.as_object().cloned().unwrap_or_default());
                self.cursor = start;
            }
            _ => return Err("This workflow step cannot run.".into()),
        }
        Ok(())
    }

    pub fn advance(&mut self, language: Language) -> Result<Option<Work>> {
        let lines = self.lines();
        while self.state == Status::Running {
            let Some(line) = lines.get(self.cursor) else {
                self.state = Status::Done;
                break;
            };
            let key = self.here(line);
            if line.op != Op::Run {
                if let Err(error) = self.turn(line, &lines, language) {
                    self.halt(key, error);
                }
                continue;
            }
            if let Action::Check(check) = &line.step.action {
                let target = self.place(&line.within, &check.redo);
                if self.test
                    || self.checks.contains(&key)
                    || self.items.get(&target).is_none_or(Vec::is_empty)
                {
                    self.cursor += 1;
                } else {
                    self.state = Status::Check;
                }
                continue;
            }
            if matches!(line.step.action, Action::Ask(_)) {
                if self.items.contains_key(&key) {
                    self.cursor += 1;
                } else {
                    self.state = Status::Ask;
                }
                continue;
            }
            let Some(work) = Work::of(&line.step.action) else {
                return Err("This workflow step cannot run.".into());
            };
            if !self.items.contains_key(&key) {
                let items = self
                    .inputs_for(&work, &lines)
                    .unwrap_or_else(|error| vec![failed_item(error)]);
                self.items.insert(key.clone(), items);
            }
            let has = |wanted: fn(&Outcome) -> bool| {
                self.items[&key].iter().any(|row| wanted(&row.outcome))
            };
            if has(|o| matches!(o, Outcome::Uncertain(_))) {
                self.state = Status::Uncertain;
            } else if has(|o| {
                matches!(
                    o,
                    Outcome::Waiting { .. } | Outcome::Claimed { .. } | Outcome::Pending
                )
            }) {
                return Ok(Some(work));
            } else if has(|o| matches!(o, Outcome::Approval(_))) {
                self.state = Status::Approval;
            } else if has(|o| matches!(o, Outcome::Failed(_))) {
                self.state = Status::Failed;
            } else {
                self.cursor += 1;
            }
        }
        Ok(None)
    }

    pub fn current_items(&mut self) -> Option<&mut Vec<Item>> {
        let key = self.here(self.lines().get(self.cursor)?);
        self.items.get_mut(&key)
    }

    fn question(&self, line: &Line, lines: &[Line]) -> Value {
        let Action::Ask(ask) = &line.step.action else {
            return Value::Null;
        };
        let text = render(&json!(ask.ask), &self.env(lines), true).unwrap_or(json!(ask.ask));
        json!({"key":self.here(line),"text":text,"type":ask.kind,"choices":ask.choices})
    }

    pub fn reply(&mut self, key: &str, value: &Value) -> Result<()> {
        let lines = self.lines();
        let line = lines.get(self.cursor).ok_or("Nothing to answer")?;
        let Action::Ask(ask) = &line.step.action else {
            return Err("Nothing to answer".into());
        };
        if self.state != Status::Ask || self.here(line) != key {
            return Err("This question has changed. Read its latest status.".into());
        }
        let value = answer(ask, value)?;
        self.items.insert(
            key.into(),
            vec![Item {
                outcome: Outcome::Done(json!({"value":value})),
                ..failed_item(String::new())
            }],
        );
        self.cursor += 1;
        self.state = Status::Running;
        Ok(())
    }

    pub fn set_auto(&mut self, enabled: bool) {
        self.auto = enabled;
        if !enabled || !matches!(self.state, Status::Approval | Status::Running) {
            return;
        }
        for item in self.current_items().into_iter().flatten() {
            if matches!(item.outcome, Outcome::Approval(_)) {
                item.outcome = Outcome::Pending;
            }
        }
        self.state = Status::Running;
    }

    pub fn approve(&mut self, ids: &[Uuid]) -> Result<()> {
        if !matches!(self.state, Status::Approval | Status::Running) {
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
        self.state = Status::Running;
        Ok(())
    }

    pub fn resolve(&mut self, id: Uuid, again: bool) -> Result<()> {
        if self.state != Status::Uncertain {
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
            self.state = Status::Running;
        }
        Ok(())
    }

    pub fn retry(&mut self) -> Result<()> {
        if self.state != Status::Failed {
            return Err("Only failed items can be retried.".into());
        }
        let lines = self.lines();
        let key = lines.get(self.cursor).map(|line| self.here(line));
        let items = key.as_ref().and_then(|key| self.items.get_mut(key));
        let mut unbuilt = false;
        for item in items.into_iter().flatten() {
            if matches!(item.outcome, Outcome::Failed(_)) {
                unbuilt |= item.input.is_null();
                item.outcome = Outcome::Pending;
            }
        }
        if let Some(key) = key.filter(|_| unbuilt) {
            self.items.remove(&key);
        }
        self.state = Status::Running;
        Ok(())
    }

    pub fn answer(&mut self, step: &str, picks: &BTreeMap<Uuid, String>) -> Result<()> {
        let lines = self.lines();
        let line = lines.get(self.cursor).ok_or("No step to check")?;
        let Action::Check(Check { redo, .. }) = &line.step.action else {
            return Err("No step to check".into());
        };
        if self.state != Status::Check || line.step.id != step {
            return Err("This check has changed.".into());
        }
        let key = self.here(line);
        let redo_at = self.cursor.checked_sub(1).ok_or("Missing redo step")?;
        let target = self.place(&line.within, redo);
        let items = self.items.get_mut(&target).ok_or("Missing check items")?;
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
            self.checks.insert(key);
            self.cursor += 1;
        }
        self.state = Status::Running;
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
