use super::{err, media_host, prepare, privacy, Action, ProfileRoot, Result, THREADS};
use rusqlite::params;
use serde_json::{json, Value};

impl Action {
    pub(crate) fn target(&self) -> (&str, Option<&str>) {
        match self {
            Self::Engines { organization } | Self::Status { organization, .. } => {
                (organization, None)
            }
            Self::Cancel { organization, id }
            | Self::Retry { organization, id }
            | Self::Acknowledge { organization, id } => (organization, Some(id)),
        }
    }
}

pub(crate) fn handle(root: &ProfileRoot, action: Action) -> Result<Value> {
    if let Action::Engines { organization } = &action {
        return super::engines(root, organization).map(Value::Array);
    }
    let (org, id) = action.target();
    let hidden = privacy(root, org)?;
    let db = media_host::db(&root.0)?;
    prepare(&db)?;
    let visible = format!("org=?1 AND thread IN (SELECT t.id {THREADS})");
    if let Action::Status { thread, .. } = &action {
        let mut st = db
            .prepare(&format!(
                "SELECT j.id,j.thread,j.state,j.created,
                    substr(json_extract(j.input,'$.prompt'),1,160),
                    json_extract(j.input,'$.model'),json_extract(j.input,'$.connector'),
                    j.remote!='' OR j.outputs!='[]',(SELECT title FROM threads WHERE id=j.thread)
             FROM creative_jobs j WHERE {visible} AND (?3 IS NULL OR thread=?3)
             AND state NOT IN ('draft','done','cancelled')
             AND NOT EXISTS(SELECT 1 FROM creative_seen WHERE job=j.id AND state=j.state)
             ORDER BY created DESC,j.rowid DESC"
            ))
            .map_err(err)?;
        let mut names = std::collections::HashMap::new();
        let rows = st
            .query_map(params![org, hidden, thread], |r| {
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
                        .unwrap_or_else(|| "생성 서비스".into())
                });
                Ok(json!({
                  "id":r.get::<_,String>(0)?,
                  "thread":r.get::<_,String>(1)?,
                  "state":r.get::<_,String>(2)?,
                  "created":r.get::<_,i64>(3)?,
                  "prompt":r.get::<_,String>(4)?,
                  "model":r.get::<_,String>(5)?,
                  "engine":engine,
                  "saved":r.get::<_,bool>(7)?,
                  "title":r.get::<_,String>(8)?,
                  "organization":org
                }))
            })
            .map_err(err)?;
        return rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map(Value::Array)
            .map_err(err);
    }
    let query = match &action {
        Action::Cancel { .. } => format!(
            "UPDATE creative_jobs SET state='cancelled'
             WHERE {visible} AND id=?3 AND state='queued'"
        ),
        Action::Retry { .. } => format!(
            "UPDATE creative_jobs SET state=CASE WHEN remote!='' THEN 'polling' ELSE 'saving' END,
             due=unixepoch(),attempts=0,error=''
             WHERE {visible} AND id=?3 AND state='blocked' AND (remote!='' OR outputs!='[]')"
        ),
        Action::Acknowledge { .. } => format!(
            "INSERT OR REPLACE INTO creative_seen(job,state) SELECT id,state FROM creative_jobs
             WHERE {visible} AND id=?3 AND state IN ('failed','uncertain','blocked')"
        ),
        Action::Engines { .. } | Action::Status { .. } => unreachable!(),
    };
    if db.execute(&query, params![org, hidden, id]).map_err(err)? != 1 {
        return Err("작업 상태가 바뀌었어요. 다시 확인해 주세요.".into());
    }
    Ok(Value::Null)
}
