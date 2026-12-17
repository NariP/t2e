use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeSet;

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum Steps {
    Legacy(Vec<String>),
    Sequence(Vec<Step>),
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Step {
    pub id: String,
    #[serde(flatten)]
    pub action: Action,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum Action {
    Do(Do),
    Check(Check),
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Do {
    #[serde(rename = "do")]
    pub tool: String,
    pub input: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub each: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<Condition>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Check {
    pub check: String,
    pub redo: String,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Condition {
    pub left: Value,
    pub op: Compare,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub right: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Compare {
    Eq,
    Gt,
    Contains,
    Empty,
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

fn available(
    path: &str,
    inputs: &Map<String, Value>,
    previous: &BTreeSet<&str>,
    item: bool,
) -> bool {
    let mut parts = path.split('.');
    match (parts.next(), parts.next()) {
        (Some("inputs"), Some(input)) => inputs.contains_key(input),
        (Some("steps"), Some(step)) => previous.contains(step),
        (Some("item"), _) => item,
        _ => false,
    }
}

pub(crate) fn validate(steps: &[Step], inputs: &Map<String, Value>) -> Result<(), String> {
    if !(1..=30).contains(&steps.len()) || inputs.len() > 20 || !inputs.keys().all(|id| key(id)) {
        return Err("Provide 1–30 steps and up to 20 valid input names.".into());
    }
    let mut seen = BTreeSet::new();
    let mut each_steps = BTreeSet::new();
    for (index, step) in steps.iter().enumerate() {
        let invalid = |error: &str| format!("Workflow step {}: {error}", step.id);
        if !key(&step.id) || seen.contains(step.id.as_str()) {
            return Err(invalid("invalid or duplicate ID"));
        }
        let check = |value: &Value, item| {
            references(value, &|path| available(path, inputs, &seen, item)).map_err(|e| invalid(&e))
        };
        match &step.action {
            Action::Do(action) => {
                if !crate::workspace::tools::is_available(&action.tool)
                    || ["wait_for", "workflow_save", "workflow_control"]
                        .contains(&action.tool.as_str())
                {
                    return Err(invalid(&format!("unavailable tool {}", action.tool)));
                }
                if let Some(each) = &action.each {
                    let path = reference(each).map_err(|e| invalid(&e))?;
                    if !available(path, inputs, &seen, false) {
                        return Err(invalid(
                            "each must reference a declared list or earlier result",
                        ));
                    }
                    each_steps.insert(step.id.as_str());
                }
                if let Some(condition) = &action.when {
                    check(&condition.left, false)?;
                    if (condition.op == Compare::Empty) != condition.right.is_none() {
                        return Err(invalid("provide a right operand except for empty"));
                    }
                    if let Some(right) = &condition.right {
                        check(right, false)?;
                    }
                }
                check(&Value::Object(action.input.clone()), action.each.is_some())?;
            }
            Action::Check(action) => {
                let path = reference(&action.check).map_err(|e| invalid(&e))?;
                if path != format!("steps.{}.results", action.redo)
                    || !each_steps.contains(action.redo.as_str())
                    || steps[index - 1].id != action.redo
                {
                    return Err(invalid(
                        "check must directly follow the each step it checks and redoes",
                    ));
                }
            }
        }
        seen.insert(step.id.as_str());
    }
    Ok(())
}
