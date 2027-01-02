use super::Host;
use crate::workspace::model::database;
use serde_json::{json, Value};
use std::path::Path;
pub(super) struct McpCaller {
    pub device_id: String,
    pub orgs: Vec<String>,
    pub writable: bool,
    pub approval: Option<ApprovalReceipt>,
}
pub(super) use super::poppy::ApprovalReceipt;
pub(super) enum McpOutcome {
    Json(Value),
    Accepted,
    Forbidden(String),
    ApprovalRequired {
        operation_id: String,
        revision: String,
        summary: String,
    },
}
use super::{rpc, store};
use crate::{
    profile::ProfileRoot,
    workspace::model::{self, decisions},
};
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
};
use rusqlite::{params, Connection, OptionalExtension};
use McpOutcome::*;
type Result<T> = std::result::Result<T, McpOutcome>;
fn denied() -> McpOutcome {
    Forbidden("Outside device scope".into())
}
impl From<rusqlite::Error> for McpOutcome {
    fn from(_: rusqlite::Error) -> Self {
        denied()
    }
}
impl From<String> for McpOutcome {
    fn from(_: String) -> Self {
        denied()
    }
}
pub(super) fn route_response(outcome: McpOutcome) -> Response {
    match outcome {
        Json(v) => axum::Json(v).into_response(),
        Accepted => StatusCode::ACCEPTED.into_response(),
        Forbidden(e) => (StatusCode::FORBIDDEN, axum::Json(json!({"error":e}))).into_response(),
        ApprovalRequired {
            operation_id,
            revision,
            summary,
        } => (
            StatusCode::FORBIDDEN,
            axum::Json(super::poppy::approval_challenge(
                &operation_id,
                &revision,
                &summary,
            )),
        )
            .into_response(),
    }
}
fn tool(name: &str, read: bool, fields: &str) -> Value {
    let mut props = json!({});
    let mut required = vec![];
    for spec in fields.split_whitespace() {
        let (key, kind) = spec.split_once(':').unwrap_or((spec, "string"));
        if !key.ends_with('?') {
            required.push(key)
        }
        let key = key.trim_end_matches('?');
        props[key] = match kind {
            "limit" => json!({"type":"integer","minimum":1,"maximum":50}),
            "integer" => json!({"type":"integer","minimum":1}),
            "boolean" => json!({"type":"boolean"}),
            _ => json!({"type":"string","minLength":1}),
        };
    }
    json!({"name":name,"annotations":{"readOnlyHint":read},"inputSchema":{"type":"object","properties":props,"required":required,"additionalProperties":false}})
}
fn tools() -> Vec<Value> {
    vec![
        tool("projects_list", true, ""),
        tool("conversations_list", true, "projectId? limit?:limit"),
        tool("conversation_read", true, "sessionId limit?:limit"),
        tool("bots_list", true, ""),
        tool("bot_log_read", true, "spaceId limit?:limit query?"),
        tool("today_overview", true, ""),
        tool("notices_list", true, "org unreadOnly?:boolean limit?:limit"),
        tool("bot_send", false, "spaceId prompt requestId projectId?"),
        tool(
            "project_send",
            false,
            "projectId prompt requestId sessionId? provider? model?",
        ),
        tool(
            "todo_save",
            false,
            "org title body? day? projectId? id?:integer done?:boolean",
        ),
        tool(
            "approval_decide",
            false,
            "sessionId operationId allow:boolean answer?",
        ),
    ]
}
fn valid(schema: &Value, a: &Value) -> bool {
    schema["required"]
        .as_array()
        .unwrap()
        .iter()
        .all(|k| a.get(k.as_str().unwrap()).is_some())
        && a.as_object().is_some_and(|map| {
            map.iter().all(|(k, v)| {
                let spec = &schema["properties"][k];
                match spec["type"].as_str() {
                    Some("integer") => v.as_i64().is_some_and(|n| {
                        n > 0 && n <= spec["maximum"].as_i64().unwrap_or(i64::MAX)
                    }),
                    Some("boolean") => v.is_boolean(),
                    Some("string") => v.as_str().is_some_and(|s| !s.trim().is_empty()),
                    _ => false,
                }
            })
        })
}
pub(super) fn handle(root: &Path, host: &Host, caller: &McpCaller, payload: &Value) -> McpOutcome {
    let id = &payload["id"];
    let error = |code: i32, message: &str| {
        Json(json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}))
    };
    if payload["jsonrpc"] != "2.0" || !payload["method"].is_string() {
        return error(-32600, "Invalid Request");
    }
    let result = match payload["method"].as_str().unwrap() {
        "initialize" => {
            json!({"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"t2e-external","version":"1.0.0"}})
        }
        "notifications/initialized" => return Accepted,
        "ping" => json!({}),
        "tools/list" => json!({"tools":tools()}),
        "tools/call" => {
            let p = &payload["params"];
            let Some(tool) = tools().into_iter().find(|t| t["name"] == p["name"]) else {
                return error(-32602, "Unknown tool");
            };
            if !caller.writable && tool["annotations"]["readOnlyHint"] == false {
                return Forbidden("Read-only device".into());
            }
            let empty = json!({});
            let a = p.get("arguments").unwrap_or(&empty);
            if !valid(&tool["inputSchema"], a) {
                return error(-32602, "Invalid params");
            }
            match execute(root, host, caller, p["name"].as_str().unwrap(), a) {
                Ok(v) => {
                    json!({"content":[{"type":"text","text":v.to_string()}],"structuredContent":v})
                }
                Err(o) => return o,
            }
        }
        _ => return error(-32601, "Method not found"),
    };
    Json(json!({"jsonrpc":"2.0","id":id,"result":result}))
}
fn rows(db: &Connection, sql: &str, args: impl rusqlite::Params) -> Result<Vec<Value>> {
    let mut q = db.prepare(sql)?;
    let values = q
        .query_map(args, |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    values
        .iter()
        .map(|s| serde_json::from_str(s).map_err(|_| denied()))
        .collect()
}
struct Scope {
    orgs: Vec<String>,
    hidden: Vec<String>,
    all: bool,
}
impl Scope {
    fn load(root: &Path, c: &McpCaller) -> Result<Self> {
        let mut orgs = vec![];
        let mut hidden = vec![];
        for org in &c.orgs {
            if !org.is_empty() {
                if let Ok(ids) = crate::today::dialogue::privacy(root, org) {
                    orgs.push(org.clone());
                    hidden.extend(ids)
                }
            }
        }
        let dir = ProfileRoot(root.into())
            .read("organizations")
            .map_err(|_| denied())?
            .unwrap_or(json!({"organizations":[{"id":"personal"}]}));
        let all = !c.orgs.is_empty()
            && dir["organizations"].as_array().is_some_and(|list| {
                !list.is_empty()
                    && list.iter().all(|v| {
                        v["id"].as_str().is_some_and(|o| {
                            orgs.iter().any(|s| s == o)
                                || crate::today::dialogue::privacy(root, o).is_err()
                        })
                    })
            });
        Ok(Self { orgs, hidden, all })
    }
    fn org(&self, org: &str) -> Result<()> {
        if self.orgs.iter().any(|o| o == org) {
            Ok(())
        } else {
            Err(denied())
        }
    }
    fn space(&self, db: &Connection, id: &str, kind: &str) -> Result<String> {
        if self.hidden.iter().any(|s| s == id) {
            return Err(denied());
        }
        let org: String = db.query_row(
            "SELECT org FROM spaces WHERE id=? AND kind=? AND connected=1",
            params![id, kind],
            |r| r.get(0),
        )?;
        if kind == "today" {
            return if self.all && id == "today" && org.is_empty() {
                Ok(org)
            } else {
                Err(denied())
            };
        }
        self.org(&org)?;
        Ok(org)
    }
    fn session(&self, db: &Connection, id: &str) -> Result<String> {
        let (space,kind):(String,String)=db.query_row("SELECT s.id,s.kind FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.id=? AND t.archived=0 AND s.kind IN ('project','bot','today')",[id],|r|Ok((r.get(0)?,r.get(1)?)))?;
        self.space(db, &space, &kind)?;
        if kind == "today" && model::active_today(db)?.as_deref() != Some(id) {
            return Err(denied());
        }
        let unsafe_parent:bool=db.query_row("WITH RECURSIVE parents(id) AS (SELECT ?1 UNION SELECT a.parent_thread_id FROM tasks a JOIN parents p ON a.child_thread_id=p.id) SELECT EXISTS(SELECT 1 FROM parents p JOIN threads t ON t.id=p.id JOIN spaces s ON s.id=t.space_id WHERE p.id<>?1 AND (s.connected=0 OR s.org NOT IN (SELECT value FROM json_each(?2)) OR s.id IN (SELECT value FROM json_each(?3))))",params![id,json!(self.orgs).to_string(),json!(self.hidden).to_string()],|r|r.get(0))?;
        if unsafe_parent {
            return Err(denied());
        }
        Ok(space)
    }
}
fn string<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn pending(db: &Connection, id: &str) -> Result<Vec<Value>> {
    let mut data=rows(db,"SELECT json_object('operationId',id,'kind',kind,'prompt',prompt,'options',options,'choices',choices,'root',root) FROM thread_decisions WHERE thread_id=? AND state='pending' ORDER BY rowid",[id])?;
    for v in &mut data {
        let revision = crate::sha256_hex(
            json!([
                id,
                v["operationId"],
                v["kind"],
                v["prompt"],
                v["options"],
                v["choices"],
                v["root"]
            ])
            .to_string(),
        );
        for key in ["options", "choices", "root"] {
            v.as_object_mut().unwrap().remove(key);
        }
        v["revision"] = json!(revision);
    }
    Ok(data)
}
fn execute(root: &Path, host: &Host, c: &McpCaller, name: &str, a: &Value) -> Result<Value> {
    if c.device_id.trim().is_empty() {
        return Err(denied());
    }
    let scope = Scope::load(root, c)?;
    let mut db = database(root)?;
    let orgs = json!(scope.orgs).to_string();
    let hidden = json!(scope.hidden).to_string();
    let limit = a["limit"].as_i64().unwrap_or(30);
    let session = string(a, "sessionId");
    let project = string(a, "projectId");
    let bot = string(a, "spaceId");
    let org = string(a, "org");
    if !org.is_empty() {
        scope.org(org)?
    }
    if !project.is_empty() {
        scope.space(
            &db,
            project,
            if name == "conversations_list" && project == "today" {
                "today"
            } else {
                "project"
            },
        )?;
    }
    if !session.is_empty() {
        let space = scope.session(&db, session)?;
        if !project.is_empty() && project != space {
            return Err(denied());
        }
    }
    match name {
        "projects_list" => Ok(
            json!({"projects":rows(&db,"SELECT json_object('projectId',id,'name',name,'org',org) FROM spaces WHERE connected=1 AND kind='project' AND org IN (SELECT value FROM json_each(?)) AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY name,id",params![orgs,hidden])?}),
        ),
        "bots_list" => Ok(
            json!({"bots":rows(&db,"SELECT json_object('spaceId',s.id,'name',s.name,'org',s.org,'proactivity',coalesce(json_extract(x.meta,'$.autonomy'),CASE WHEN c.autonomous=1 THEN 'auto' ELSE 'suggest' END),'paused',json(iif(x.paused,'true','false')),'state',CASE WHEN x.paused THEN 'paused' WHEN EXISTS(SELECT 1 FROM threads t JOIN deliveries d ON d.thread_id=t.id WHERE t.space_id=s.id AND d.state='submitted') THEN 'running' ELSE 'idle' END) FROM spaces s LEFT JOIN bot_config c ON c.bot_id=s.id LEFT JOIN bot_renderer_settings x ON x.bot_id=s.id WHERE s.connected=1 AND s.kind='bot' AND s.org IN (SELECT value FROM json_each(?)) AND s.id NOT IN (SELECT value FROM json_each(?)) ORDER BY s.name,s.id",params![orgs,hidden])?}),
        ),
        "conversations_list" => {
            let mut list = vec![];
            let mut q=db.prepare("SELECT t.id,t.space_id,t.title FROM threads t JOIN spaces s ON s.id=t.space_id WHERE t.archived=0 AND s.connected=1 AND (?1='' OR t.space_id=?1) AND (s.org IN (SELECT value FROM json_each(?2)) OR (?3 AND s.id='today')) ORDER BY coalesce((SELECT max(id) FROM messages m WHERE m.thread_id=t.id),0) DESC,t.rowid DESC")?;
            let mut cursor = q.query(params![project, orgs, scope.all])?;
            while let Some(r) = cursor.next()? {
                let id = r.get::<_, String>(0)?;
                if scope.session(&db, &id).is_ok() {
                    list.push(json!({"sessionId":id,"spaceId":r.get::<_,String>(1)?,"title":r.get::<_,String>(2)?}));
                    if list.len() == limit as usize {
                        break;
                    }
                }
            }
            Ok(json!({"conversations":list}))
        }
        "conversation_read" => {
            let messages=rows(&db,"SELECT json_object('role',role,'text',substr(body,1,32768)) FROM (SELECT role,body,id FROM messages WHERE internal=0 AND thread_id=? ORDER BY id DESC LIMIT ?) ORDER BY id",params![session,limit])?;
            Ok(json!({"messages":messages,"pendingApprovals":pending(&db,session)?}))
        }
        "bot_log_read" => {
            let owner = scope.space(&db, bot, "bot")?;
            Ok(
                json!({"logs":rows(&db,"SELECT json_object('key',key,'title',title,'body',body,'date',date) FROM bot_log WHERE bot_id=? AND org=? AND instr(lower(title||' '||body),lower(?))>0 ORDER BY date DESC,id DESC LIMIT ?",params![bot,owner,string(a,"query"),limit])?}),
            )
        }
        "notices_list" => Ok(
            json!({"notices":rows(&db,"SELECT json_object('id',n.id,'title',n.title,'sender',n.sender,'body',n.body,'unread',json(iif(n.unread,'true','false')),'at',n.at) FROM notices n JOIN inbox_sources s ON s.id=n.inbox_source_id WHERE s.org=? AND n.archived=0 AND (?=0 OR n.unread=1) ORDER BY n.at DESC,n.id DESC LIMIT ?",params![org,a["unreadOnly"]==true,limit])?}),
        ),
        "today_overview" => {
            let todos=rows(&db,"SELECT json_object('id',j.id,'org',j.org,'title',j.title,'body',j.body,'day',j.day,'projectId',j.project_id,'done',json(iif(j.evidence='','false','true'))) FROM journal j WHERE j.kind='todo' AND j.org IN (SELECT value FROM json_each(?)) AND (j.project_id IS NULL OR EXISTS(SELECT 1 FROM spaces s WHERE s.id=j.project_id AND s.connected=1 AND s.org=j.org AND s.kind='project')) ORDER BY j.day DESC,j.id DESC LIMIT 100",[&orgs])?;
            let briefing=rows(&db,"SELECT json_object('org',s.org,'title',n.title) FROM notices n JOIN inbox_sources s ON s.id=n.inbox_source_id WHERE s.org IN (SELECT value FROM json_each(?)) AND n.unread AND NOT n.archived ORDER BY n.at DESC LIMIT 20",[orgs])?;
            Ok(json!({"todos":todos,"briefing":briefing,"unified":scope.all}))
        }
        "todo_save" => save_todo(&mut db, a),
        "approval_decide" => decide(&mut db, &scope, c, host, a),
        "project_send" => send_project(&mut db, &scope, c, host, a),
        "bot_send" => {
            let owner = scope.space(&db, bot, "bot")?;
            if bot.starts_with("proposal-")||(!project.is_empty()&&scope.space(&db,project,"project")?!=owner)||db.query_row("SELECT EXISTS(SELECT 1 FROM bot_renderer_settings WHERE bot_id=? AND paused=1)",[bot],|r|r.get::<_,bool>(0))?{return Err(denied())}
            let device = store::Device {
                id: c.device_id.clone(),
                orgs: scope.orgs,
                writable: c.writable,
            };
            let mut input = a.clone();
            input["id"] = json!(bot);
            input["requestId"] = json!(request_key(c, a));
            let req = serde_json::from_value(
                json!({"command":"bot_control","args":{"operation":"run","input":input}}),
            )
            .map_err(|_| denied())?;
            rpc::dispatch(root, &mut db, &device, host, &Default::default(), "", req)
                .map_err(Into::into)
        }
        _ => Err(denied()),
    }
}
fn save_todo(db: &mut Connection, a: &Value) -> Result<Value> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mut project = a["projectId"].as_str().map(str::to_owned);
    let mut body = string(a, "body").to_owned();
    let mut day = crate::clock::date_now(&tx).to_string();
    let mut tag = String::new();
    if let Some(id) = a["id"].as_i64() {
        let (old_project, old_body, old_day, old_tag): (Option<String>, String, String, String) =
            tx.query_row(
                "SELECT project_id,body,day,tag FROM journal WHERE id=? AND org=? AND kind='todo'",
                params![id, string(a, "org")],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?;
        if project.is_none() {
            project = old_project
        }
        if a.get("body").is_none() {
            body = old_body
        }
        day = old_day;
        tag = old_tag;
    }
    let entry=serde_json::from_value(json!({"id":a["id"],"kind":"todo","org":a["org"],"project":project,"day":a["day"].as_str().unwrap_or(&day),"tag":tag,"title":a["title"],"body":body})).map_err(|_|denied())?;
    let saved = model::journal::save(&tx, entry)?;
    if let Some(done) = a["done"].as_bool() {
        tx.execute("UPDATE journal SET evidence=CASE WHEN ? THEN coalesce(nullif(evidence,''),'completed') ELSE '' END WHERE id=? AND org=? AND kind='todo'",params![done,saved["id"].as_i64(),string(a,"org")])?;
    }
    tx.commit()?;
    Ok(saved)
}
fn decide(
    db: &mut Connection,
    scope: &Scope,
    c: &McpCaller,
    host: &Host,
    a: &Value,
) -> Result<Value> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let id = string(a, "sessionId");
    scope.session(&tx, id)?;
    let op = string(a, "operationId");
    let card = pending(&tx, id)?
        .into_iter()
        .find(|v| v["operationId"] == op)
        .ok_or_else(denied)?;
    let revision = string(&card, "revision");
    if !c.approval.as_ref().is_some_and(|r| {
        r.approver == "user"
            && r.operation_id == op
            && r.revision == revision
            && r.approved_at > 0
            && !r.input_type.is_empty()
            && r.reference.as_deref().is_none_or(|v| v.len() <= 256)
    }) {
        return Err(ApprovalRequired {
            operation_id: op.into(),
            revision: revision.into(),
            summary: string(&card, "prompt").into(),
        });
    }
    if op.starts_with("login-code:") || op.starts_with("git-connect:") {
        return Err(denied());
    }
    let answer = if a["allow"] == false {
        "deny"
    } else if card["kind"] == "approval" {
        "approve"
    } else {
        a["answer"].as_str().ok_or_else(denied)?
    };
    let result = match decisions::answer_in_tx(&tx, id, op, answer)? {
        decisions::Resolution::Done(v) => v,
        decisions::Resolution::Expired(e) => {
            tx.commit()?;
            return Err(Forbidden(e));
        }
    };
    let ready:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM thread_decisions d JOIN followups f ON d.resume=f.request AND d.thread_id=f.thread_id WHERE d.thread_id=? AND d.id=? AND d.state='answered' AND f.state='ready')",params![id,op],|r|r.get(0))?;
    tx.commit()?;
    if ready {
        (host.resume)(id.into())
    }
    Ok(result)
}
fn request_key(c: &McpCaller, a: &Value) -> String {
    format!(
        "mcp-{}",
        crate::sha256_hex(json!([c.device_id, a["requestId"]]).to_string())
    )
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProjectSend {
    project_id: String,
    prompt: String,
    request_id: String,
    session_id: Option<String>,
    provider: Option<crate::onboarding::RunnerId>,
    model: Option<String>,
}
fn send_project(
    db: &mut Connection,
    scope: &Scope,
    c: &McpCaller,
    host: &Host,
    a: &Value,
) -> Result<Value> {
    let input: ProjectSend = serde_json::from_value(a.clone()).map_err(|_| denied())?;
    let prior_options: Option<String> = db
        .query_row(
            "SELECT settings FROM thread_run_settings WHERE thread_id=?",
            [input.session_id.as_deref()],
            |r| r.get(0),
        )
        .optional()?;
    let last: Value = prior_options
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or(Value::Null);
    let runner = input
        .provider
        .map(|p| p.name())
        .unwrap_or_else(|| last["runner"].as_str().unwrap_or("claude"));
    let options:crate::workspace::Options=serde_json::from_value(json!({"runner":runner,"model":input.model.as_deref().unwrap_or_else(||if last["runner"]==runner{string(&last,"model")}else{""}),"effort":null})).map_err(|_|denied())?;
    let request = request_key(c, a);
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    scope.space(&tx, &input.project_id, "project")?;
    let prior: Option<(String, String)> = tx
        .query_row(
            "SELECT thread_id,body FROM renderer_queue_submissions WHERE request=?",
            [&request],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let body =
        json!({"text":input.prompt,"options":options,"new":input.session_id.is_none()}).to_string();
    let id = if let Some((id, old)) = prior {
        if old != body
            || input.session_id.as_ref().is_some_and(|s| s != &id)
            || scope.session(&tx, &id)? != input.project_id
        {
            return Err(denied());
        }
        return Ok(json!({"sessionId":id,"requestId":input.request_id}));
    } else if let Some(id) = input.session_id {
        if scope.session(&tx, &id)? != input.project_id {
            return Err(denied());
        }
        id
    } else {
        let id = model::new_thread(
            &tx,
            &input.project_id,
            &input.prompt.trim().chars().take(80).collect::<String>(),
        )?;
        tx.execute(
            "INSERT INTO permissions(thread_id,mode) VALUES(?,'risky')",
            [&id],
        )?;
        id
    };
    let saved = model::followups::add(&tx, &id, &input.prompt, options)?;
    tx.execute(
        "INSERT INTO renderer_queue_submissions(request,thread_id,body,row_id) VALUES(?,?,?,?)",
        params![request, id, body, saved["id"].as_i64()],
    )?;
    tx.commit()?;
    (host.resume)(id.clone());
    Ok(json!({"sessionId":id,"requestId":input.request_id}))
}
#[cfg(test)]
#[path = "mcp_tests.rs"]
mod tests;
