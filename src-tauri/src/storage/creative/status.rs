use super::transition::{set_state, Change};
use super::{err, media_host, privacy, Action, ProfileRoot, Result, THREADS};
use crate::workspace::transitions::immediate;
use rusqlite::params;
use serde_json::{json, Value};

impl Action {
    pub(crate) fn target(&self) -> (&str, Option<&str>) {
        match self {
            Self::Engines { org } | Self::Status { org, .. } => (org, None),
            Self::Cancel { org, id } | Self::Retry { org, id } | Self::Acknowledge { org, id } => {
                (org, Some(id))
            }
        }
    }
}

pub(crate) fn handle(root: &ProfileRoot, action: Action) -> Result<Value> {
    if let Action::Engines { org } = &action {
        return super::engines(root, org).map(Value::Array);
    }
    let (org, id) = action.target();
    let language = crate::language::Language::read(&root.0);
    let hidden = privacy(root, org)?;
    let db = media_host::db(&root.0)?;
    let visible = format!("org=?1 AND thread_id IN (SELECT t.id {THREADS})");
    if let Action::Status { thread_id, .. } = &action {
        let mut st = db
            .prepare(&format!(
                "SELECT j.id,j.thread_id,j.state,j.created_at,
                    substr(json_extract(j.input,'$.prompt'),1,160),
                    json_extract(j.input,'$.model'),json_extract(j.input,'$.connector'),
                    j.remote!='' OR j.outputs!='[]',(SELECT title FROM threads WHERE id=j.thread_id)
             FROM creative_jobs j WHERE {visible} AND (?3 IS NULL OR thread_id=?3)
             AND state NOT IN ('draft','done','cancelled')
             AND NOT EXISTS(SELECT 1 FROM creative_seen WHERE job=j.id AND state=j.state)
             ORDER BY created_at DESC,j.rowid DESC"
            ))
            .map_err(err)?;
        let mut names = std::collections::HashMap::new();
        let rows = st
            .query_map(params![org, hidden, thread_id], |r| {
                let connector = r.get::<_, String>(6)?;
                let engine = names.entry(connector.clone()).or_insert_with(|| {
                    let query = json!({"op":"get","id":connector,"context":{"organization":org}});
                    crate::artifacts::handle(&root.0, query)
                        .ok()
                        .and_then(|item| {
                            item["bundle"]["manifest"]["name"]
                                .as_str()
                                .map(str::to_owned)
                        })
                        .unwrap_or_else(|| {
                            language.text("Generation service", "생성 서비스").into()
                        })
                });
                Ok(json!({
                  "id":r.get::<_,String>(0)?,
                  "sessionId":r.get::<_,String>(1)?,
                  "state":r.get::<_,String>(2)?,
                  "created":r.get::<_,i64>(3)?,
                  "prompt":r.get::<_,String>(4)?,
                  "model":r.get::<_,String>(5)?,
                  "engine":engine,
                  "saved":r.get::<_,bool>(7)?,
                  "title":r.get::<_,String>(8)?,
                  "org":org
                }))
            })
            .map_err(err)?;
        return rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map(Value::Array)
            .map_err(err);
    }
    let id = id.ok_or("Missing generation ID")?;
    let changed = match &action {
        Action::Cancel { .. } => immediate(&db, |tx| set_state(tx, id, Change::CancelVisible { org, hidden: &hidden }))?,
        Action::Retry { .. } => immediate(&db, |tx| set_state(tx, id, Change::RetryVisible { org, hidden: &hidden }))?,
        Action::Acknowledge { .. } => db.execute(
            &format!("INSERT OR REPLACE INTO creative_seen(job,state) SELECT id,state FROM creative_jobs
             WHERE {visible} AND id=?3 AND state IN ('failed','uncertain','blocked')"),
            params![org,hidden,id],
        ).map_err(err)?,
        Action::Engines { .. } | Action::Status { .. } => unreachable!(),
    };
    if changed != 1 {
        return Err(language
            .text(
                "The task's status has changed. Check again.",
                "작업 상태가 바뀌었어요. 다시 확인해 주세요.",
            )
            .into());
    }
    Ok(Value::Null)
}
