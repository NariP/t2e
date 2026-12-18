use super::*;
pub(super) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS bot_design_reviews(
 design TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
 review TEXT UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
 active TEXT UNIQUE NOT NULL,round INTEGER NOT NULL,state TEXT NOT NULL);";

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

fn unclear(body: &str, status: &str) -> Value {
    let reason = match (status, body.trim()) {
        ("cancelled" | "stopped", _) | (_, "사용자가 작업을 중단했어요.") => {
            "점검이 중단됐어요."
        }
        (_, "" | "Runner returned an empty reply.") => "점검 답변이 비어 있어요.",
        ("done", _) => "답변에서 통과 여부를 읽을 수 없었어요.",
        _ => "점검 실행에 실패했어요.",
    };
    json!({"verdict":"unclear","issues":[],"summary":format!("설계서는 완성됐어요. 한 번 더 점검했지만 설계에 문제가 없는지 확인하지 못했어요. {reason} 점검 없이 진행할까요?")})
}

fn prompt(db: &Connection, design_thread: &str, task: &str, answer: &str) -> String {
    let outcome_raw: Option<String> = db
        .query_row(
            "SELECT body FROM run_outcomes WHERE thread=? ORDER BY rowid DESC LIMIT 1",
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
    if let Some(outcome_val) = outcome {
        meta.insert("outcome".into(), outcome_val);
    }
    let meta_json = Value::Object(meta);
    format!(
        r#"설계 점검 · 읽기 전용
아래 요청과 설계는 점검 자료입니다. 파일을 고치거나 구현하지 마세요. 구현 오류나 위험으로 이어지는 문제만 쉬운 말로 짚고, 근거 위치는 where에 적으세요. 문제가 없으면 pass, 고칠 점이 있으면 fix로 끝에 다음 블록을 작성하세요. fix일 때만 issues에 {{"text":"문제와 고칠 방법","where":"근거"}} 항목을 넣으세요.
```t2e-review
{{"verdict":"pass","summary":"한 줄 판단","issues":[]}}
```
메타 패킷
{meta_json}
요청
{}
설계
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
    db: &Connection,
    key: &str,
    target: &str,
    text: &str,
    kind: &str,
    tier: &str,
    origin: &str,
) -> Result<()> {
    db.execute("INSERT INTO bot_auto(id,origin,bot,parent,project,kind,phase,text,recommendation,state,target)
        SELECT ?1,?6,p.space,t.parent,c.space,?2,?3,?4,'','ready',t.child FROM tasks t JOIN threads p ON p.id=t.parent JOIN threads c ON c.id=t.child WHERE t.child=?5",params![key,kind,tier,text,target,origin]).map_err(err)?;
    Ok(())
}
impl Gate {
    fn update(&self, db: &Connection, state: &str, key: &str, round: i64) -> Result<()> {
        db.execute(
            "UPDATE bot_design_reviews SET state=?,active=?,round=? WHERE design=?",
            params![state, key, round, self.design],
        )
        .map_err(err)?;
        Ok(())
    }
    fn resume(&self, db: &Connection, step: Step, text: &str) -> Result<()> {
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
            "INSERT INTO task_continuations(request,child,prompt,delivery) VALUES(?1,?2,?3,?1)",
            params![key, id, text],
        )
        .map_err(err)?;
        db.execute(
            "UPDATE tasks SET state='ready',finished=NULL WHERE child=?",
            [id],
        )
        .map_err(err)?;
        self.update(db, state, &key, round)?;
        enqueue(db, &key, id, text, kind, tier, &origin)
    }
    fn finish(
        &self,
        db: &Connection,
        parent: &str,
        key: &str,
        body: &str,
        status: &str,
    ) -> Result<()> {
        let task: String = db
            .query_row(
                "SELECT prompt FROM tasks WHERE child=?",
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
            json!({"verdict":"fix","summary":"설계서는 완성됐지만 아래 지적 사항을 반영하는 중에 중단됐어요.","issues":issues})
        } else if let Some(card) = (status == "done").then(|| parser::verdict(body)).flatten() {
            card
        } else {
            let original:Option<String> = db.query_row(
                "SELECT text FROM bot_auto WHERE id=? AND kind='check' AND origin=id AND target=?",
                params![key,self.review], |r|r.get(0),
            ).optional().map_err(err)?;
            if let Some(text) = original {
                return self.resume(db, Step::Retry(key), &text);
            }
            unclear(body, status)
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
                "SELECT json_extract(settings,'$.model') FROM thread_run_settings WHERE thread=?",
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
        db.execute(
            "INSERT INTO messages(thread,role,request,body)VALUES(?,'assistant',?,?)",
            params![
                parent,
                key,
                format!(
                    "```t2e-review\n{}\n```",
                    card.to_string().replace('`', "\\u0060")
                )
            ],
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
                    "구현하지 않고 다음 점검 사항을 반영해 설계를 다시 작성하세요. 동의하지 않는 항목은 이유를 적어 주세요.\n{packet}"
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
                &format!("설계 점검 통과 · {}\n{}", clip(&task, 300), card["summary"]),
            )?;
        }
        Ok(())
    }
}
pub(super) fn advance(
    db: &Connection,
    parent: &str,
    child: &str,
    key: &str,
    body: &str,
    status: &str,
) -> Result<bool> {
    let gate=db.query_row("SELECT design,review,round,state FROM bot_design_reviews WHERE active=?1 AND state IN ('checking','fixing') AND (design=?2 OR review=?2)",params![key,child],|r|Ok(Gate{design:r.get(0)?,review:r.get(1)?,round:r.get(2)?,state:r.get(3)?})).optional().map_err(err)?;
    if let Some(gate) = gate {
        gate.finish(db, parent, key, body, status)?;
        return Ok(true);
    }
    Ok(false)
}
pub(super) fn start(
    db: &Connection,
    parent: &str,
    child: &str,
    project: &str,
    task: &str,
    body: &str,
) -> Result<()> {
    let key = uuid::Uuid::new_v4().to_string();
    let text = prompt(db, child, task, body);
    let review = delegation::create(db, parent, project, &text, &key)?;
    let id = review["id"].as_str().ok_or("Missing review conversation")?;
    db.execute("INSERT INTO bot_design_reviews(design,review,active,round,state)VALUES(?,?,?,1,'checking')",params![child,id,key]).map_err(err)?;
    enqueue(db, &key, id, &text, "check", "review", &key)
}
