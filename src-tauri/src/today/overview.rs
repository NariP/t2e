use super::open_threads;
use crate::{
    profile::{hidden_ids, ProfileRoot},
    workspace::model::database,
};
use rusqlite::params;
use serde_json::{json, Value};
type Result<T> = std::result::Result<T, String>;
use crate::err;
pub fn summary(root: &ProfileRoot, org: Option<&str>) -> Result<Value> {
    localized_summary(root, org, true)
}
pub(super) fn localized_summary(root: &ProfileRoot, org: Option<&str>, ko: bool) -> Result<Value> {
    build_summary(root, org, ko, false)
}

fn build_summary(
    root: &ProfileRoot,
    org: Option<&str>,
    ko: bool,
    include_pending: bool,
) -> Result<Value> {
    let mut db = database(&root.0)?;
    let prefs = root
        .read("preferences")
        .map_err(err)?
        .unwrap_or(Value::Null);
    let hidden_orgs = hidden_ids(&prefs, "organizations");
    let hidden_bots = hidden_ids(&prefs, "bots");
    if org.is_some_and(|id| hidden_orgs.iter().any(|hidden| hidden == id)) {
        return Err("Choose a visible organization.".into());
    }
    let (orgs, bots) = (json!(hidden_orgs), json!(hidden_bots));
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let projects:i64=tx.query_row("SELECT count(*) FROM spaces WHERE connected=1 AND kind='project' AND (?1 IS NULL OR org=?1) AND org NOT IN (SELECT value FROM json_each(?2))",params![org,orgs.to_string()],|r|r.get(0)).map_err(err)?;
    let mut st=tx.prepare("WITH active AS (
 SELECT DISTINCT thread_id AS thread FROM run_jobs WHERE state='running' AND lease_until>unixepoch()
 ), pending AS (SELECT DISTINCT thread_id AS thread FROM thread_decisions WHERE state='pending'),
 visible AS (SELECT t.id,t.title,s.id AS space,s.name,CASE WHEN p.thread IS NOT NULL THEN 'waiting' WHEN a.thread IS NOT NULL THEN 'running' ELSE 'idle' END AS state,t.rowid AS ordinal
 FROM threads t JOIN spaces s ON s.id=t.space_id LEFT JOIN active a ON a.thread=t.id LEFT JOIN pending p ON p.thread=t.id
 WHERE s.connected=1 AND t.archived=0 AND (?1 IS NULL OR s.org=?1) AND s.org NOT IN (SELECT value FROM json_each(?2)) AND (s.kind!='bot' OR s.id NOT IN (SELECT value FROM json_each(?3))))
 SELECT id,title,space,name,state,sum(state='waiting') OVER (),sum(state='running') OVER () FROM visible ORDER BY CASE state WHEN 'waiting' THEN 0 WHEN 'running' THEN 1 ELSE 2 END,ordinal DESC LIMIT 5").map_err(err)?;
    let mut rows = st
        .query(params![org, orgs.to_string(), bots.to_string()])
        .map_err(err)?;
    let mut waiting = 0i64;
    let mut running = 0i64;
    let mut cards = vec![];
    while let Some(r) = rows.next().map_err(err)? {
        cards.push(json!({"thread":r.get::<_,String>(0).map_err(err)?,"title":r.get::<_,String>(1).map_err(err)?,"space":r.get::<_,String>(2).map_err(err)?,"name":r.get::<_,String>(3).map_err(err)?,"state":r.get::<_,String>(4).map_err(err)?}));
        waiting = r.get(5).map_err(err)?;
        running = r.get(6).map_err(err)?;
    }
    drop(rows);
    drop(st);
    let now = crate::clock::local_now(&tx);
    let items = open_threads::refresh(
        &tx,
        org.unwrap_or_default(),
        &hidden_orgs,
        &hidden_bots,
        now.timestamp(),
    )?;
    let suggestions = super::proposals::brief_items(&tx, org, &hidden_orgs, &hidden_bots, ko)?;
    let pending_proposals = include_pending
        .then(|| super::proposals::pending_overview(&tx, org, &hidden_orgs, &hidden_bots))
        .transpose()?;
    tx.commit().map_err(err)?;
    let groups = open_threads::group_by_due_bucket(&items, now);
    let snapshot = open_threads::render_groups(&groups, 1500);
    let ids: std::collections::BTreeMap<_, _> = groups
        .iter()
        .map(|(key, items)| (key, items.iter().map(|i| &i.id).collect::<Vec<_>>()))
        .collect();
    let mut result = json!({"projects":projects,"waiting":waiting,"running":running,"cards":cards,
        "openThreads":items,"openThreadBuckets":ids,"openThreadsSnapshot":snapshot,"suggestions":suggestions});
    if let Some(items) = pending_proposals {
        result["pendingProposals"] = json!(items);
    }
    Ok(result)
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct TodayCard {
    thread: String,
    title: String,
    space: String,
    name: String,
    state: String,
}
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TodayOverview {
    projects: i64,
    waiting: i64,
    running: i64,
    cards: Vec<TodayCard>,
    open_threads: Vec<open_threads::OpenThreadItem>,
    open_thread_buckets: std::collections::BTreeMap<String, Vec<String>>,
    open_threads_snapshot: String,
    suggestions: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pending_proposals: Option<Vec<super::proposals::PendingProposal>>,
}

#[tauri::command(async)]
pub fn today_overview(
    root: tauri::State<ProfileRoot>,
    organization: Option<String>,
) -> Result<TodayOverview> {
    serde_json::from_value(build_summary(&root, organization.as_deref(), true, true)?).map_err(err)
}
#[cfg(test)]
#[path = "overview_tests.rs"]
mod tests;
