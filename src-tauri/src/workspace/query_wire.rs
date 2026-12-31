use super::model::{self, feed, Query, Result};
use crate::{onboarding::RunnerId, today::bots::Definition};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct LatestReview {
    request: String,
    stage: String,
    paths: Vec<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PendingDecision {
    id: String,
    thread: String,
    org: String,
    kind: String,
    prompt: String,
    choices: Vec<String>,
    options: Value,
    questions: Vec<Value>,
    state: String,
    answer: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RecentDecision {
    id: String,
    thread: String,
    kind: String,
    state: String,
    answer: String,
    prompt: String,
    plan: bool,
    after: i64,
    presentation: Option<Value>,
    code: Option<Value>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RelayTarget {
    id: String,
    title: String,
    space: String,
    space_name: String,
    org: String,
    bot: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RelayReceipt {
    request: String,
    target: String,
    title: String,
    action: String,
    instruction: String,
    state: String,
    expired: bool,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Followup {
    id: i64,
    text: String,
    state: String,
    error: String,
    request: String,
    internal: i64,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Relation {
    request: String,
    parent: String,
    child: String,
    parent_space: String,
    child_space: String,
    parent_title: String,
    child_title: String,
    state: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BotTask {
    id: String,
    name: String,
    detail: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JournalEntry {
    id: i64,
    kind: String,
    org: String,
    project: Option<String>,
    day: String,
    tag: String,
    title: String,
    body: String,
    source: Option<i64>,
    source_ref: Option<String>,
    source_thread: Option<String>,
    source_space: Option<String>,
    source_archived: i64,
    evidence: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "WorkspaceMemory"))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Memory {
    id: i64,
    category: String,
    text: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Project {
    id: String,
    name: String,
    org: String,
    path: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BotGate {
    id: String,
    phase: String,
    text: String,
    recommendation: String,
    risk: String,
    design: bool,
    project: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct BotDailyReport {
    enabled: bool,
    time: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bot {
    id: String,
    name: String,
    org: String,
    memory: String,
    motion: bool,
    autonomous: bool,
    definition: Option<Definition>,
    revision: i64,
    meta: Value,
    paused: bool,
    daily_report: Option<BotDailyReport>,
    runner: Option<RunnerId>,
    status: String,
    line: String,
    ask: Vec<String>,
    gated: i64,
    plans: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    watch_after: Option<BTreeMap<String, i64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    watch_seen: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    next: Option<Vec<BotGate>>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BotProposal {
    id: String,
    org: String,
    project_id: String,
    name: String,
    runner: Option<RunnerId>,
    memory: String,
    status: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub enum RendererBot {
    Active(Box<Bot>),
    Proposal(BotProposal),
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RendererSession {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    feature_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    feature_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    waiting_for_feature: Option<FeatureWait>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    leftover: Option<TaskLeftover>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    settled: Option<TaskSettled>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    plan_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    plan_title: Option<String>,
    id: String,
    project_id: String,
    org: String,
    space_kind: String,
    title: String,
    archived: bool,
    runner: Option<String>,
    remote_id: Option<String>,
    review_only: bool,
    model: Option<String>,
    effort: Option<String>,
    bot_id: Option<String>,
    task_parent: Option<String>,
    task_request: Option<String>,
    interrupted: bool,
    run_id: Option<String>,
    run_model: Option<String>,
    login_code_status: Option<String>,
    settings_history: Vec<SettingsHistory>,
    status: Option<String>,
    updated_at: Option<String>,
    permission: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    detail_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    history_key: Option<i64>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SettingsHistory {
    event: String,
    run_id: String,
    at: String,
    model: String,
    effort: String,
    outcome: Value,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RendererIndex {
    projects: Vec<Project>,
    sessions: Vec<RendererSession>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    bots: Option<Vec<RendererBot>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    approvals: Option<Vec<PendingDecision>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    suggestion_key: Option<u64>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThreadListItem {
    id: String,
    title: String,
    provider: Option<String>,
    bot_id: Option<String>,
    status: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Thread {
    id: String,
    space: String,
    title: String,
    draft: String,
    last_run: Option<Value>,
    permission: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct LeadRoute {
    runner: RunnerId,
    model: String,
    effort: Option<super::Effort>,
    source: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Activity {
    id: i64,
    request: String,
    text: String,
    detail: String,
    at: i64,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RendererOrder {
    projects: Vec<String>,
    sessions: Vec<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Conditional<T> {
    revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    rows: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    patch: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    order: Option<RendererOrder>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(untagged)]
pub enum QueryResponse {
    LatestReview(Option<LatestReview>),
    PendingDecisions(Vec<PendingDecision>),
    RecentDecisions(Vec<RecentDecision>),
    RelayTargets(Vec<RelayTarget>),
    RelayReceipts(Vec<RelayReceipt>),
    MessageFeed(feed::MessageFeed),
    Followups(Vec<Followup>),
    Relations(Vec<Relation>),
    Entries(Vec<JournalEntry>),
    Memories(Vec<Memory>),
    Projects(Vec<Project>),
    RendererIndex(RendererIndex),
    Bots(Vec<Bot>),
    BotTasks(Vec<BotTask>),
    Threads(Vec<ThreadListItem>),
    Thread(Thread),
    LeadRoute(LeadRoute),
    Messages(Vec<feed::StoredMessage>),
    Activities(Vec<Activity>),
    ConditionalRendererIndex(Conditional<RendererIndex>),
    ConditionalProjects(Conditional<Vec<Project>>),
    ConditionalBots(Conditional<Vec<Bot>>),
    ConditionalThreads(Conditional<Vec<ThreadListItem>>),
}

fn decode<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(crate::err)
}

pub(super) fn renderer_summary(value: Value) -> Result<QueryResponse> {
    Ok(QueryResponse::ConditionalRendererIndex(decode(value)?))
}

pub(super) fn query(
    db: &Connection,
    request: Query,
    summary: bool,
    known: Option<&str>,
) -> Result<QueryResponse> {
    use QueryResponse as Response;
    let parse: fn(Value) -> Result<Response> = match (&request, summary) {
        (Query::RendererIndex, true) => renderer_summary,
        (Query::Projects, true) => |v| Ok(Response::ConditionalProjects(decode(v)?)),
        (Query::Bots, true) => |v| Ok(Response::ConditionalBots(decode(v)?)),
        (Query::Threads { .. }, true) => |v| Ok(Response::ConditionalThreads(decode(v)?)),
        (Query::LatestReview { .. }, _) => |v| Ok(Response::LatestReview(decode(v)?)),
        (Query::PendingDecisions { .. }, _) => |v| Ok(Response::PendingDecisions(decode(v)?)),
        (Query::RecentDecisions { .. }, _) => |v| Ok(Response::RecentDecisions(decode(v)?)),
        (Query::RelayTargets { .. }, _) => |v| Ok(Response::RelayTargets(decode(v)?)),
        (Query::RelayReceipts { .. }, _) => |v| Ok(Response::RelayReceipts(decode(v)?)),
        (Query::Followups { .. }, _) => |v| Ok(Response::Followups(decode(v)?)),
        (Query::Relations { .. }, _) => |v| Ok(Response::Relations(decode(v)?)),
        (Query::Entries(_), _) => |v| Ok(Response::Entries(decode(v)?)),
        (Query::Memories { .. }, _) => |v| Ok(Response::Memories(decode(v)?)),
        (Query::Projects, _) => |v| Ok(Response::Projects(decode(v)?)),
        (Query::RendererIndex, _) => |v| Ok(Response::RendererIndex(decode(v)?)),
        (Query::Bots, _) => |v| Ok(Response::Bots(decode(v)?)),
        (Query::BotTasks { .. }, _) => |v| Ok(Response::BotTasks(decode(v)?)),
        (Query::Threads { .. }, _) => |v| Ok(Response::Threads(decode(v)?)),
        (Query::Thread { .. }, _) => |v| Ok(Response::Thread(decode(v)?)),
        (Query::LeadRoute { .. }, _) => |v| Ok(Response::LeadRoute(decode(v)?)),
        (Query::Messages { .. }, _) => |v| Ok(Response::Messages(decode(v)?)),
        (Query::Activities { .. }, _) => |v| Ok(Response::Activities(decode(v)?)),
        (Query::MessageFeed { .. }, _) => {
            if !summary {
                if let Query::MessageFeed {
                    id,
                    cursor,
                    before,
                    oldest,
                } = request
                {
                    return feed::page_data(db, &id, cursor, before, oldest)
                        .map(Response::MessageFeed);
                }
            }
            return Err("Conditional reads apply to workspace lists".into());
        }
    };
    parse(model::conditional_query(db, request, summary, known)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn workspace_query_keeps_sql_keys_and_conditional_response_shapes() {
        let (_profile, db) = crate::test_support::profile_database();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org) VALUES('project','project','Fixture project','personal'),('bot','bot','Fixture bot','personal');
             INSERT INTO threads(id,space_id,title) VALUES('thread','project','Fixture thread'),('bot-thread','bot','Fixture bot thread');
             INSERT INTO messages(id,thread_id,role,body) VALUES(31,'thread','user','Fixture message');
             INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options)
             VALUES('decision','thread','fixture-source','fixture-root','approval','Fixture choice','[\"yes\"]','{}');
             INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES('thread','fixture-request','Working','Done',100);
             INSERT INTO journal(kind,org,project_id,day,tag,title,body,source_message_id) VALUES('memo','personal','project','2026-01-01','','Fixture note','Fixture note',31);
             INSERT INTO memories(space_id,org,category,body) VALUES('project','personal','note','Fixture memory');",
        ).unwrap();
        let requests = [
            json!({"kind":"latestReview","id":"thread"}),
            json!({"kind":"pendingDecisions","org":"personal"}),
            json!({"kind":"recentDecisions","thread":"thread"}),
            json!({"kind":"relayTargets","id":"thread"}),
            json!({"kind":"relayReceipts","id":"thread"}),
            json!({"kind":"messageFeed","id":"thread"}),
            json!({"kind":"followups","id":"thread"}),
            json!({"kind":"relations","id":"thread"}),
            json!({"kind":"botTasks","id":"bot","org":"personal"}),
            json!({"kind":"entries","org":"personal","tag":"","start":"2026-01-01","end":"2026-01-01"}),
            json!({"kind":"memories","space":"project"}),
            json!({"kind":"rendererIndex"}),
            json!({"kind":"projects"}),
            json!({"kind":"bots"}),
            json!({"kind":"threads","space":"project","search":"","archived":false}),
            json!({"kind":"thread","id":"thread"}),
            json!({"kind":"messages","id":"thread"}),
            json!({"kind":"activities","id":"thread"}),
        ];
        for raw in requests {
            let legacy = model::query(&db, decode(raw.clone()).unwrap()).unwrap();
            let typed = serde_json::to_value(
                query(&db, decode(raw.clone()).unwrap(), false, None).unwrap(),
            )
            .unwrap();
            assert_eq!(typed, legacy, "{}", raw["kind"]);
        }
        for raw in [
            json!({"kind":"projects"}),
            json!({"kind":"bots"}),
            json!({"kind":"rendererIndex"}),
            json!({"kind":"threads","space":"project","search":"","archived":false}),
        ] {
            let legacy =
                model::conditional_query(&db, decode(raw.clone()).unwrap(), true, None).unwrap();
            let next =
                serde_json::to_value(query(&db, decode(raw.clone()).unwrap(), true, None).unwrap())
                    .unwrap();
            assert_eq!(next, legacy, "{}", raw["kind"]);
            let cached = serde_json::to_value(
                query(
                    &db,
                    decode(raw.clone()).unwrap(),
                    true,
                    legacy["revision"].as_str(),
                )
                .unwrap(),
            )
            .unwrap();
            assert_eq!(
                cached,
                json!({"revision":legacy["revision"]}),
                "{}",
                raw["kind"]
            );
        }
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeatureWait {
    title: String,
    branch: String,
    awaiting_approval: bool,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskLeftover {
    kind: String,
    count: usize,
    items: Vec<String>,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskSettled {
    kind: String,
    by_bot: bool,
    note: String,
}
