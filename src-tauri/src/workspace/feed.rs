use super::{error, rows, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Cursor {
    message: i64,
    edit: i64,
}

pub fn migrate(db: &Connection) -> Result<()> {
    let present: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('messages') WHERE name='edit_version')",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !present {
        let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
            .map_err(error)?;
        let present:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('messages') WHERE name='edit_version')",[],|r|r.get(0)).map_err(error)?;
        if !present {
            tx.execute_batch(
                "ALTER TABLE messages ADD COLUMN edit_version INTEGER NOT NULL DEFAULT 0",
            )
            .map_err(error)?;
        }
        tx.commit().map_err(error)?;
    }
    db.execute_batch("CREATE INDEX IF NOT EXISTS messages_by_edit ON messages(thread,edit_version)")
        .map_err(error)
}
pub fn page(
    db: &Connection,
    id: &str,
    cursor: Option<Cursor>,
    before: Option<i64>,
    oldest: Option<i64>,
) -> Result<Value> {
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Deferred)
        .map_err(error)?;
    let last: i64 = tx
        .query_row(
            "SELECT coalesce(max(id),0) FROM messages WHERE thread=?",
            [id],
            |r| r.get(0),
        )
        .map_err(error)?;
    let edits: i64 = tx
        .query_row(
            "SELECT coalesce(max(edit_version),0) FROM messages WHERE thread=?",
            [id],
            |r| r.get(0),
        )
        .map_err(error)?;
    let (messages, cursor, more) = if let Some(mut cursor) = cursor {
        let fresh=rows(&tx,"SELECT json_object('id',id,'role',role,'text',body,'rating',rating,'feedback',feedback) FROM messages WHERE thread=? AND id>? ORDER BY id LIMIT 50",params![id,cursor.message])?;
        let mut array = fresh.as_array().cloned().unwrap_or_default();
        let next = array
            .last()
            .and_then(|m| m["id"].as_i64())
            .unwrap_or(cursor.message);
        if cursor.edit < edits {
            let changed=rows(&tx,"SELECT json_object('id',id,'role',role,'text',body,'rating',rating,'feedback',feedback) FROM messages WHERE thread=? AND edit_version>? AND id BETWEEN ? AND ? ORDER BY id",params![id,cursor.edit,oldest.unwrap_or(i64::MAX),cursor.message])?;
            array.extend(changed.as_array().into_iter().flatten().cloned());
        }
        cursor.message = next;
        cursor.edit = edits;
        (Value::Array(array), cursor, next < last)
    } else {
        let page=rows(&tx,"SELECT json_object('id',id,'role',role,'text',body,'rating',rating,'feedback',feedback) FROM (SELECT * FROM messages WHERE thread=? AND id<? ORDER BY id DESC LIMIT 50) ORDER BY id",params![id,before.unwrap_or(i64::MAX)])?;
        let oldest = page
            .as_array()
            .and_then(|v| v.first())
            .and_then(|m| m["id"].as_i64())
            .unwrap_or_default();
        let earlier: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE thread=? AND id<?)",
                params![id, oldest],
                |r| r.get(0),
            )
            .map_err(error)?;
        (
            page,
            Cursor {
                message: last,
                edit: edits,
            },
            earlier,
        )
    };
    let context = crate::usage::context::get(&tx, id)?;
    let suggestion: Option<i64> = tx
        .query_row(
            "SELECT message FROM proposal_card WHERE thread=?",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(
        json!({"messages":messages,"cursor":cursor,"more":more,"context":context,"suggestion":suggestion}),
    )
}
