use super::{params, Connection, Request, Value};

fn short_text(value: &Value, max: usize) -> bool {
    value
        .as_str()
        .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= max)
}
fn text(value: &Value) -> bool {
    short_text(value, 1000)
}
fn valid_caveats(value: &Value) -> bool {
    if value.is_null() {
        return true;
    }
    value
        .as_array()
        .is_some_and(|items| items.len() <= 10 && items.iter().all(|v| short_text(v, 300)))
}
fn valid_counts(value: &Value) -> bool {
    if value.is_null() {
        return true;
    }
    let Some(obj) = value.as_object() else {
        return false;
    };
    if obj.keys().any(|k| {
        !matches!(
            k.as_str(),
            "found" | "included" | "excluded" | "excludedReason"
        )
    }) {
        return false;
    }
    let (Some(found), Some(included), Some(excluded)) = (
        obj.get("found").and_then(Value::as_u64),
        obj.get("included").and_then(Value::as_u64),
        obj.get("excluded").and_then(Value::as_u64),
    ) else {
        return false;
    };
    if Some(found) != included.checked_add(excluded) {
        return false;
    }
    let reason = obj.get("excludedReason").unwrap_or(&Value::Null);
    if excluded > 0 {
        short_text(reason, 300)
    } else {
        reason.is_null() || short_text(reason, 300)
    }
}
#[derive(Clone, Copy)]
pub(in crate::workspace) enum LessonStatus {
    Completed,
    Failed,
    Fallback,
    Partial,
    Incomplete,
    NeedsInput,
}

impl LessonStatus {
    #[cfg(test)]
    pub(in crate::workspace) const ALL: [Self; 6] = [
        Self::Completed,
        Self::Failed,
        Self::Fallback,
        Self::Partial,
        Self::Incomplete,
        Self::NeedsInput,
    ];

    pub(in crate::workspace) fn as_str(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Fallback => "fallback",
            Self::Partial => "partial",
            Self::Incomplete => "incomplete",
            Self::NeedsInput => "needs_input",
        }
    }

    pub(super) fn from_report(raw: &str) -> Option<Self> {
        match raw {
            "completed" => Some(Self::Completed),
            "partial" => Some(Self::Partial),
            "incomplete" => Some(Self::Incomplete),
            "needs_input" => Some(Self::NeedsInput),
            _ => None,
        }
    }

    pub(super) fn from_lesson(raw: &str) -> Option<Self> {
        match raw {
            "completed" => Some(Self::Completed),
            "failed" => Some(Self::Failed),
            "fallback" => Some(Self::Fallback),
            _ => None,
        }
    }
}

fn valid_lesson(value: &Value) -> bool {
    if value.is_null() {
        return true;
    }
    let Some(obj) = value.as_object() else {
        return false;
    };
    if obj
        .keys()
        .any(|k| !matches!(k.as_str(), "key" | "method" | "outcome" | "summary"))
    {
        return false;
    }
    let valid_outcome = obj
        .get("outcome")
        .is_none_or(|v| v.as_str().and_then(LessonStatus::from_lesson).is_some());
    short_text(obj.get("key").unwrap_or(&Value::Null), 80)
        && short_text(obj.get("method").unwrap_or(&Value::Null), 80)
        && short_text(obj.get("summary").unwrap_or(&Value::Null), 180)
        && valid_outcome
}
fn valid_items(value: &Value, required: bool) -> bool {
    if value.is_null() {
        return !required;
    }
    value.as_array().is_some_and(|items| {
        !items.is_empty()
            && items.len() <= 12
            && items.iter().all(|item| {
                let Some(obj) = item.as_object() else {
                    return false;
                };
                if obj
                    .keys()
                    .any(|k| !matches!(k.as_str(), "label" | "detail"))
                {
                    return false;
                }
                short_text(obj.get("label").unwrap_or(&Value::Null), 80)
                    && short_text(obj.get("detail").unwrap_or(&Value::Null), 400)
            })
    })
}
pub(in crate::workspace) fn valid(outcome: &Value) -> bool {
    let summarized = text(&outcome["summary"]) || outcome["status"] == "partial";
    if outcome["source"] != "agent_report" || !summarized {
        return false;
    }
    if !valid_caveats(&outcome["caveats"])
        || !valid_counts(&outcome["counts"])
        || !valid_lesson(&outcome["lesson"])
        || !(outcome["lead"].is_null() || short_text(&outcome["lead"], 220))
        || !(outcome["plan"].is_null() || short_text(&outcome["plan"], 300))
    {
        return false;
    }
    let (Some(evidence), Some(remaining)) = (
        outcome["evidence"].as_array(),
        outcome["remaining"].as_array(),
    ) else {
        return false;
    };
    if ![evidence, remaining]
        .iter()
        .all(|list| list.len() <= 20 && list.iter().all(text))
    {
        return false;
    }
    let labelled = matches!(
        outcome["evidenceKind"].as_str(),
        Some("direct" | "inferred")
    ) && text(&outcome["basis"]);
    match outcome["status"]
        .as_str()
        .and_then(LessonStatus::from_report)
    {
        Some(LessonStatus::Partial) => {
            let has_lead = short_text(&outcome["lead"], 220) || short_text(&outcome["answer"], 220);
            has_lead && valid_items(&outcome["items"], true) && !evidence.is_empty() && labelled
        }
        Some(LessonStatus::Completed) => {
            valid_items(&outcome["items"], false) && !evidence.is_empty() && remaining.is_empty()
        }
        Some(LessonStatus::Incomplete | LessonStatus::NeedsInput) => {
            valid_items(&outcome["items"], false) && !remaining.is_empty()
        }
        _ => false,
    }
}
pub fn save(db: &Connection, request: &Request, outcome: &Value) -> Result<(), String> {
    let report = if valid(outcome) {
        let mut obj = serde_json::json!({
            "source":"agent_report",
            "status":outcome["status"],
            "summary":outcome["summary"],
            "answer":outcome["answer"],
            "remaining":outcome["remaining"],
            "evidence":outcome["evidence"],
            "evidenceKind":outcome["evidenceKind"],
            "basis":outcome["basis"]
        });
        if let Some(map) = obj.as_object_mut() {
            if outcome["lead"].is_string() {
                map.insert("lead".into(), outcome["lead"].clone());
            }
            if outcome["items"].is_array() {
                map.insert("items".into(), outcome["items"].clone());
            }
            if outcome["plan"].is_string() {
                map.insert("plan".into(), outcome["plan"].clone());
            }
            if outcome["caveats"].is_array() {
                map.insert("caveats".into(), outcome["caveats"].clone());
            }
            if outcome["counts"].is_object() {
                map.insert("counts".into(), outcome["counts"].clone());
            }
            if outcome["lesson"].is_object() {
                map.insert("lesson".into(), outcome["lesson"].clone());
            }
        }
        obj
    } else {
        serde_json::json!({"status":"unverified"})
    };
    db.execute(
        "INSERT OR REPLACE INTO run_outcomes(thread_id,request,body) VALUES(?,?,?)",
        params![request.thread, request.request, report.to_string()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
pub(in crate::workspace) fn evidence_line(
    outcome: &Value,
    language: crate::language::Language,
) -> Option<String> {
    let label = match outcome["evidenceKind"].as_str()? {
        "direct" => language.text("Checked directly", "직접 확인"),
        "inferred" => language.text("Inferred", "추정"),
        _ => return None,
    };
    let basis = outcome["basis"].as_str()?;
    let base = language.fill(
        "Basis: {label} · {basis}",
        "근거: {label} · {basis}",
        &[("label", &label), ("basis", &basis)],
    );
    let caveats = outcome["caveats"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if caveats.is_empty() {
        Some(base)
    } else {
        let caveats = caveats.join("; ");
        Some(language.fill(
            "{base} · Limits of the check: {caveats}",
            "{base} · 확인 한계: {caveats}",
            &[("base", &base), ("caveats", &caveats)],
        ))
    }
}
pub fn diagnostic(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    let reason = [
        "canusetool will not be invoked",
        "permission denied",
        "unauthorized",
        "forbidden",
        "unauthenticated",
        "invalid credentials",
        "rate limit",
        "quota",
        "timeout",
        "timed out",
        "transport error",
        "connection refused",
        "connection reset",
        "econnreset",
        "econnrefused",
        "not found",
        "invalid request",
        "out of memory",
        "warning",
    ]
    .into_iter()
    .find(|known| lower.contains(known))
    .unwrap_or("runtime diagnostic");
    serde_json::json!({"reason":reason,"bytes":raw.len()}).to_string()
}
pub fn masked(raw: &str) -> String {
    let mut private = false;
    let mut result = String::new();
    for line in raw.lines() {
        let lower = line.to_ascii_lowercase();
        if lower.contains("-----begin") && lower.contains("private key") {
            private = true;
        }
        let sensitive = [
            "authorization",
            "cookie",
            "bearer ",
            "basic ",
            "password",
            "passwd",
            "secret",
            "token",
            "credential",
            "client_secret",
            "keychain",
            "signature=",
            "sessionid",
            "session_id",
            "auth=",
            "api key",
            "api_key",
            "access key",
            "private key",
            "--key ",
            "key:",
            "key\"",
            "sk_",
            "apikey",
            "api-key",
            "access_key",
            "private_key",
            "key=",
            "sk-",
            "ghp_",
            "gho_",
            "github_pat_",
            "xox",
            "aiza",
            "eyj",
            "-----begin",
        ]
        .iter()
        .filter_map(|marker| lower.find(marker))
        .min();
        if private || (lower.contains("://") && lower.contains('@')) {
            result.push_str("[REDACTED]");
        } else if let Some(at) = sensitive {
            result.push_str(&line[..at]);
            result.push_str("[REDACTED]");
        } else {
            result.push_str(line);
        }
        if lower.contains("-----end") {
            private = false;
        }
        if result.len() > 8000 {
            break;
        }
        result.push('\n');
    }
    result.trim().chars().take(2000).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::language::Language::{English, Korean};
    use crate::workspace::bridge::{Agent, RunnerId};
    use crate::workspace::model::database;
    use crate::workspace::Options;
    use serde_json::json;
    use tempfile::tempdir;

    #[test]
    fn outcome_validates_caveats_and_counts_and_keeps_exact_evidence_line_when_empty() {
        let base = json!({
            "source": "agent_report",
            "status": "completed",
            "summary": "Checked active items",
            "evidence": ["listed 9 active items"],
            "remaining": [],
            "evidenceKind": "inferred",
            "basis": "first commit author"
        });
        assert!(valid(&base));
        assert_eq!(
            evidence_line(&base, Korean).as_deref(),
            Some("근거: 추정 · first commit author")
        );
        assert_eq!(
            evidence_line(&base, English).as_deref(),
            Some("Basis: Inferred · first commit author")
        );

        let with_counts = json!({
            "source": "agent_report",
            "status": "completed",
            "summary": "Checked active items",
            "evidence": ["listed 9 of 12"],
            "remaining": [],
            "evidenceKind": "direct",
            "basis": "query result",
            "counts": {"found": 12, "included": 9, "excluded": 3, "excludedReason": "archived"},
            "caveats": ["브라우저 실화면 미검증"]
        });
        assert!(valid(&with_counts));
        assert_eq!(
            evidence_line(&with_counts, Korean).as_deref(),
            Some("근거: 직접 확인 · query result · 확인 한계: 브라우저 실화면 미검증")
        );
        assert_eq!(
            evidence_line(&with_counts, English).as_deref(),
            Some("Basis: Checked directly · query result · Limits of the check: 브라우저 실화면 미검증")
        );

        let mismatch_counts = json!({
            "source": "agent_report",
            "status": "completed",
            "summary": "Mismatch",
            "evidence": ["checked"],
            "remaining": [],
            "evidenceKind": "direct",
            "basis": "query",
            "counts": {"found": 10, "included": 9, "excluded": 3, "excludedReason": "archived"}
        });
        assert!(!valid(&mismatch_counts));

        let missing_reason = json!({
            "source": "agent_report",
            "status": "completed",
            "summary": "Missing reason",
            "evidence": ["checked"],
            "remaining": [],
            "evidenceKind": "direct",
            "basis": "query",
            "counts": {"found": 10, "included": 7, "excluded": 3}
        });
        assert!(!valid(&missing_reason));

        let dir = tempdir().unwrap();
        let db = database(dir.path()).unwrap();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org) VALUES('p1','project','Proj','org1');
             INSERT INTO threads(id,space_id,title) VALUES('t1','p1','Task 1');",
        )
        .unwrap();
        let agent = Agent {
            overlay: false,
            all_organizations: false,
            message: String::new(),
            preface: String::new(),
            memory: vec![],
            history: String::new(),
            permission: String::new(),
            org: "org1".into(),
            bot: false,
            allow: vec![],
            read_only: false,
            task: String::new(),
        };
        let options: Options =
            serde_json::from_value(json!({"runner":"claude","model":""})).unwrap();
        let req = Request {
            root: dir.path(),
            thread: "t1",
            request: "r1",
            runner: RunnerId::Claude,
            model: "",
            effort: None,
            cwd: dir.path(),
            agent: &agent,
            attachments: vec![],
            options: &options,
            notify: &|_| {},
        };
        save(&db, &req, &with_counts).unwrap();
        let body: String = db
            .query_row(
                "SELECT body FROM run_outcomes WHERE thread_id='t1' AND request='r1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let saved: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(saved["counts"]["excluded"], 3);
        assert_eq!(saved["caveats"][0], "브라우저 실화면 미검증");
    }

    #[test]
    fn partial_outcome_requires_structured_items_and_persists_lead_items_plan() {
        let prose_only = json!({
            "source": "agent_report",
            "status": "partial",
            "answer": "Unstructured paragraph without items",
            "evidence": ["checked db"],
            "remaining": [],
            "evidenceKind": "direct",
            "basis": "db query"
        });
        assert!(!valid(&prose_only));

        let empty_items = json!({
            "source": "agent_report",
            "status": "partial",
            "lead": "Short conclusion",
            "items": [],
            "evidence": ["checked db"],
            "remaining": [],
            "evidenceKind": "direct",
            "basis": "db query"
        });
        assert!(!valid(&empty_items));

        let structured = json!({
            "source": "agent_report",
            "status": "partial",
            "lead": "Short conclusion",
            "items": [
                {"label": "Cause 1", "detail": "Fixed synth waveform"},
                {"label": "Cause 2", "detail": "Only 5 camera presets"}
            ],
            "plan": "Update synth and add camera presets",
            "evidence": ["checked db"],
            "remaining": ["render v5"],
            "evidenceKind": "direct",
            "basis": "db query"
        });
        assert!(valid(&structured));

        let dir = tempdir().unwrap();
        let db = database(dir.path()).unwrap();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org) VALUES('p1','project','Proj','org1');
             INSERT INTO threads(id,space_id,title) VALUES('t1','p1','Task 1');",
        )
        .unwrap();
        let agent = Agent {
            overlay: false,
            all_organizations: false,
            message: String::new(),
            preface: String::new(),
            memory: vec![],
            history: String::new(),
            permission: String::new(),
            org: "org1".into(),
            bot: false,
            allow: vec![],
            read_only: false,
            task: String::new(),
        };
        let options: Options =
            serde_json::from_value(json!({"runner":"claude","model":""})).unwrap();
        let req = Request {
            root: dir.path(),
            thread: "t1",
            request: "r2",
            runner: RunnerId::Claude,
            model: "",
            effort: None,
            cwd: dir.path(),
            agent: &agent,
            attachments: vec![],
            options: &options,
            notify: &|_| {},
        };
        save(&db, &req, &structured).unwrap();
        let body: String = db
            .query_row(
                "SELECT body FROM run_outcomes WHERE thread_id='t1' AND request='r2'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let saved: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(saved["lead"], "Short conclusion");
        assert_eq!(saved["items"][0]["label"], "Cause 1");
        assert_eq!(saved["plan"], "Update synth and add camera presets");
    }
}
