use super::open_threads;
use crate::{profile::ProfileRoot, workspace::model::database};
use rusqlite::params;
use serde_json::{json, Value};
type Result<T> = std::result::Result<T, String>;
fn err(e: impl ToString) -> String {
    e.to_string()
}
pub fn summary(root: &ProfileRoot, org: Option<&str>) -> Result<Value> {
    localized_summary(root, org, true)
}
pub(super) fn localized_summary(root: &ProfileRoot, org: Option<&str>, ko: bool) -> Result<Value> {
    let mut db = database(&root.0)?;
    let prefs = root
        .read("preferences")
        .map_err(err)?
        .unwrap_or(Value::Null);
    let privacy = &prefs["privacy"];
    let hidden = |key: &str| -> Value {
        if privacy["enabled"] == true && privacy[key].is_array() {
            privacy[key].clone()
        } else {
            json!([])
        }
    };
    let orgs = hidden("organizations");
    let bots = hidden("bots");
    if org.is_some_and(|id| orgs.as_array().is_some_and(|v| v.iter().any(|i| i == id))) {
        return Err("Choose a visible organization.".into());
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let projects:i64=tx.query_row("SELECT count(*) FROM spaces WHERE connected=1 AND kind='project' AND (?1 IS NULL OR org=?1) AND org NOT IN (SELECT value FROM json_each(?2))",params![org,orgs.to_string()],|r|r.get(0)).map_err(err)?;
    let mut st=tx.prepare("WITH active AS (
 SELECT DISTINCT thread FROM run_jobs WHERE json_extract(record,'$.state')='running' AND json_extract(record,'$.leaseUntil')>unixepoch()
 ), pending AS (SELECT DISTINCT thread FROM thread_decisions WHERE state='pending'),
 visible AS (SELECT t.id,t.title,s.id AS space,s.name,CASE WHEN p.thread IS NOT NULL THEN 'waiting' WHEN a.thread IS NOT NULL THEN 'running' ELSE 'idle' END AS state,t.rowid AS ordinal
 FROM threads t JOIN spaces s ON s.id=t.space LEFT JOIN active a ON a.thread=t.id LEFT JOIN pending p ON p.thread=t.id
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
    let hidden_ids = |values: &Value| {
        values
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default()
    };
    let hidden_orgs: Vec<String> = hidden_ids(&orgs);
    let hidden_bots: Vec<String> = hidden_ids(&bots);
    let now = chrono::Local::now();
    let items = open_threads::refresh(
        &tx,
        org.unwrap_or_default(),
        &hidden_orgs,
        &hidden_bots,
        now.timestamp(),
    )?;
    let suggestions = super::proposals::brief_items(&tx, org, &hidden_orgs, &hidden_bots, ko)?;
    tx.commit().map_err(err)?;
    let groups = open_threads::group_by_due_bucket(&items, now);
    let snapshot = open_threads::render_groups(&groups, 1500);
    let ids: std::collections::BTreeMap<_, _> = groups
        .iter()
        .map(|(key, items)| (key, items.iter().map(|i| &i.id).collect::<Vec<_>>()))
        .collect();
    Ok(
        json!({"projects":projects,"waiting":waiting,"running":running,"cards":cards,
        "openThreads":items,"openThreadBuckets":ids,"openThreadsSnapshot":snapshot,"suggestions":suggestions}),
    )
}
#[tauri::command(async)]
pub fn today_overview(
    root: tauri::State<ProfileRoot>,
    organization: Option<String>,
) -> Result<Value> {
    summary(&root, organization.as_deref())
}
#[cfg(test)]
#[path = "overview_tests.rs"]
mod tests;
