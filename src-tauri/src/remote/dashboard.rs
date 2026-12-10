use rusqlite::{params, Connection, Params};
use serde_json::{json, Value};

fn list(db: &Connection, sql: &str, args: impl Params) -> Result<Value, String> {
    let mut stmt = db.prepare(sql).map_err(|e| e.to_string())?;
    let raw = stmt
        .query_map(args, |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut items = Vec::new();
    for row in raw {
        items.push(
            serde_json::from_str::<Value>(&row.map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?,
        );
    }
    Ok(Value::Array(items))
}
pub(super) fn board(db: &Connection, org: &str) -> Result<Value, String> {
    list(db,"SELECT json_object('id',c.id,'project',s.name,'prompt',substr(a.prompt,1,2000),'state',a.state)
    FROM tasks a JOIN threads c ON a.child=c.id JOIN spaces s ON c.space=s.id WHERE s.org=?1 AND s.connected=1 AND c.archived=0 ORDER BY a.rowid DESC LIMIT 100",[org])
}
pub(super) fn today(db: &Connection, org: &str, day: &str) -> Result<Value, String> {
    chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").map_err(|_| "Choose a calendar day")?;
    list(db,"SELECT json_object('kind',kind,'title',title,'body',substr(body,1,1500),'day',day,'done',json(CASE WHEN evidence<>'' THEN 'true' ELSE 'false' END)) FROM journal WHERE org=?1 AND day=?2 ORDER BY id DESC LIMIT 100",params![org,day])
}
pub(super) fn notices(db: &Connection, org: &str) -> Result<Value, String> {
    let page = crate::inbox::model::notice_page(db, org, "", false, false, 0)?;
    let items=page.as_array().ok_or("Could not list notifications")?.iter().map(|item|json!({"id":item["id"],"title":item["title"],"sender":item["sender"],"body":item["body"].as_str().unwrap_or_default().chars().take(1500).collect::<String>(),"unread":item["unread"],"bucket":item["bucket"]})).collect::<Vec<_>>();
    Ok(json!(items))
}
pub(super) fn mark_read(db: &Connection, org: &str, id: i64) -> Result<Value, String> {
    crate::inbox::model::mark_notice(db, org, id, "read")?;
    Ok(json!({"read":true}))
}
