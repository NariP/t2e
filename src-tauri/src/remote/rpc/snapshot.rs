use super::{field, model, Query, Result, Rpc};
use serde_json::{json, Value};
use std::collections::HashMap;

fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn ids(values: &[Value]) -> Vec<&Value> {
    values.iter().map(|v| &v["id"]).collect()
}
fn summary(t: &Value, approvals: Vec<Value>) -> Value {
    let (kind, bot) = if t["spaceKind"] == "bot" {
        ("bot-chat", &t["projectId"])
    } else if !t["botId"].is_null() {
        ("bot-task", &t["botId"])
    } else {
        ("", &Value::Null)
    };
    let status = match t["status"].as_str().unwrap_or("idle") {
        "ready" => "queued",
        "archived" | "done" => "completed",
        "cancelled" => "stopped",
        other => other,
    };
    let mode = match t["permission"].as_str() {
        Some("allow") => "bypass",
        Some("ask") => "ask",
        _ => "guarded",
    };
    json!({"id":t["id"],"projectId":t["projectId"],"title":t["title"],"archived":t["archived"],
        "provider":t["runner"].as_str().unwrap_or("claude"),"model":t["model"],"effort":t["effort"],"botId":bot,
        "kind":kind,"status":status,"runId":t["runId"],"updatedAt":t["updatedAt"].as_str().unwrap_or(""),
        "permissionMode":mode,"summaryOnly":true,"settingsHistory":[],"messages":[],"activities":[],"approvals":approvals,
        "remoteId":t["remoteId"],"reviewOnly":t["reviewOnly"],"context":"","usage":null,"error":null})
}

fn bot(b: &Value, order: usize, sessions: &[Value], projects: &[Value]) -> Value {
    let mut chats = Vec::new();
    let mut tasks = Vec::new();
    let mut info = json!({});
    for s in sessions.iter().filter(|s| s["botId"] == b["id"]) {
        if s["kind"] == "bot-chat" {
            chats.push(&s["id"]);
        } else if let Some(id) = s["id"].as_str() {
            tasks.push(id);
            info[id] = json!({"projectId":s["projectId"],"requestId":s["runId"].as_str().unwrap_or(""),"createdAt":"","origin":""});
        }
    }
    let d = &b["definition"];
    let scope = if rows(&d["projects"]).is_empty() {
        json!({"kind":"orgs","orgs":[b["org"]]})
    } else {
        let allowed: Vec<_> = rows(&d["projects"])
            .iter()
            .filter(|id| {
                projects
                    .iter()
                    .any(|p| p["id"] == **id && p["org"] == b["org"])
            })
            .collect();
        json!({"kind":"projects","ids":allowed})
    };
    let status = if b["paused"] == true {
        "paused"
    } else if b["status"] == "proposed" {
        "proposed"
    } else {
        "active"
    };
    let autonomy = b["meta"]["autonomy"]
        .as_str()
        .unwrap_or(if b["autonomous"] == true {
            "auto"
        } else {
            "suggest"
        });
    json!({"id":b["id"],"key":b["id"],"name":b["name"],"org":b["org"],"projectId":b.get("projectId").unwrap_or(&b["id"]),
        "provider":b["runner"].as_str().unwrap_or("claude"),"scope":scope,"ask":rows(&b["ask"]),"memory":b["memory"],"status":status,
        "responsibility":d["duty"].as_str().unwrap_or(""),"reason":"","skills":rows(&d["skills"]),"revision":b["revision"].as_i64().unwrap_or_default(),
        "sessionIds":tasks,"chatSessionId":chats.first(),"chatHistory":chats,"taskInfo":info,
        "dailyReport":b["dailyReport"].as_object().map_or_else(||json!({"enabled":false,"time":"18:00"}),|v|json!(v)),
        "autonomy":autonomy,"avatar":b["meta"]["avatar"],"watch":b["meta"]["watch"],
        "chain":0,"order":order,"plans":rows(&b["plans"])})
}

fn approval(d: &Value) -> Value {
    let prompt = d["prompt"].as_str().unwrap_or_default();
    if d["kind"] == "question" {
        let mut questions = rows(&d["questions"]).to_vec();
        if questions.is_empty() {
            questions.push(json!({"id":d["id"],"question":prompt}));
        }
        for q in &mut questions {
            let mut options = rows(&q["options"]);
            if options.is_empty() {
                options = rows(&d["choices"]);
            }
            q["options"] = Value::Array(
                options
                    .iter()
                    .map(|v| {
                        if v.is_string() {
                            json!({"label":v})
                        } else {
                            v.clone()
                        }
                    })
                    .collect(),
            );
        }
        return json!({"id":d["id"],"kind":"question","title":prompt,"details":"","questions":questions});
    }
    let (title, details) = prompt.split_once('\n').unwrap_or((prompt, ""));
    json!({"id":d["id"],"kind":d["kind"],"title":title,"details":details.trim(),"operation":d["options"]["operation"]})
}

impl Rpc<'_> {
    pub(super) fn snapshot(&self, sync: bool, request: &Value) -> Result<Value> {
        let index = model::query(self.db, Query::RendererIndex)?;
        let allowed = |v: &Value| v["org"].as_str().is_some_and(|id| self.org(id).is_ok());
        let mut projects: Vec<_> = rows(&index["projects"])
            .iter()
            .filter(|p| allowed(p))
            .cloned()
            .collect();
        let mut approvals_by_thread: HashMap<&str, Vec<Value>> = HashMap::new();
        for decision in rows(&index["approvals"]) {
            approvals_by_thread
                .entry(field(decision, "thread")?)
                .or_default()
                .push(approval(decision));
        }
        let mut sessions = Vec::new();
        for t in rows(&index["sessions"]) {
            if !allowed(t)
                || !self.visible(field(t, "projectId")?)
                || !self.visible(t["botId"].as_str().unwrap_or_default())
            {
                continue;
            }
            if t["spaceKind"] == "today" && !projects.iter().any(|p| p["id"] == t["projectId"]) {
                projects.push(json!({"id":t["projectId"],"name":"오늘","org":t["org"],"path":"","assistant":true}));
            }
            let approvals = approvals_by_thread
                .remove(field(t, "id")?)
                .unwrap_or_default();
            sessions.push(summary(t, approvals));
        }
        let bots: Vec<_> = rows(&index["bots"])
            .iter()
            .filter(|b| {
                allowed(b)
                    && self.visible(b["id"].as_str().unwrap_or_default())
                    && b["projectId"]
                        .as_str()
                        .is_none_or(|id| self.space(id).is_ok())
            })
            .enumerate()
            .map(|(order, b)| bot(b, order, &sessions, &projects))
            .collect();
        if !sync {
            return Ok(json!({"projects":projects,"sessions":sessions,"bots":bots}));
        }
        let by_id: HashMap<_, _> = sessions
            .iter()
            .filter_map(|s| Some((s["id"].as_str()?, s)))
            .collect();
        let mut details = Vec::new();
        for id in request["details"]
            .as_object()
            .into_iter()
            .flat_map(|map| map.keys())
        {
            let s = by_id.get(id.as_str()).ok_or("Outside device scope")?;
            details.push(self.detail(id, s)?);
        }
        let revision = chrono::Utc::now().timestamp_millis();
        Ok(
            json!({"epoch":self.device.id,"revision":revision,"reset":true,"memoryRevision":revision,
            "botsRevision":revision,"projects":projects,"sessions":sessions,"bots":bots,"suggestions":[],
            "order":{"projects":ids(&projects),"sessions":ids(&sessions)},"details":details}),
        )
    }
    fn detail(&self, id: &str, s: &Value) -> Result<Value> {
        let mut metadata = s.clone();
        let mut pages = Vec::new();
        let mut before = None;
        loop {
            let mut page = model::feed::page(self.db, id, None, before, None)?;
            if before.is_none() && !page["context"].is_null() {
                let c = &page["context"];
                metadata["usage"] = json!({"context":{"usedTokens":c["used"],"windowTokens":c["window"]},"cache_read_input_tokens":c["cached"],"input_tokens":c["input"]});
            }
            before = page["messages"][0]["id"].as_i64();
            let more = page["more"] == true;
            pages.push(page["messages"].take());
            if !more || before.is_none() {
                break;
            }
        }
        let messages:Vec<_>=pages.iter().rev().flat_map(rows).enumerate().map(|(index,m)|{
            let message=json!({"id":m["id"].to_string(),"role":m["role"],"text":m["text"],"request":m["request"],"attachments":m["attachments"]});
            json!({"index":index,"message":message})
        }).collect();
        let queue = model::followups::list(self.db, id)?;
        metadata["followUps"]=Value::Array(rows(&queue).iter().map(|q|{
            let state=match q["state"].as_str().unwrap_or_default(){"ready"=>"pending","held"=>"editing",other=>other};
            json!({"message":{"id":q["id"].to_string(),"role":"user","text":q["text"],"request":q["request"]},"state":state,"immediate":false,"error":q["error"]})
        }).collect());
        let activities = model::query(self.db, Query::Activities { id: id.into() })?;
        metadata["activities"] = Value::Array(
            rows(&activities)
                .iter()
                .map(|a| json!({"text":a["text"],"detail":a["detail"]}))
                .collect(),
        );
        Ok(
            json!({"id":id,"reset":true,"metadata":metadata,"messageCount":messages.len(),"messages":messages}),
        )
    }
}
