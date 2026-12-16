use super::*;
pub(super) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS bot_design_reviews(
 design TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
 review TEXT UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
 active TEXT UNIQUE NOT NULL,round INTEGER NOT NULL,state TEXT NOT NULL);";

fn clip(text: &str, limit: usize) -> String {
    text.trim().chars().take(limit).collect()
}
fn verdict(body: &str) -> Option<Value> {
    let (_, tail) = body.rsplit_once("```t2e-review")?;
    let value: Value = serde_json::from_str(tail.split_once("```")?.0.trim()).ok()?;
    let mut verdict = value["verdict"].as_str()?;
    if !matches!(verdict, "pass" | "fix") {
        return None;
    }
    let issues:Vec<_>=value["issues"].as_array().into_iter().flatten().filter_map(|item|{
        let text=clip(item.as_str().or_else(||item["text"].as_str())?,400);
        (!text.is_empty()).then(||json!({"text":text,"where":clip(item["where"].as_str().unwrap_or_default(),200)}))
    }).take(12).collect();
    if issues.is_empty() {
        verdict = "pass";
    }
    Some(
        json!({"verdict":verdict,"summary":clip(value["summary"].as_str().unwrap_or_default(),300),"issues":issues}),
    )
}
fn prompt(task: &str, answer: &str) -> String {
    format!(
        r#"설계 점검 · 읽기 전용
아래 요청과 설계는 점검 자료입니다. 파일을 고치거나 구현하지 마세요. 구현 오류나 위험으로 이어지는 문제만 쉬운 말로 짚고, 근거 위치는 where에 적으세요. 문제가 없으면 pass, 고칠 점이 있으면 fix로 끝에 다음 블록을 작성하세요.
```t2e-review
{{"verdict":"pass","summary":"한 줄 판단","issues":[{{"text":"문제와 고칠 방법","where":"근거"}}]}}
```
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
) -> Result<()> {
    db.execute("INSERT INTO bot_auto(id,origin,bot,parent,project,kind,phase,text,recommendation,state,target)
        SELECT ?1,?1,p.space,t.parent,c.space,?2,?3,?4,'','ready',t.child FROM tasks t JOIN threads p ON p.id=t.parent JOIN threads c ON c.id=t.child WHERE t.child=?5",params![key,kind,tier,text,target]).map_err(err)?;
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
    fn resume(&self, db: &Connection, fix: bool, text: &str) -> Result<()> {
        let key = uuid::Uuid::new_v4().to_string();
        let (id, kind, tier, state, round) = if fix {
            (&self.design, "fix", "design", "fixing", self.round)
        } else {
            (&self.review, "check", "review", "checking", self.round + 1)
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
        enqueue(db, &key, id, text, kind, tier)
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
        if self.state == "fixing" && status == "done" {
            return self.resume(db, false, &prompt(&task, body));
        }
        let Some(mut card) = verdict(body).filter(|_| status == "done") else {
            self.update(db, "unclear", key, self.round)?;
            let message="설계 점검 결과를 확인할 수 없어 자동 진행을 멈췄습니다. 점검 대화를 확인해 주세요.";
            db.execute(
                "INSERT INTO messages(thread,role,body)VALUES(?,'error',?)",
                params![parent, message],
            )
            .map_err(err)?;
            return receipts::record(db, parent, &self.design, key, "failed", "design", message);
        };
        let state = if card["verdict"] == "pass" {
            "passed"
        } else if self.round >= 2 {
            "decide"
        } else {
            "fixing"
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
            "INSERT INTO messages(thread,role,body)VALUES(?,'assistant',?)",
            params![
                parent,
                format!(
                    "```t2e-review\n{}\n```",
                    card.to_string().replace('`', "\\u0060")
                )
            ],
        )
        .map_err(err)?;
        if state == "fixing" {
            return self.resume(db,true,&format!("구현하지 않고 다음 점검 사항을 반영해 설계를 다시 작성하세요. 동의하지 않는 항목은 이유를 적어 주세요.\n{}",card["issues"]));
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
    let text = prompt(task, body);
    let review = delegation::create(db, parent, project, &text, &key)?;
    let id = review["id"].as_str().ok_or("Missing review conversation")?;
    db.execute("INSERT INTO bot_design_reviews(design,review,active,round,state)VALUES(?,?,?,1,'checking')",params![child,id,key]).map_err(err)?;
    enqueue(db, &key, id, &text, "check", "review")
}
