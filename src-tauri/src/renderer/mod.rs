pub mod catalog;
pub mod deployment;
pub mod discovery;
pub mod feedback;
pub mod replies;
pub mod terminals;
use crate::{
    profile::ProfileRoot,
    workspace::model::{database, journal},
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use tauri::State;
type Result<T> = std::result::Result<T, String>;
use crate::err;
use crate::language::Language;
fn valid(db: &Connection, key: &str) -> Result<()> {
    if key.is_empty()
        || key.len() > 120
        || !key
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err(Language::for_database(db)
            .text("Check the save name.", "저장 이름을 확인해 주세요.")
            .into());
    }
    Ok(())
}
fn read(db: &Connection, key: &str) -> Result<Value> {
    valid(db, key)?;
    if key == "journal" {
        let mut stmt=db.prepare("SELECT json_patch(coalesce(x.metadata,'{}'),json_object('id',coalesce(x.public_id,cast(j.id as text)),'org',j.org,'projectId',coalesce(j.project_id,''),'date',j.day,'kind',j.kind,'title',j.title,'content',j.body,'topic',j.tag,'done',json(iif(j.evidence='','false','true')),'completion',CASE WHEN j.evidence<>'' THEN json_set(coalesce(json_extract(x.metadata,'$.completion'),'{}'),'$.evidence',j.evidence) END,'source',CASE WHEN m.id IS NOT NULL THEN json_object('sessionId',m.thread_id,'messageId',cast(m.id as text)) END)) FROM journal j LEFT JOIN renderer_journal x ON x.entry_id=j.id LEFT JOIN messages m ON m.id=j.source_message_id ORDER BY j.day,j.id").map_err(err)?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
        return rows
            .map(|r| serde_json::from_str(&r.map_err(err)?).map_err(err))
            .collect::<Result<Vec<Value>>>()
            .map(Value::Array);
    }
    let value: Option<String> = db
        .query_row(
            "SELECT value FROM renderer_records WHERE key=?",
            [key],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    value
        .map(|v| serde_json::from_str(&v).map_err(err))
        .transpose()
        .map(|v| v.unwrap_or(Value::Null))
}
fn put(db: &Connection, key: &str, value: &Value) -> Result<()> {
    valid(db, key)?;
    if key == "journal" {
        return Err(Language::for_database(db)
            .text(
                "Choose a single Journal entry.",
                "일지의 개별 기록을 선택해 주세요.",
            )
            .into());
    }
    let raw = serde_json::to_string(value).map_err(err)?;
    if raw.len() > 2_000_000 {
        return Err(Language::for_database(db)
            .text(
                "Saved data can be at most 2 MB.",
                "저장 데이터는 최대 2MB입니다.",
            )
            .into());
    }
    db.execute("INSERT INTO renderer_records(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![key,raw]).map_err(err)?;
    Ok(())
}
fn save_entry(db: &Connection, id: &str, row: Option<&Value>, existing: bool) -> Result<()> {
    let number: Option<i64> = if existing {
        Some(db.query_row("SELECT j.id FROM journal j LEFT JOIN renderer_journal r ON r.entry_id=j.id WHERE coalesce(r.public_id,cast(j.id as text))=?",[id],|r|r.get(0)).map_err(err)?)
    } else {
        None
    };
    let Some(row) = row else {
        db.execute("DELETE FROM journal WHERE id=?", [number])
            .map_err(err)?;
        return Ok(());
    };
    let project = row["projectId"].as_str().filter(|s| !s.is_empty());
    let source = row["source"]["messageId"]
        .as_str()
        .map(str::parse::<i64>)
        .transpose()
        .map_err(err)?;
    let entry = serde_json::from_value(json!({
        "id": number,
        "org": row["org"],
        "kind": row["kind"],
        "project": project,
        "source": source,
        "day": row["date"],
        "tag": row["topic"].as_str().unwrap_or_default(),
        "title": row["title"],
        "body": row["content"].as_str().unwrap_or_default(),
    }))
    .map_err(err)?;
    let saved = journal::save(db, entry)?["id"].as_i64().ok_or_else(|| {
        Language::for_database(db).text("The entry ID is not valid.", "기록 ID 오류")
    })?;
    let evidence = if row["done"] == true {
        row["completion"]["evidence"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                row["completedAt"]
                    .as_str()
                    .filter(|s| chrono::DateTime::parse_from_rfc3339(s).is_ok())
            })
            .ok_or_else(|| {
                Language::for_database(db)
                    .text("Enter what shows it is done.", "완료 근거를 입력해 주세요.")
            })?
    } else {
        ""
    };
    db.execute(
        "UPDATE journal SET evidence=? WHERE id=?",
        params![evidence, saved],
    )
    .map_err(err)?;
    db.execute("INSERT INTO renderer_journal(entry_id,public_id,metadata) VALUES(?,?,?) ON CONFLICT(entry_id) DO UPDATE SET metadata=excluded.metadata",params![saved,id,row.to_string()]).map_err(err)?;
    Ok(())
}
fn journal_entry_keys(mut row: Value, language: Language) -> Result<Value> {
    if let Some(fields) = row.as_object_mut() {
        if let Some(legacy) = fields.remove("status") {
            if fields
                .get("state")
                .is_some_and(|current| current != &legacy)
            {
                return Err(language
                    .text(
                        "The entry has two different states. Check it again.",
                        "기록 상태가 서로 다릅니다. 다시 확인해 주세요.",
                    )
                    .into());
            }
            fields.insert("state".into(), legacy);
        }
    }
    Ok(row)
}

fn change(
    db: &mut Connection,
    key: &str,
    id: &str,
    value: Option<Value>,
    expected: Option<Value>,
) -> Result<Value> {
    let (value, expected) = if key == "journal" {
        let language = Language::for_database(db);
        let keys = |row| journal_entry_keys(row, language);
        (
            value.map(keys).transpose()?,
            expected.map(keys).transpose()?,
        )
    } else {
        (value, expected)
    };
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let current = read(&tx, key)?;
    let mut rows = if current.is_null() {
        vec![]
    } else {
        current
            .as_array()
            .ok_or_else(|| {
                Language::for_database(&tx).text("The saved list is not valid.", "목록 형식 오류")
            })?
            .clone()
    };
    let found = rows.iter().find(|row| row["id"] == id);
    if found != expected.as_ref() {
        return Err(Language::for_database(&tx)
            .text(
                "This record was changed on another screen. Check it again.",
                "다른 화면에서 변경된 기록입니다. 다시 확인해 주세요.",
            )
            .into());
    }
    if (found.is_none() && uuid::Uuid::parse_str(id).is_err())
        || value
            .as_ref()
            .is_some_and(|row| row["id"] != id || row.to_string().len() > 2_000_000)
    {
        return Err(Language::for_database(&tx)
            .text(
                "The entry ID or size is not valid.",
                "기록 ID 또는 크기 오류",
            )
            .into());
    }
    let result = if key == "journal" {
        save_entry(&tx, id, value.as_ref(), found.is_some())?;
        read(&tx, key)?
    } else {
        rows.retain(|row| row["id"] != id);
        rows.extend(value);
        let updated = Value::Array(rows);
        put(&tx, key, &updated)?;
        updated
    };
    tx.commit().map_err(err)?;
    Ok(result)
}
#[tauri::command(async)]
pub fn read_app_data(root: State<ProfileRoot>, key: String) -> Result<Value> {
    read(&database(&root.0)?, &key)
}
#[tauri::command(async)]
pub fn save_app_data(root: State<ProfileRoot>, key: String, value: Value) -> Result<()> {
    put(&database(&root.0)?, &key, &value)
}
#[tauri::command(async)]
pub fn mutate_app_record(
    root: State<ProfileRoot>,
    key: String,
    id: String,
    value: Option<Value>,
    expected: Option<Value>,
) -> Result<Value> {
    change(&mut database(&root.0)?, &key, &id, value, expected)
}
#[cfg(test)]
mod tests;

pub(crate) fn change_journal(
    root: &ProfileRoot,
    id: &str,
    value: Option<Value>,
    expected: Option<Value>,
) -> Result<()> {
    change(&mut database(&root.0)?, "journal", id, value, expected).map(|_| ())
}

pub(crate) fn journal_entries(root: &ProfileRoot) -> Result<Value> {
    read(&database(&root.0)?, "journal")
}
