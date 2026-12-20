use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub(crate) type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub(crate) enum ToolSafetyClass {
    ReadOnly,
    Write,
    ExternalSend,
    ApprovalRequired,
    Wait,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchStep {
    pub id: String,
    pub tool: String,
    pub args: Value,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct BatchLimits {
    pub max_steps: usize,
    pub max_output_bytes: usize,
}

impl Default for BatchLimits {
    fn default() -> Self {
        Self {
            max_steps: 12,
            max_output_bytes: 32_768,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StepOutcome {
    pub step_id: String,
    pub tool: String,
    pub output: Option<Value>,
    pub bytes: usize,
    pub error: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchReceipt {
    pub completed: Vec<StepOutcome>,
    pub failed_step_id: Option<String>,
    pub skipped_step_ids: Vec<String>,
    pub total_bytes: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum BatchDecision {
    Executed(BatchReceipt),
    #[serde(rename_all = "camelCase")]
    NeedsApproval {
        blocked_step_id: String,
        tool_name: String,
        safety_class: ToolSafetyClass,
        reason: String,
    },
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub(crate) struct BatchPolicy {
    safety: Option<ToolSafetyClass>,
    actions: Vec<String>,
    operations: Vec<String>,
    sends: Vec<String>,
    without: Vec<String>,
}

fn declaration(name: &str) -> Option<&'static crate::workspace::tools::Declaration> {
    crate::workspace::tools::declared()
        .ok()?
        .iter()
        .find(|tool| tool.name == name)
}

pub(crate) fn classify_tool_safety(tool_name: &str) -> ToolSafetyClass {
    if let Some(tool) = declaration(tool_name) {
        return tool.batch.safety.unwrap_or(if tool.mutating {
            ToolSafetyClass::Write
        } else {
            ToolSafetyClass::ApprovalRequired
        });
    }
    match tool_name {
        "memory_get" | "memory_search" | "today_overview" | "file_read" | "list_files"
        | "search_files" | "git_status" | "git_diff" | "git_log" | "routines_list"
        | "inbox_list" | "calendar_today" | "open_threads" => ToolSafetyClass::ReadOnly,
        "wait" | "short_wait" | "park_conversation" => ToolSafetyClass::Wait,
        "email_send" | "telegram_send" | "git_push" | "deploy_promote" => {
            ToolSafetyClass::ExternalSend
        }
        "file_write" | "file_edit" | "file_delete" | "terminal_run" | "git_commit" => {
            ToolSafetyClass::Write
        }
        _ => ToolSafetyClass::ApprovalRequired,
    }
}

pub(crate) fn step_safety(name: &str, args: &Value, requested: ToolSafetyClass) -> ToolSafetyClass {
    use ToolSafetyClass::*;
    if name == "codemode_batch" || args.get("confirmToken").is_some() {
        return ApprovalRequired;
    }
    let fallback = classify_tool_safety(name);
    if requested != ReadOnly && requested != fallback {
        return requested;
    }
    let Some(tool) = declaration(name) else {
        return fallback;
    };
    let rule = &tool.batch;
    if !args.is_object() {
        return fallback;
    }
    let matches = |key: &str, values: &[String]| {
        let selector = match args.get(key) {
            None => "",
            Some(Value::String(value)) => value.as_str(),
            _ => return false,
        };
        values.iter().any(|value| value == selector)
    };
    if matches("operation", &rule.sends) {
        return ExternalSend;
    }
    if rule.actions.is_empty() && rule.operations.is_empty() && rule.without.is_empty() {
        return fallback;
    }
    if (!rule.actions.is_empty() && !matches("action", &rule.actions))
        || (!rule.operations.is_empty() && !matches("operation", &rule.operations))
        || rule.without.iter().any(|key| {
            args.get(key)
                .is_some_and(|value| key != "refresh" || value != false)
        })
    {
        return fallback;
    }
    ReadOnly
}

fn resolve_prev_string(raw: &str, outputs: &HashMap<String, Value>) -> Result<Value> {
    let Some(rest) = raw.strip_prefix("$prev.") else {
        return Ok(Value::String(raw.to_owned()));
    };
    let mut parts = rest.split('.');
    let step_id = parts
        .next()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Invalid $prev reference: {raw}"))?;
    let mut cursor = outputs
        .get(step_id)
        .ok_or_else(|| format!("Referenced prior step output '{step_id}' not found."))?;
    for key in parts {
        cursor = match cursor {
            Value::Array(items) => key
                .parse::<usize>()
                .ok()
                .filter(|index| index.to_string() == key)
                .and_then(|index| items.get(index)),
            _ => cursor.get(key),
        }
        .ok_or_else(|| format!("Field '{key}' not found in output of step '{step_id}'."))?;
    }
    Ok(cursor.clone())
}

fn resolve_prev_refs(value: &Value, outputs: &HashMap<String, Value>) -> Result<Value> {
    match value {
        Value::String(s) => resolve_prev_string(s, outputs),
        Value::Array(items) => items
            .iter()
            .map(|item| resolve_prev_refs(item, outputs))
            .collect::<Result<Vec<_>>>()
            .map(Value::Array),
        Value::Object(map) => {
            let mut out = serde_json::Map::with_capacity(map.len());
            for (k, v) in map {
                out.insert(k.clone(), resolve_prev_refs(v, outputs)?);
            }
            Ok(Value::Object(out))
        }
        _ => Ok(value.clone()),
    }
}

pub(crate) fn run_read_only_batch<F, C>(
    steps: &[BatchStep],
    limits: BatchLimits,
    classifier: C,
    mut dispatcher: F,
) -> Result<BatchDecision>
where
    C: Fn(&str) -> ToolSafetyClass,
    F: FnMut(&str, &Value) -> Result<Value>,
{
    if steps.len() > limits.max_steps {
        return Err(format!(
            "Batch exceeds max_steps limit ({} > {}).",
            steps.len(),
            limits.max_steps
        ));
    }

    let mut seen_ids = HashSet::with_capacity(steps.len());
    for step in steps {
        let trimmed = step.id.trim();
        if trimmed.is_empty() {
            return Err("Batch step id must not be empty.".into());
        }
        if !seen_ids.insert(trimmed) {
            return Err(format!("Duplicate batch step id: {trimmed}"));
        }
    }

    for step in steps {
        let safety_class = step_safety(&step.tool, &step.args, classifier(&step.tool));
        if safety_class != ToolSafetyClass::ReadOnly {
            return Ok(BatchDecision::NeedsApproval {
                blocked_step_id: step.id.clone(),
                tool_name: step.tool.clone(),
                safety_class,
                reason: format!(
                    "Tool '{}' requires explicit approval outside read-only batch execution.",
                    step.tool
                ),
            });
        }
    }

    let mut outputs: HashMap<String, Value> = HashMap::with_capacity(steps.len());
    let mut completed = Vec::with_capacity(steps.len());
    let mut failed_step_id = None;
    let mut skipped_step_ids = Vec::new();
    let mut total_bytes = 0usize;

    for (idx, step) in steps.iter().enumerate() {
        let resolved_args = resolve_prev_refs(&step.args, &outputs)?;
        match dispatcher(&step.tool, &resolved_args) {
            Ok(output) => {
                let bytes = serde_json::to_vec(&output)
                    .map_err(|e| e.to_string())?
                    .len();
                total_bytes = total_bytes.saturating_add(bytes);
                if total_bytes > limits.max_output_bytes {
                    return Err(format!(
                        "Batch output exceeds max_output_bytes budget ({total_bytes} > {}).",
                        limits.max_output_bytes
                    ));
                }
                outputs.insert(step.id.clone(), output.clone());
                completed.push(StepOutcome {
                    step_id: step.id.clone(),
                    tool: step.tool.clone(),
                    output: Some(output),
                    bytes,
                    error: None,
                });
            }
            Err(err_msg) => {
                failed_step_id = Some(step.id.clone());
                completed.push(StepOutcome {
                    step_id: step.id.clone(),
                    tool: step.tool.clone(),
                    output: None,
                    bytes: 0,
                    error: Some(err_msg),
                });
                skipped_step_ids = steps[idx + 1..].iter().map(|s| s.id.clone()).collect();
                break;
            }
        }
    }

    Ok(BatchDecision::Executed(BatchReceipt {
        completed,
        failed_step_id,
        skipped_step_ids,
        total_bytes,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn codemode_batch_executes_read_only_steps_with_prev_output_chaining() {
        let steps = vec![
            BatchStep {
                id: "step1".into(),
                tool: "memory_list".into(),
                args: json!({ "query": "deploy" }),
            },
            BatchStep {
                id: "step2".into(),
                tool: "today_overview".into(),
                args: json!({}),
            },
            BatchStep {
                id: "step3".into(),
                tool: "file_read".into(),
                args: json!({ "targetId": "$prev.step1.id", "summaryOnly": true }),
            },
        ];

        let mut seen = Vec::new();
        let decision = run_read_only_batch(
            &steps,
            BatchLimits::default(),
            classify_tool_safety,
            |tool, args| {
                seen.push((tool.to_string(), args.clone()));
                match tool {
                    "memory_list" => Ok(json!({ "id": "mem_42", "title": "Deploy guide" })),
                    "today_overview" => Ok(json!({ "openThreads": 2 })),
                    "file_read" => Ok(json!({
                        "readFor": args.get("targetId").cloned().unwrap_or(Value::Null),
                        "ok": true
                    })),
                    _ => Err("unexpected tool".into()),
                }
            },
        )
        .unwrap();

        assert_eq!(seen.len(), 3);
        assert_eq!(seen[2].1["targetId"], json!("mem_42"));
        match decision {
            BatchDecision::Executed(receipt) => {
                assert_eq!(receipt.completed.len(), 3);
                assert!(receipt.failed_step_id.is_none());
                assert!(receipt.skipped_step_ids.is_empty());
                assert!(receipt.total_bytes > 0);
            }
            BatchDecision::NeedsApproval { .. } => panic!("expected Executed"),
        }
    }

    #[test]
    fn codemode_batch_blocks_write_external_and_wait_tools_per_guardrail_2() {
        for (tool, expected_class) in [
            ("file_write", ToolSafetyClass::Write),
            ("inbox_reply", ToolSafetyClass::ExternalSend),
            ("wait_for", ToolSafetyClass::Wait),
            ("bot_propose", ToolSafetyClass::ApprovalRequired),
        ] {
            let steps = vec![
                BatchStep {
                    id: "s1".into(),
                    tool: "memory_list".into(),
                    args: json!({ "query": "ok" }),
                },
                BatchStep {
                    id: "s2".into(),
                    tool: tool.into(),
                    args: json!({ "x": 1 }),
                },
            ];
            let mut called = Vec::new();
            let decision = run_read_only_batch(
                &steps,
                BatchLimits::default(),
                classify_tool_safety,
                |name, _| {
                    called.push(name.to_string());
                    Ok(json!({ "ok": true }))
                },
            )
            .unwrap();

            assert!(called.is_empty());
            match decision {
                BatchDecision::NeedsApproval {
                    blocked_step_id,
                    tool_name,
                    safety_class,
                    reason,
                } => {
                    assert_eq!(blocked_step_id, "s2");
                    assert_eq!(tool_name, tool);
                    assert_eq!(safety_class, expected_class);
                    assert!(!reason.is_empty());
                }
                BatchDecision::Executed(_) => panic!("expected NeedsApproval for {tool}"),
            }
        }
    }

    #[test]
    fn codemode_batch_enforces_max_steps_and_output_byte_budget() {
        let too_many: Vec<BatchStep> = (0..13)
            .map(|i| BatchStep {
                id: format!("s{i}"),
                tool: "today_overview".into(),
                args: json!({}),
            })
            .collect();
        assert!(run_read_only_batch(
            &too_many,
            BatchLimits::default(),
            classify_tool_safety,
            |_, _| Ok(json!({})),
        )
        .is_err());

        let big_steps = vec![
            BatchStep {
                id: "s1".into(),
                tool: "file_read".into(),
                args: json!({}),
            },
            BatchStep {
                id: "s2".into(),
                tool: "file_read".into(),
                args: json!({}),
            },
        ];
        assert!(run_read_only_batch(
            &big_steps,
            BatchLimits {
                max_steps: 12,
                max_output_bytes: 32,
            },
            classify_tool_safety,
            |_, _| Ok(json!({ "payload": "x".repeat(64) })),
        )
        .is_err());
    }

    #[test]
    fn codemode_batch_stops_on_step_error_without_running_dependent_steps() {
        let steps = vec![
            BatchStep {
                id: "step1".into(),
                tool: "memory_list".into(),
                args: json!({}),
            },
            BatchStep {
                id: "step2".into(),
                tool: "today_overview".into(),
                args: json!({}),
            },
            BatchStep {
                id: "step3".into(),
                tool: "file_read".into(),
                args: json!({}),
            },
        ];
        let mut called = Vec::new();
        let decision = run_read_only_batch(
            &steps,
            BatchLimits::default(),
            classify_tool_safety,
            |tool, _| {
                called.push(tool.to_string());
                if tool == "today_overview" {
                    Err("disk read error".into())
                } else {
                    Ok(json!({ "ok": true }))
                }
            },
        )
        .unwrap();

        assert_eq!(called, vec!["memory_list", "today_overview"]);
        match decision {
            BatchDecision::Executed(receipt) => {
                assert_eq!(receipt.completed.len(), 2);
                assert_eq!(receipt.failed_step_id.as_deref(), Some("step2"));
                assert_eq!(
                    receipt.completed[1].error.as_deref(),
                    Some("disk read error")
                );
                assert_eq!(receipt.skipped_step_ids, vec!["step3"]);
            }
            BatchDecision::NeedsApproval { .. } => panic!("expected Executed with failure receipt"),
        }
    }

    #[test]
    fn live_tool_classes_are_conservative_without_step_arguments() {
        use ToolSafetyClass::*;
        for name in [
            "sessions",
            "conversation_history",
            "session_messages",
            "journal_list",
            "routines",
            "briefing",
            "background_tasks",
            "flows",
            "script_list",
            "notices",
            "ticket",
            "generation_status",
            "system_status",
        ] {
            assert_eq!(classify_tool_safety(name), ReadOnly, "{name}");
        }
        for name in [
            "codemode_batch",
            "wait",
            "wait_for",
            "generate",
            "flow_propose",
            "bot_run",
            "bot_plan",
            "session_manage",
            "terminal",
            "git",
            "open_panel",
        ] {
            assert_ne!(classify_tool_safety(name), ReadOnly, "{name}");
        }
        assert_eq!(classify_tool_safety("send_session"), ExternalSend);
        assert_eq!(classify_tool_safety("journal_save"), Write);
    }

    #[test]
    fn declared_batch_rules_allow_only_reviewed_selectors_and_no_refresh() {
        use ToolSafetyClass::*;
        assert_eq!(step_safety("memory_save", &json!({}), ReadOnly), Write);
        let check = |name: &str, args: Value| step_safety(name, &args, classify_tool_safety(name));
        for tool in crate::workspace::tools::declared().unwrap() {
            let name = &tool.name;
            if tool.mutating {
                assert_ne!(classify_tool_safety(name), ReadOnly, "{name}");
            }
            for action in &tool.batch.actions {
                assert!(
                    !tool.mutating || tool.read_only_actions.contains(action),
                    "{name}"
                );
                assert_eq!(check(name, json!({"action":action})), ReadOnly, "{name}");
            }
            for operation in &tool.batch.operations {
                assert_eq!(
                    check(name, json!({"operation":operation})),
                    ReadOnly,
                    "{name}"
                );
            }
            for operation in &tool.batch.sends {
                assert_eq!(
                    check(name, json!({"operation":operation})),
                    ExternalSend,
                    "{name}"
                );
            }
            for key in &tool.batch.without {
                assert_ne!(
                    check(name, json!({(key):"$prev.s.field"})),
                    ReadOnly,
                    "{name}"
                );
            }
            for action in &tool.read_only_actions {
                if !tool.batch.actions.contains(action) {
                    assert_ne!(check(name, json!({"action":action})), ReadOnly, "{name}");
                }
            }
        }
        for name in ["usage", "deployments"] {
            assert_eq!(
                check(name, json!({"action":"limits","refresh":false})),
                ReadOnly
            );
            for refresh in [json!(true), json!("$prev.s.field")] {
                assert_ne!(
                    check(name, json!({"action":"limits","refresh":refresh})),
                    ReadOnly
                );
            }
        }
    }
}
