use super::{error, Result, Scope};
use crate::workspace::model::journal;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
const VISIBLE: &str = "org=?1 AND (?2 IS NULL OR project IS NULL OR project=?2)";
fn project(scope: &Scope) -> Option<&str> {
    scope.project.then_some(scope.space.as_str())
}
fn entry(db: &Connection, scope: &Scope, args: &Value) -> Result<(i64, Value)> {
    let id = args["id"]
        .as_i64()
        .or_else(|| args["id"].as_str().and_then(|text| text.parse().ok()))
        .ok_or("id must be the number of an existing record.")?;
    db.query_row(
        &format!("SELECT json_object('kind',kind,'project',project,'day',day,'tag',tag,'title',title,'body',body) FROM journal WHERE id=?3 AND {VISIBLE}"),
        params![scope.org, project(scope), id],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .map_err(error)?
    .map(|row| Ok((id, serde_json::from_str(&row).map_err(error)?)))
    .unwrap_or_else(|| Err("No such record in this scope.".into()))
}
fn write(db: &Connection, scope: &Scope, id: Option<i64>, fields: &Value) -> Result<Value> {
    let entry: journal::Entry = serde_json::from_value(json!({
        "body":fields["body"],
        "day":fields["day"],
        "id":id,
        "kind":fields["kind"],
        "org":scope.org,
        "project":fields["project"],
        "remindAt":null,
        "source":null,
        "tag":fields["tag"],
        "title":fields["title"],
    }))
    .map_err(|_| "kind, date, title and content are required.".to_owned())?;
    journal::save(db, entry)
}
pub(super) fn list(db: &Connection, scope: &Scope, args: &Value) -> Result<Value> {
    let start = args["start"].as_str().unwrap_or("0000-01-01");
    let end = args["end"].as_str().unwrap_or("9999-12-31");
    let mut stmt = db
        .prepare(&format!("SELECT json_object('id',id,'kind',kind,'date',day,'title',title,'content',body,'topic',tag,'projectId',project,'done',json(CASE WHEN evidence<>'' THEN 'true' ELSE 'false' END),'evidence',evidence) FROM journal WHERE {VISIBLE} AND day BETWEEN ?3 AND ?4 ORDER BY day DESC,id DESC LIMIT 200"))
        .map_err(error)?;
    let rows = stmt
        .query_map(params![scope.org, project(scope), start, end], |r| {
            r.get::<_, String>(0)
        })
        .map_err(error)?
        .map(|row| serde_json::from_str::<Value>(&row.map_err(error)?).map_err(error))
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"records":rows}))
}
pub(super) fn save(db: &Connection, scope: &Scope, args: &Value) -> Result<Value> {
    if !args["id"].is_null() {
        return update(db, scope, args);
    }
    let saved = write(
        db,
        scope,
        None,
        &json!({
            "body":args["content"].as_str().unwrap_or(""),
            "day":args["date"],
            "kind":args["kind"],
            "project":project(scope),
            "tag":args["topic"].as_str().unwrap_or(""),
            "title":args["title"],
        }),
    )?;
    Ok(json!({"id":saved["id"],"saved":true}))
}
pub(super) fn update(db: &Connection, scope: &Scope, args: &Value) -> Result<Value> {
    let (id, mut fields) = entry(db, scope, args)?;
    for (from, to) in [
        ("date", "day"),
        ("title", "title"),
        ("content", "body"),
        ("topic", "tag"),
    ] {
        if args[from].is_string() {
            fields[to] = args[from].clone();
        }
    }
    write(db, scope, Some(id), &fields)?;
    let done = args["done"]
        .as_bool()
        .or_else(|| args["status"].as_str().map(|status| status == "done"));
    if let Some(done) = done {
        if fields["kind"] != "todo" {
            return Err("Only a todo can be marked done.".into());
        }
        let evidence = if done {
            args["evidence"]
                .as_str()
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .unwrap_or("Marked done by the agent.")
        } else {
            ""
        };
        db.execute(
            "UPDATE journal SET evidence=? WHERE id=?",
            params![evidence, id],
        )
        .map_err(error)?;
    }
    Ok(json!({"id":id,"saved":true}))
}
pub(super) fn delete(db: &Connection, scope: &Scope, args: &Value) -> Result<Value> {
    let (id, _) = entry(db, scope, args)?;
    db.execute("DELETE FROM journal WHERE id=?", [id])
        .map_err(error)?;
    Ok(json!({"deleted":true,"id":id}))
}
