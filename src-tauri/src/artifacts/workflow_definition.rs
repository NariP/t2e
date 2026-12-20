use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeSet;

const MAX_STEPS: usize = 60;
const MAX_DEPTH: usize = 3;
const MAX_ROUNDS: u32 = 1000;
const MAX_MINUTES: u32 = 120;
const MAX_SOURCE: usize = 64 * 1024;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum Steps {
    Legacy(Vec<String>),
    Sequence(Vec<Step>),
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Step {
    pub id: String,
    #[serde(flatten)]
    pub action: Action,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(untagged)]
#[cfg_attr(test, ts(rename = "WorkflowAction"))]
pub enum Action {
    Do(Do),
    Check(Check),
    Ask(Ask),
    Code(Code),
    If(If),
    Repeat(Repeat),
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Do {
    #[serde(rename = "do")]
    pub tool: String,
    pub input: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub each: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub when: Option<Condition>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Check {
    pub check: String,
    pub redo: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AskKind {
    #[default]
    Text,
    Number,
    Choice,
    File,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Ask {
    pub ask: String,
    #[serde(default, rename = "type")]
    pub kind: AskKind,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Language {
    #[default]
    Node,
    Python,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    #[serde(default)]
    pub language: Language,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub hash: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Code {
    pub code: Source,
    #[serde(default)]
    pub input: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub each: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub when: Option<Condition>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub repeatable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub minutes: Option<u32>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct If {
    #[serde(rename = "if")]
    pub test: Condition,
    pub then: Vec<Step>,
    #[serde(default, rename = "else", skip_serializing_if = "Vec::is_empty")]
    pub otherwise: Vec<Step>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, ts(rename = "WorkflowRepeat"))]
pub struct Repeat {
    pub repeat: Rounds,
    pub steps: Vec<Step>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Rounds {
    #[serde(rename = "while")]
    pub test: Condition,
    pub max: u32,
    #[serde(default)]
    pub start: Map<String, Value>,
    #[serde(default)]
    pub next: Map<String, Value>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, ts(rename = "WorkflowCondition"))]
pub struct Condition {
    pub left: Value,
    pub op: Compare,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub right: Option<Value>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Compare {
    Eq,
    Not,
    Gt,
    Lt,
    Contains,
    Empty,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Op {
    Run,
    Branch { otherwise: usize },
    Jump(usize),
    Loop { end: usize },
    Next { start: usize },
}

#[derive(Clone, Debug)]
pub struct Line {
    pub step: Step,
    pub op: Op,
    pub within: Vec<String>,
}

pub fn lines(steps: &[Step]) -> Vec<Line> {
    let mut out = vec![];
    flatten(steps, &[], &mut out);
    out
}

fn shell(step: &Step) -> Step {
    let mut step = step.clone();
    match &mut step.action {
        Action::If(branch) => {
            branch.then.clear();
            branch.otherwise.clear();
        }
        Action::Repeat(repeat) => repeat.steps.clear(),
        _ => (),
    }
    step
}

fn flatten(steps: &[Step], within: &[String], out: &mut Vec<Line>) {
    for step in steps {
        let at = out.len();
        let line = |op| Line {
            step: shell(step),
            op,
            within: within.to_vec(),
        };
        match &step.action {
            Action::If(branch) => {
                out.push(line(Op::Branch { otherwise: 0 }));
                flatten(&branch.then, within, out);
                let jump = out.len();
                out.push(line(Op::Jump(0)));
                out[at].op = Op::Branch {
                    otherwise: out.len(),
                };
                flatten(&branch.otherwise, within, out);
                out[jump].op = Op::Jump(out.len());
            }
            Action::Repeat(repeat) => {
                out.push(line(Op::Loop { end: 0 }));
                let inner = [within, std::slice::from_ref(&step.id)].concat();
                flatten(&repeat.steps, &inner, out);
                let mut next = line(Op::Next { start: at });
                next.within = inner;
                out.push(next);
                out[at].op = Op::Loop { end: out.len() };
            }
            _ => out.push(line(Op::Run)),
        }
    }
}

pub fn all_steps(steps: &[Step]) -> Vec<&Step> {
    let mut out = vec![];
    for step in steps {
        out.push(step);
        match &step.action {
            Action::If(branch) => {
                out.extend(all_steps(&branch.then));
                out.extend(all_steps(&branch.otherwise));
            }
            Action::Repeat(repeat) => out.extend(all_steps(&repeat.steps)),
            _ => (),
        }
    }
    out
}

pub(super) fn key(id: &str) -> bool {
    super::manifest::identifier(id) && !id.contains('.')
}

fn reference(text: &str) -> Result<&str, String> {
    let path = text
        .strip_prefix("{{")
        .and_then(|s| s.strip_suffix("}}"))
        .ok_or("use one {{path}} reference")?;
    let path = path.trim();
    if path.split('.').all(key) {
        Ok(path)
    } else {
        Err("invalid reference path".into())
    }
}

fn references(value: &Value, valid: &impl Fn(&str) -> bool) -> Result<(), String> {
    match value {
        Value::Array(items) => items.iter().try_for_each(|v| references(v, valid)),
        Value::Object(fields) => fields.values().try_for_each(|v| references(v, valid)),
        Value::String(text) => {
            let mut rest = text.as_str();
            while let Some(start) = rest.find("{{") {
                if rest[..start].contains("}}") {
                    return Err("unexpected template ending".into());
                }
                rest = &rest[start..];
                let end = rest.find("}}").ok_or("missing template ending")? + 2;
                let path = reference(&rest[..end])?;
                if !valid(path) {
                    return Err(format!("unknown template path {path}"));
                }
                rest = &rest[end..];
            }
            if rest.contains("}}") {
                return Err("unexpected template ending".into());
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

#[derive(Clone)]
struct Scope<'a> {
    inputs: &'a Map<String, Value>,
    seen: BTreeSet<String>,
    vars: Option<&'a Map<String, Value>>,
    depth: usize,
}

impl Scope<'_> {
    fn allows(&self, path: &str, item: bool) -> bool {
        let mut parts = path.split('.');
        match (parts.next(), parts.next()) {
            (Some("inputs"), Some(input)) => self.inputs.contains_key(input),
            (Some("steps"), Some(step)) => self.seen.contains(step),
            (Some("loop"), Some(name)) => self.vars.is_some_and(|vars| vars.contains_key(name)),
            (Some("item"), _) => item,
            _ => false,
        }
    }
    fn values(&self, fields: &Map<String, Value>, item: bool) -> Result<(), String> {
        fields
            .values()
            .try_for_each(|value| references(value, &|path| self.allows(path, item)))
    }
    fn list(&self, each: &Option<String>) -> Result<(), String> {
        let Some(each) = each else { return Ok(()) };
        if self.allows(reference(each)?, false) {
            Ok(())
        } else {
            Err("each must reference a declared list or earlier result".into())
        }
    }
    fn condition(&self, condition: &Condition) -> Result<(), String> {
        if (condition.op == Compare::Empty) != condition.right.is_none() {
            return Err("provide a right operand except for empty".into());
        }
        for value in std::iter::once(&condition.left).chain(&condition.right) {
            references(value, &|path| self.allows(path, false))?;
        }
        Ok(())
    }
}

fn project_file(path: &str) -> bool {
    path.len() <= 400
        && !path.trim().is_empty()
        && std::path::Path::new(path)
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
}

fn source(code: &Source) -> Result<(), String> {
    match (&code.source, &code.file) {
        (Some(text), None) if code.hash.is_none() => {
            if text.trim().is_empty() || text.len() > MAX_SOURCE {
                return Err("code needs 1 byte to 64 KB of source".into());
            }
            Ok(())
        }
        (None, Some(file)) if project_file(file) => Ok(()),
        _ => Err("code needs either source or a project file path".into()),
    }
}

fn check_step(
    step: &Step,
    before: Option<&Step>,
    scope: &Scope,
) -> Result<BTreeSet<String>, String> {
    let mut added = BTreeSet::from([step.id.clone()]);
    match &step.action {
        Action::Do(action) => {
            if (action.tool != "bot_team" && !crate::workspace::tools::is_available(&action.tool))
                || ["wait_for", "workflow_save", "workflow_control"].contains(&action.tool.as_str())
            {
                return Err(format!("unavailable tool {}", action.tool));
            }
            scope.list(&action.each)?;
            action
                .when
                .iter()
                .try_for_each(|when| scope.condition(when))?;
            scope.values(&action.input, action.each.is_some())?;
        }
        Action::Code(action) => {
            source(&action.code)?;
            if action
                .minutes
                .is_some_and(|n| !(1..=MAX_MINUTES).contains(&n))
            {
                return Err("minutes must be 1 to 120".into());
            }
            scope.list(&action.each)?;
            action
                .when
                .iter()
                .try_for_each(|when| scope.condition(when))?;
            scope.values(&action.input, action.each.is_some())?;
        }
        Action::Check(action) => {
            let path = reference(&action.check)?;
            let repeats = before.is_some_and(|step| {
                step.id == action.redo
                    && match &step.action {
                        Action::Do(work) => work.each.is_some(),
                        Action::Code(work) => work.each.is_some(),
                        _ => false,
                    }
            });
            if !repeats || path != format!("steps.{}.results", action.redo) {
                return Err("check must directly follow the each step it checks and redoes".into());
            }
        }
        Action::Ask(action) => {
            let question = action.ask.trim();
            if question.is_empty() || question.chars().count() > 300 {
                return Err("ask needs a question of 1 to 300 characters".into());
            }
            let choices = action.choices.len();
            let expected = action.kind == AskKind::Choice;
            if expected != (2..=20).contains(&choices) || (!expected && choices > 0) {
                return Err("choices needs 2 to 20 options and only for type choice".into());
            }
            references(&Value::String(action.ask.clone()), &|path| {
                scope.allows(path, false)
            })?;
        }
        Action::If(branch) => {
            scope.condition(&branch.test)?;
            if branch.then.is_empty() && branch.otherwise.is_empty() {
                return Err("if needs steps in then or else".into());
            }
            let mut inner = scope.clone();
            inner.depth += 1;
            let then = check_list(&branch.then, inner.clone())?;
            let otherwise = check_list(&branch.otherwise, inner)?;
            added.extend(then.intersection(&otherwise).cloned());
        }
        Action::Repeat(action) => {
            let rounds = &action.repeat;
            if !(1..=MAX_ROUNDS).contains(&rounds.max) || action.steps.is_empty() {
                return Err("repeat needs steps and max of 1 to 1000".into());
            }
            if !rounds.start.keys().all(|name| key(name))
                || !rounds
                    .next
                    .keys()
                    .all(|name| rounds.start.contains_key(name))
            {
                return Err("next may only change values listed in start".into());
            }
            scope.values(&rounds.start, false)?;
            let mut inner = scope.clone();
            inner.depth += 1;
            inner.vars = Some(&rounds.start);
            inner.condition(&rounds.test)?;
            let body = check_list(&action.steps, inner.clone())?;
            inner.seen.extend(body);
            inner.values(&rounds.next, false)?;
        }
    }
    Ok(added)
}

fn check_list(steps: &[Step], mut scope: Scope) -> Result<BTreeSet<String>, String> {
    if scope.depth > MAX_DEPTH {
        return Err("if and repeat can nest up to 3 levels".into());
    }
    let mut added = BTreeSet::new();
    for (index, step) in steps.iter().enumerate() {
        let before = index.checked_sub(1).map(|i| &steps[i]);
        let found = check_step(step, before, &scope)
            .map_err(|error| format!("Workflow step {}: {error}", step.id))?;
        scope.seen.extend(found.iter().cloned());
        added.extend(found);
    }
    Ok(added)
}

fn unique(steps: &[Step], taken: &mut BTreeSet<String>) -> Result<(), String> {
    for step in steps {
        if !key(&step.id) || !taken.insert(step.id.clone()) {
            return Err(format!(
                "Workflow step {}: invalid or duplicate ID",
                step.id
            ));
        }
        match &step.action {
            Action::If(branch) => {
                let mut other = taken.clone();
                unique(&branch.then, taken)?;
                unique(&branch.otherwise, &mut other)?;
                taken.extend(other);
            }
            Action::Repeat(repeat) => unique(&repeat.steps, taken)?,
            _ => (),
        }
    }
    Ok(())
}

pub(crate) fn validate(steps: &[Step], inputs: &Map<String, Value>) -> Result<(), String> {
    let count = all_steps(steps).len();
    if !(1..=MAX_STEPS).contains(&count) || inputs.len() > 20 || !inputs.keys().all(|id| key(id)) {
        return Err("Provide 1–60 steps and up to 20 valid input names.".into());
    }
    unique(steps, &mut BTreeSet::new())?;
    check_list(
        steps,
        Scope {
            inputs,
            seen: BTreeSet::new(),
            vars: None,
            depth: 0,
        },
    )
    .map(|_| ())
}
