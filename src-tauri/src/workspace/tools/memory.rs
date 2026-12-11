use super::{error, number, page, word, Context, Result, Scope, SUMMARY};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
pub(super) fn memory_list(db: &Connection, scope: &Scope, args: &Value) -> Result<Value> {
    if let Some(id) = args["id"].as_i64() {
        return db
            .query_row(
                "SELECT category,body FROM memories WHERE id=? AND space=?",
                params![id, scope.space],
                |r| Ok(json!({"content":r.get::<_,String>(1)?,"id":id,"kind":r.get::<_,String>(0)?})),
            )
            .optional()
            .map_err(error)?
            .ok_or_else(|| "No such memory in this project.".into());
    }
    let query = word(args, "query");
    let offset = number(args, "offset", 0, i64::MAX);
    let limit = number(args, "limit", 12, 40).max(1);
    let filter = "space=?1 AND (?2='' OR instr(lower(body),?2)>0)";
    let total: i64 = db
        .query_row(
            &format!("SELECT count(*) FROM memories WHERE {filter}"),
            params![scope.space, query],
            |r| r.get(0),
        )
        .map_err(error)?;
    let mut stmt = db
        .prepare(&format!(
            "SELECT id,category,substr(body,1,{SUMMARY}) FROM memories WHERE {filter} ORDER BY id DESC LIMIT ?3 OFFSET ?4"
        ))
        .map_err(error)?;
    let rows = stmt
        .query_map(params![scope.space, query, limit, offset], |r| {
            Ok(json!({"id":r.get::<_,i64>(0)?,"kind":r.get::<_,String>(1)?,"summary":r.get::<_,String>(2)?}))
        })
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    Ok(json!({"memories":rows,"nextOffset":page(offset,rows.len(),total),"total":total}))
}
pub(super) fn memory_save(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot save project memory.".into());
    }
    let db = ctx.db;
    if !scope.project {
        return Err("Project memory is only kept for project conversations.".into());
    }
    let kind = args["kind"].as_str().unwrap_or("note");
    if !["note", "decision", "observation"].contains(&kind) {
        return Err("kind must be note, decision or observation.".into());
    }
    let title = args["title"].as_str().unwrap_or("").trim();
    let content = args["content"].as_str().unwrap_or("").trim();
    let body = [title, content]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    if body.is_empty() || body.chars().count() > 1600 {
        return Err("A project memory accepts 1 to 1600 characters.".into());
    }
    if let Some(id) = args["id"].as_i64() {
        let changed = db
            .execute(
                "UPDATE memories SET category=?,body=? WHERE id=? AND space=?",
                params![kind, body, id, scope.space],
            )
            .map_err(error)?;
        if changed == 0 {
            return Err("No such memory in this project.".into());
        }
        return Ok(json!({"id":id,"saved":true}));
    }
    let existing: Option<i64> = db
        .query_row(
            "SELECT id FROM memories WHERE space=? AND category=? AND body=?",
            params![scope.space, kind, body],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if let Some(id) = existing {
        return Ok(json!({"id":id,"saved":true}));
    }
    db.execute(
        "INSERT INTO memories(space,category,body) VALUES(?,?,?)",
        params![scope.space, kind, body],
    )
    .map_err(error)?;
    Ok(json!({"id":db.last_insert_rowid(),"saved":true}))
}
pub(super) fn memory_delete(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if !scope.project {
        return Err("Project memory is only kept for project conversations.".into());
    }
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot delete project memory.".into());
    }
    let id = args["id"]
        .as_i64()
        .ok_or("Specify the numeric memory id to delete.")?;
    let deleted = ctx
        .db
        .execute(
            "DELETE FROM memories WHERE id=? AND space=?",
            params![id, scope.space],
        )
        .map_err(error)?;
    if deleted == 0 {
        return Err("No such memory in this project.".into());
    }
    Ok(json!({"id": id, "deleted": true}))
}
