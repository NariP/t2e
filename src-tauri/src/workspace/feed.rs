use super::{error, read_rows, Result, MESSAGE_JSON};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Cursor {
    message: i64,
    edit: i64,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct StoredMessage {
    id: i64,
    role: String,
    text: String,
    rating: String,
    feedback: String,
    request: Option<String>,
    run: Option<String>,
    model: Option<String>,
    internal: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    notices: Option<Vec<i64>>,
    reports: Option<Value>,
    attachments: Vec<MessageAttachment>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct MessageAttachment {
    id: String,
    name: String,
    size: i64,
    #[serde(default)]
    mime: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
pub struct MessageFeed {
    reporting: bool,
    messages: Vec<StoredMessage>,
    cursor: Cursor,
    more: bool,
    context: Option<crate::usage::context::Meter>,
    suggestion: Option<i64>,
}

pub fn page(
    db: &Connection,
    id: &str,
    cursor: Option<Cursor>,
    before: Option<i64>,
    oldest: Option<i64>,
) -> Result<Value> {
    serde_json::to_value(page_data(db, id, cursor, before, oldest)?).map_err(error)
}

pub fn page_data(
    db: &Connection,
    id: &str,
    cursor: Option<Cursor>,
    before: Option<i64>,
    oldest: Option<i64>,
) -> Result<MessageFeed> {
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Deferred)
        .map_err(error)?;
    let last: i64 = tx
        .query_row(
            "SELECT coalesce(max(id),0) FROM messages WHERE internal=0 AND thread_id=?",
            [id],
            |r| r.get(0),
        )
        .map_err(error)?;
    let edits: i64 = tx
        .query_row(
            "SELECT coalesce(max(edit_version),0) FROM messages WHERE internal=0 AND thread_id=?",
            [id],
            |r| r.get(0),
        )
        .map_err(error)?;
    let (messages, cursor, more) = if let Some(mut cursor) = cursor {
        let mut messages: Vec<StoredMessage> = read_rows(&tx,&format!("SELECT {MESSAGE_JSON} FROM messages m WHERE m.internal=0 AND m.thread_id=? AND m.id>? ORDER BY m.id LIMIT 50"),params![id,cursor.message])?;
        let next = messages.last().map_or(cursor.message, |row| row.id);
        if cursor.edit < edits {
            let changed: Vec<StoredMessage> = read_rows(&tx,&format!("SELECT {MESSAGE_JSON} FROM messages m WHERE m.internal=0 AND m.thread_id=? AND m.edit_version>? AND m.id BETWEEN ? AND ? ORDER BY m.id"),params![id,cursor.edit,oldest.unwrap_or(i64::MAX),cursor.message])?;
            messages.extend(changed);
        }
        cursor.message = next;
        cursor.edit = edits;
        (messages, cursor, next < last)
    } else {
        let page: Vec<StoredMessage> = read_rows(&tx,&format!("SELECT {MESSAGE_JSON} FROM (SELECT id,role,body,rating,feedback,request,run,internal FROM messages WHERE internal=0 AND thread_id=? AND id<? ORDER BY id DESC LIMIT 50) m ORDER BY m.id"),params![id,before.unwrap_or(i64::MAX)])?;
        let oldest = page.first().map_or(0, |row| row.id);
        let earlier: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE internal=0 AND thread_id=? AND id<?)",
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
    let reporting:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM bot_auto WHERE parent_thread_id=? AND kind IN ('report','review') AND state='running')",[id],|r|r.get(0)).map_err(error)?;
    let context = crate::usage::context::get(&tx, id)?;
    let suggestion: Option<i64> = tx
        .query_row(
            "SELECT message_id AS message FROM proposal_card WHERE thread_id=?",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    tx.commit().map_err(error)?;
    let mut messages = messages;
    for row in &mut messages {
        for attachment in &mut row.attachments {
            attachment.mime = crate::storage::media::mime(&attachment.name)
                .unwrap_or("application/octet-stream")
                .into();
        }
    }
    Ok(MessageFeed {
        reporting,
        messages,
        cursor,
        more,
        context,
        suggestion,
    })
}

#[cfg(test)]
#[test]
fn message_feed_wire_agrees_with_sql_for_user_and_assistant_rows() {
    let profile = tempfile::tempdir().unwrap();
    let db = super::database(profile.path()).unwrap();
    db.execute_batch("
        INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Project','team');
        INSERT INTO threads(id,space_id,title) VALUES('t','p','Thread');
        INSERT INTO messages(id,thread_id,role,body) VALUES(1,'t','user','Question'),(2,'t','assistant','Answer');
    ").unwrap();
    let actual = serde_json::to_value(page_data(&db, "t", None, None, None).unwrap()).unwrap();
    let row = |id, role, text| {
        serde_json::json!({
            "id":id,"role":role,"text":text,"rating":"","feedback":"","request":null,"run":null,
            "model":null,"internal":false,"reports":null,"attachments":[]
        })
    };
    assert_eq!(
        actual,
        serde_json::json!({
            "reporting":false,"messages":[row(1,"user","Question"),row(2,"assistant","Answer")],
            "cursor":{"message":2,"edit":0},"more":false,"context":null,"suggestion":null
        })
    );
}
