use super::{field, model, Query, Result, Rpc};
use model::sync;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::Mutex,
};

fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}
#[derive(Clone, Default)]
struct Feed {
    cursor: Value,
    ids: Vec<i64>,
    history: u64,
}
static FEEDS: Mutex<VecDeque<(u64, Feed)>> = Mutex::new(VecDeque::new());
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
        "autonomy":autonomy,"avatar":b["meta"]["avatar"],"watch":b["meta"]["watch"],"watchAfter":b["watchAfter"],"watchSeen":b["watchSeen"],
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
        let today = if self.space("today").is_ok() {
            projects
                .push(json!({"id":"today","name":"오늘","org":"all","path":"","assistant":true}));
            model::active_today(self.db)?
        } else {
            None
        };
        let mut approvals_by_thread: HashMap<&str, Vec<Value>> = HashMap::new();
        for decision in rows(&index["approvals"]) {
            approvals_by_thread
                .entry(field(decision, "thread")?)
                .or_default()
                .push(approval(decision));
        }
        let mut sessions = Vec::new();
        for t in rows(&index["sessions"]) {
            let in_scope = if t["spaceKind"] == "today" {
                t["projectId"] == "today" && today.as_deref() == Some(field(t, "id")?)
            } else {
                allowed(t)
            };
            if !in_scope
                || !self.visible(field(t, "projectId")?)
                || !self.visible(t["botId"].as_str().unwrap_or_default())
            {
                continue;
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
        let selected: HashSet<_> = request["details"]
            .as_object()
            .into_iter()
            .flat_map(|map| map.keys().map(String::as_str))
            .collect();
        sync::mark_details(self.db, &mut sessions, &selected)?;
        let scope = format!("mobile:{}", self.device.id);
        let prior = request["since"]
            .as_u64()
            .filter(|_| request["epoch"] == self.device.id)
            .and_then(|rev| sync::previous(rev, &scope));
        let mut details = Vec::new();
        let mut found = 0;
        for session in &sessions {
            let id = field(session, "id")?;
            if !selected.contains(id) {
                continue;
            }
            found += 1;
            let previous = prior
                .as_ref()
                .filter(|index| request["details"][id].as_u64() == Some(index.revision))
                .and_then(|index| index.sessions.get(id));
            let mark = sync::fingerprint(session);
            if previous == Some(&mark) {
                continue;
            }
            let key = |hash: u64| sync::fingerprint(&json!([scope, id, hash]));
            let history = session["historyKey"].as_u64().unwrap_or_default();
            let old = previous.and_then(|hash| {
                FEEDS
                    .lock()
                    .ok()?
                    .iter()
                    .find(|(k, f)| *k == key(*hash) && f.history == history)
                    .map(|(_, f)| f.clone())
            });
            let (patch, feed) = self.detail(id, session, old, history)?;
            details.push(patch);
            let mut cache = FEEDS.lock().map_err(|_| "Feed unavailable")?;
            let current = key(mark);
            cache.retain(|(k, _)| *k != current);
            cache.push_front((current, feed));
            cache.truncate(32);
        }
        if found != selected.len() {
            return Err("Outside device scope".into());
        }
        let mut response = json!({"projects":projects,"sessions":sessions,"bots":bots});
        if self.shares_all()? {
            response["suggestionKey"] = sync::suggestion_key(self.db)?;
        }
        let (next, order) = sync::delta(&mut response, prior.as_deref(), &scope)?;
        if let Some(fields) = response.as_object_mut() {
            fields.remove("suggestionKey");
        }
        response["epoch"] = json!(self.device.id);
        response["revision"] = json!(next.revision);
        response["reset"] = json!(prior.is_none());
        response["details"] = json!(details);
        if let Some(ids) = order {
            response["orderKey"] = json!(sync::fingerprint(&ids).to_string());
            response["order"] = ids;
        }
        if prior.is_none() {
            response["suggestions"] = json!([]);
        }
        if response.get("bots").is_some() {
            response["botsRevision"] = json!(next.bots);
        }
        Ok(response)
    }
    fn detail(
        &self,
        id: &str,
        s: &Value,
        old: Option<Feed>,
        history: u64,
    ) -> Result<(Value, Feed)> {
        let mut metadata = s.clone();
        let reset = old.is_none();
        let mut feed = old.unwrap_or_default();
        feed.history = history;
        let mut pages = Vec::new();
        let mut before = None;
        loop {
            let cursor = if reset {
                None
            } else {
                Some(super::parse(feed.cursor.clone())?)
            };
            let mut page =
                model::feed::page(self.db, id, cursor, before, feed.ids.first().copied())?;
            if pages.is_empty() || !reset {
                feed.cursor = page["cursor"].take();
            }
            if pages.is_empty() && !page["context"].is_null() {
                let c = &page["context"];
                metadata["usage"] = json!({"context":{"usedTokens":c["used"],"windowTokens":c["window"]},"cache_read_input_tokens":c["cached"],"input_tokens":c["input"]});
            }
            if reset {
                before = page["messages"][0]["id"].as_i64();
            }
            let more = page["more"] == true;
            pages.push(page["messages"].take());
            if !more || (reset && before.is_none()) {
                break;
            }
        }
        if reset {
            pages.reverse();
        }
        let mut messages = Vec::new();
        for m in pages.iter().flat_map(rows) {
            let mid = m["id"].as_i64().ok_or("Invalid message")?;
            let index = match feed.ids.binary_search(&mid) {
                Ok(index) => index,
                Err(index) => {
                    feed.ids.push(mid);
                    index
                }
            };
            let message = json!({"id":mid.to_string(),"role":m["role"],"text":m["text"],"request":m["request"],"attachments":m["attachments"]});
            messages.push(json!({"index":index,"message":message}));
        }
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
        Ok((
            json!({"id":id,"reset":reset,"metadata":metadata,"messageCount":feed.ids.len(),"messages":messages}),
            feed,
        ))
    }
}
