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
pub(super) fn board(db: &Connection, orgs: &[String]) -> Result<Value, String> {
    let sql="SELECT json_object('id',c.id,'organization',s.org,'project',s.name,'prompt',substr(a.prompt,1,2000),'state',a.state)
        FROM tasks a JOIN threads c ON a.child_thread_id=c.id JOIN spaces s ON c.space_id=s.id
        WHERE s.org IN (SELECT value FROM json_each(?1)) AND s.connected=1 AND c.archived=0 ORDER BY a.rowid DESC LIMIT 100";
    list(db, sql, [json!(orgs).to_string()])
}
pub(super) fn today(db: &Connection, orgs: &[String], day: &str) -> Result<Value, String> {
    chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").map_err(|_| "Choose a calendar day")?;
    let sql="SELECT json_object('kind',kind,'organization',org,'title',title,'body',substr(body,1,1500),'day',day,
        'done',json(CASE WHEN evidence<>'' THEN 'true' ELSE 'false' END)) FROM journal
        WHERE day=?1 AND org IN (SELECT value FROM json_each(?2)) ORDER BY id DESC LIMIT 100";
    list(db, sql, params![day, json!(orgs).to_string()])
}
pub(super) fn notices(db: &Connection, orgs: &[String]) -> Result<Value, String> {
    let mut items = Vec::new();
    for org in orgs {
        let today = crate::clock::date_now(db);
        let page = crate::inbox::model::notice_page(db, org, "", false, false, 0, today)?;
        for item in page.as_array().ok_or("Could not list notifications")? {
            items.push(json!({
                "id":item["id"], "organization":org, "title":item["title"], "sender":item["sender"],
                "body":item["body"].as_str().unwrap_or_default().chars().take(1500).collect::<String>(),
                "unread":item["unread"], "bucket":item["bucket"]
            }));
        }
    }
    Ok(Value::Array(items))
}
pub(super) fn mark_read(db: &Connection, orgs: &[String], id: i64) -> Result<Value, String> {
    if db
        .execute(
            "UPDATE notices SET unread=0,level=max(coalesce(level,0),1),reacted=unixepoch()
             WHERE id=?1 AND inbox_source_id IN (SELECT id FROM inbox_sources WHERE org IN (SELECT value FROM json_each(?2)))",
            params![id, json!(orgs).to_string()],
        )
        .map_err(|e| e.to_string())?
        != 1
    {
        return Err("Notification is unavailable in this organization".into());
    }
    Ok(json!({"read":true}))
}
