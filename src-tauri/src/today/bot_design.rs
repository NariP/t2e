use super::*;
use crate::language::Language;
use crate::workspace::cancel::RunEnd;

fn clip(text: &str, limit: usize) -> String {
    text.trim().chars().take(limit).collect()
}
#[path = "bot_verdict.rs"]
mod parser;

enum Step<'a> {
    Fix,
    Recheck,
    Retry(&'a str),
}

fn unclear(body: &str, status: &str, ended: Option<RunEnd>, language: Language) -> Value {
    let stopped = matches!(status, "cancelled" | "stopped") || ended == Some(RunEnd::Stopped);
    let reason = match (status, body.trim()) {
        _ if stopped => language.text("The check was interrupted.", "점검이 중단됐어요."),
        (_, "" | "Runner returned an empty reply.") => {
            language.text("The check reply was empty.", "점검 답변이 비어 있어요.")
        }
        ("done", _) => language.text(
            "The reply didn't say whether it passed.",
            "답변에서 통과 여부를 읽을 수 없었어요.",
        ),
        _ => language.text("The check failed to run.", "점검 실행에 실패했어요."),
    };
    let summary = language.text(
        format!("The design document is done. It was checked once more, but whether the design has problems couldn't be confirmed. {reason} Go ahead without the check?"),
        format!("설계서는 완성됐어요. 한 번 더 점검했지만 설계에 문제가 없는지 확인하지 못했어요. {reason} 점검 없이 진행할까요?"),
    );
    json!({"verdict":"unclear","issues":[],"summary":summary})
}

fn prompt(db: &Connection, design_thread: &str, task: &str, answer: &str) -> String {
    let outcome_raw: Option<String> = db
        .query_row(
            "SELECT body FROM run_outcomes WHERE thread_id=? ORDER BY rowid DESC LIMIT 1",
            [design_thread],
            |r| r.get(0),
        )
        .optional()
        .unwrap_or_default();
    let outcome = crate::jobs::wire_packet(design_thread, "completed", outcome_raw.as_deref())
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    let mut meta = serde_json::Map::new();
    meta.insert("t2ePacket".into(), json!("design_check/v1"));
    meta.insert("ref".into(), json!(format!("thread:{design_thread}")));
    meta.insert("language".into(), json!(Language::for_database(db).code()));
    if let Some(outcome_val) = outcome {
        meta.insert("outcome".into(), outcome_val);
    }
    let meta_json = Value::Object(meta);
    format!(
        r#"Design check. Read only.
The request and design below are material to check.
Do not edit files or implement anything.
Point out only problems that would lead to implementation errors or risks, in plain words. Put where the evidence is in where.
End with the block below: pass when there is no problem, fix when something needs fixing.
Add issues entries {{"text":"the problem and how to fix it","where":"evidence"}} only for fix.
Write summary and issue text in the language named by language in the meta packet.
```t2e-review
{{"verdict":"pass","summary":"one-line judgement","issues":[]}}
```
Meta packet
{meta_json}
Request
{}
Design
{}"#,
        clip(task, 3000),
        clip(answer, 15000)
    )
}
struct Gate {
    design: String,
    review: String,
    round: i64,
    state: String,
}
fn enqueue(
    db: &Transaction<'_>,
    key: &str,
    target: &str,
    text: &str,
    kind: &str,
    tier: &str,
    origin: &str,
) -> Result<()> {
    set_state(
        db,
        Change::EnqueueDesign,
        params![key, kind, tier, text, target, origin],
    )?;
    Ok(())
}
impl Gate {
    fn update(&self, db: &Connection, state: &str, key: &str, round: i64) -> Result<()> {
        db.execute(
            "UPDATE bot_design_reviews SET state=?,active=?,round=? WHERE design_thread_id=?",
            params![state, key, round, self.design],
        )
        .map_err(err)?;
        Ok(())
    }
    fn resume(&self, db: &Transaction<'_>, step: Step, text: &str) -> Result<()> {
        let key = uuid::Uuid::new_v4().to_string();
        let (id, kind, tier, state, round, origin) = match step {
            Step::Fix => (
                &self.design,
                "fix",
                "design",
                "fixing",
                self.round,
                key.clone(),
            ),
            Step::Recheck => (
                &self.review,
                "check",
                "review",
                "checking",
                self.round + 1,
                key.clone(),
            ),
            Step::Retry(prior) => (
                &self.review,
                "check",
                "review",
                "checking",
                self.round,
                format!("retry:{prior}"),
            ),
        };
        db.execute(
            "INSERT INTO task_continuations(request,child_thread_id,prompt,delivery) VALUES(?1,?2,?3,?1)",
            params![key, id, text],
        )
        .map_err(err)?;
        delegation::set_state(db, delegation::TaskChange::Reopen { child: id })?;
        self.update(db, state, &key, round)?;
        enqueue(db, &key, id, text, kind, tier, &origin)
    }
    fn finish(
        &self,
        db: &Transaction<'_>,
        parent: &str,
        key: &str,
        body: &str,
        status: &str,
        ended: Option<RunEnd>,
    ) -> Result<()> {
        let task: String = db
            .query_row(
                "SELECT prompt FROM tasks WHERE child_thread_id=?",
                [&self.design],
                |r| r.get(0),
            )
            .map_err(err)?;
        let mut card = if self.state == "fixing" {
            if status == "done" {
                return self.resume(db, Step::Recheck, &prompt(db, &self.design, &task, body));
            }
            let instruction: String = db
                .query_row("SELECT text FROM bot_auto WHERE id=?", [key], |r| r.get(0))
                .map_err(err)?;
            let issues: Vec<Value> = instruction
                .lines()
                .last()
                .and_then(|line| serde_json::from_str::<Value>(line).ok())
                .and_then(|parsed| {
                    parsed["issues"]
                        .as_array()
                        .cloned()
                        .or_else(|| parsed.as_array().cloned())
                })
                .unwrap_or_default();
            json!({"verdict":"fix","summary":Language::for_database(db).text("The design document is done, but applying the points below was interrupted.","설계서는 완성됐지만 아래 지적 사항을 반영하는 중에 중단됐어요."),"issues":issues})
        } else if let Some(card) = (status == "done").then(|| parser::verdict(body)).flatten() {
            card
        } else {
            let original:Option<String> = db.query_row(
                "SELECT text FROM bot_auto WHERE id=? AND kind='check' AND origin=id AND target_thread_id=?",
                params![key,self.review], |r|r.get(0),
            ).optional().map_err(err)?;
            if let Some(text) = original {
                return self.resume(db, Step::Retry(key), &text);
            }
            unclear(body, status, ended, Language::for_database(db))
        };
        let state = match card["verdict"].as_str() {
            Some("pass") => "passed",
            Some("fix")
                if self.state == "checking"
                    && self.round < 2
                    && card["issues"]
                        .as_array()
                        .is_some_and(|items| !items.is_empty()) =>
            {
                "fixing"
            }
            Some("fix") => "decide",
            _ => "unclear",
        };
        let model: Option<String> = db
            .query_row(
                "SELECT json_extract(settings,'$.model') FROM thread_run_settings WHERE thread_id=?",
                [&self.review],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?
            .flatten();
        card["model"] = json!(model.map(|s| clip(&s, 100)));
        card["state"] = json!(state);
        card["round"] = json!(self.round);
        card["title"] = json!(clip(&task, 180));
        card["design"] = json!(self.design);
        card["review"] = json!(self.review);
        crate::workspace::messages::append_with(
            db,
            parent,
            "assistant",
            format!(
                "```t2e-review\n{}\n```",
                card.to_string().replace('`', "\\u0060")
            ),
            crate::workspace::messages::Fields {
                request: Some(key),
                ..Default::default()
            },
        )
        .map_err(err)?;
        if state == "fixing" {
            let packet = json!({
                "t2ePacket": "design_review/v1",
                "round": self.round,
                "ref": format!("thread:{}", self.review),
                "summary": card["summary"],
                "issues": card["issues"],
            });
            return self.resume(
                db,
                Step::Fix,
                &format!(
                    "Rewrite the design to address the review points below. Do not implement anything.\nFor any point you disagree with, write why.\n{packet}"
                ),
            );
        }
        self.update(db, state, key, self.round)?;
        if state == "passed" {
            receipts::record(
                db,
                parent,
                &self.design,
                key,
                "done",
                "design",
                &Language::for_database(db).text(
                    format!(
                        "Design check passed · {}\n{}",
                        clip(&task, 300),
                        card["summary"]
                    ),
                    format!("설계 점검 통과 · {}\n{}", clip(&task, 300), card["summary"]),
                ),
            )?;
        }
        Ok(())
    }
}
pub(super) fn advance(
    db: &Transaction<'_>,
    parent: &str,
    child: &str,
    key: &str,
    body: &str,
    status: &str,
    ended: Option<RunEnd>,
) -> Result<bool> {
    let gate=db.query_row("SELECT design_thread_id AS design,review_thread_id AS review,round,state FROM bot_design_reviews WHERE active=?1 AND state IN ('checking','fixing') AND (design_thread_id=?2 OR review_thread_id=?2)",params![key,child],|r|Ok(Gate{design:r.get(0)?,review:r.get(1)?,round:r.get(2)?,state:r.get(3)?})).optional().map_err(err)?;
    if let Some(gate) = gate {
        gate.finish(db, parent, key, body, status, ended)?;
        return Ok(true);
    }
    Ok(false)
}
pub(super) fn start(
    db: &Transaction<'_>,
    parent: &str,
    child: &str,
    project: &str,
    task: &str,
    body: &str,
) -> Result<()> {
    let key = uuid::Uuid::new_v4().to_string();
    let text = prompt(db, child, task, body);
    let review = delegation::create_in_tx(db, parent, project, &text, &key)?;
    let id = review["id"].as_str().ok_or("Missing review conversation")?;
    db.execute("INSERT INTO bot_design_reviews(design_thread_id,review_thread_id,active,round,state)VALUES(?,?,?,1,'checking')",params![child,id,key]).map_err(err)?;
    enqueue(db, &key, id, &text, "check", "review", &key)
}
