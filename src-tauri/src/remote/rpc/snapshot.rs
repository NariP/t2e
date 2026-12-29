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
    decisions: u64,
}
static FEEDS: Mutex<VecDeque<(u64, Feed)>> = Mutex::new(VecDeque::new());
fn task_owners(threads: &[Value]) -> HashMap<&str, &str> {
    let mut owners = HashMap::new();
    let mut children: HashMap<&str, Vec<&Value>> = HashMap::new();
    let mut queue = VecDeque::new();
    for row in threads {
        if row["spaceKind"] == "bot" {
            continue;
        }
        if let Some(parent) = row["taskParent"].as_str() {
            children.entry(parent).or_default().push(row);
        }
        if let (Some(id), Some(bot)) = (row["id"].as_str(), row["botId"].as_str()) {
            owners.insert(id, bot);
            queue.push_back((row, id, bot, 0));
        }
    }
    while let Some((row, id, bot, depth)) = queue.pop_front() {
        if row["archived"] == true || depth >= 6 {
            continue;
        }
        for child in children.remove(id).unwrap_or_default() {
            let Some(key) = child["id"].as_str() else {
                continue;
            };
            if child["org"] == row["org"] && !owners.contains_key(key) {
                owners.insert(key, bot);
                queue.push_back((child, key, bot, depth + 1));
            }
        }
    }
    owners
}
fn summary(t: &Value, approvals: Vec<Value>, owner: Option<&str>) -> Value {
    let (kind, bot) = if t["spaceKind"] == "bot" {
        ("bot-chat", t["projectId"].as_str())
    } else if owner.is_some() {
        ("bot-task", owner)
    } else {
        ("", None)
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
        "kind":kind,"status":status,"runId":t["runId"],"runModel":t["runModel"],"loginCodeStatus":t["loginCodeStatus"],"updatedAt":t["updatedAt"].as_str().unwrap_or(""),
        "permissionMode":mode,"summaryOnly":true,"settingsHistory":[],"messages":[],"activities":[],"approvals":approvals,
        "remoteId":t["remoteId"],"reviewOnly":t["reviewOnly"],"interrupted":t["interrupted"],"context":"","usage":null,"error":null})
}

fn bot(
    b: &Value,
    order: usize,
    sessions: &[Value],
    projects: &[Value],
    task_rows: &HashMap<&str, &Value>,
) -> Value {
    let mut chats = Vec::new();
    let mut tasks = Vec::new();
    let mut info = json!({});
    for s in sessions.iter().filter(|s| s["botId"] == b["id"]) {
        if s["kind"] == "bot-chat" {
            chats.push(&s["id"]);
        } else if let Some(id) = s["id"].as_str() {
            tasks.push(id);
            let task = task_rows[id];
            info[id] = json!({"projectId":s["projectId"],"requestId":task["taskRequest"].as_str().unwrap_or(""),"createdAt":"","origin":""});
            if let Some(parent) = task["taskParent"]
                .as_str()
                .filter(|parent| task_rows.contains_key(parent))
            {
                info[id]["parent"] = json!(parent);
            }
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
        "next":rows(&b["next"]),"chain":0,"order":order,"plans":rows(&b["plans"])})
}

fn approval(d: &Value) -> Value {
    let prompt = d["prompt"].as_str().unwrap_or_default();
    if d["kind"] == "loginCode" {
        return json!({"id":d["id"],"kind":"loginCode","title":prompt,"details":"","code":d["options"]["code"]});
    }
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
    let mut item = json!({"id":d["id"],"kind":d["kind"],"title":title,"details":details.trim(),"operation":d["options"]["operation"]});
    if let Some(card) = d["options"].get("presentation") {
        item["presentation"] = card.clone();
    }
    item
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
            let name = self.language().text("Today", "오늘");
            projects.push(json!({"id":"today","name":name,"org":"all","path":"","assistant":true}));
            model::active_today(self.db)?
        } else {
            None
        };
        let mut approvals_by_thread: HashMap<&str, Vec<Value>> = HashMap::new();
        for decision in rows(&index["approvals"]) {
            let mut item = approval(decision);
            if decision["kind"] == "gitConnection" {
                let org = decision["org"].as_str().unwrap_or_default();
                let status = if !org.is_empty() && self.org(org).is_ok() {
                    crate::workspace::tools::github_connection::status(
                        &self.root,
                        org,
                        decision["options"]["repository"].as_str(),
                    )?
                } else {
                    Value::Null
                };
                let language = self.language();
                item["details"] = json!(match status["account"].as_str() {
                    Some(login) => language.fill(
                        "Connected · @{login}",
                        "연결됨 · @{login}",
                        &[("login", &login)]
                    ),
                    None if org.is_empty() => language
                        .text("Choose an organization", "조직 선택 필요")
                        .to_owned(),
                    None => language.text("Not connected", "연결 안 됨").to_owned(),
                });
            }
            approvals_by_thread
                .entry(field(decision, "thread")?)
                .or_default()
                .push(item);
        }
        let mut sessions = Vec::new();
        let mut task_rows = HashMap::new();
        let owners = task_owners(rows(&index["sessions"]));
        for t in rows(&index["sessions"]) {
            let owner = owners.get(field(t, "id")?).copied();
            let in_scope = if t["spaceKind"] == "today" {
                t["projectId"] == "today" && today.as_deref() == Some(field(t, "id")?)
            } else {
                allowed(t)
            };
            if !in_scope
                || !self.visible(field(t, "projectId")?)
                || !self.visible(owner.unwrap_or_default())
            {
                continue;
            }
            let approvals = approvals_by_thread
                .remove(field(t, "id")?)
                .unwrap_or_default();
            if owner.is_some() {
                task_rows.insert(field(t, "id")?, t);
            }
            sessions.push(summary(t, approvals, owner));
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
            .map(|(order, b)| bot(b, order, &sessions, &projects, &task_rows))
            .collect();
        if !sync {
            return Ok(json!({"projects":projects,"sessions":sessions,"bots":bots}));
        }
        let mut selected: HashSet<_> = request["details"]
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
        for session in &sessions {
            let id = field(session, "id")?;
            if !selected.remove(id) {
                continue;
            }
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
            if pages.is_empty() {
                metadata["reporting"] = page["reporting"].take();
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
            let message = json!({"id":mid.to_string(),"role":m["role"],"text":m["text"],"request":m["request"],"run":m["run"],"model":m["model"],"internal":m["internal"],"attachments":m["attachments"],"reports":m["reports"]});
            messages.push(json!({"index":index,"message":message}));
        }
        let queue = model::followups::visible(self.db, id)?;
        metadata["followUps"]=Value::Array(rows(&queue).iter().map(|q|{
            let state=match q["state"].as_str().unwrap_or_default(){"ready"=>"pending","held"=>"editing",other=>other};
            json!({"message":{"id":q["id"].to_string(),"role":"user","text":q["text"],"request":q["request"]},"state":state,"immediate":false,"error":q["error"]})
        }).collect());
        let decisions = model::query(self.db, Query::RecentDecisions { thread: id.into() })?;
        let mark = sync::fingerprint(&decisions);
        if reset || feed.decisions != mark {
            feed.decisions = mark;
            metadata["decisions"] = decisions;
        }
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
