use rusqlite::{params, Connection, Result, ToSql};

#[derive(Default)]
pub(crate) struct Fields<'a> {
    pub request: Option<&'a str>,
    pub run: Option<&'a str>,
    pub internal: bool,
    pub inbox_alert: bool,
}

pub(crate) fn append_with(
    db: &Connection,
    thread: &str,
    role: &str,
    body: impl ToSql,
    fields: Fields<'_>,
) -> Result<i64> {
    db.query_row(
        "INSERT INTO messages(thread_id,role,body,request,run,internal,inbox_alert)
         VALUES(?,?,?,?,?,?,?) RETURNING id",
        params![
            thread,
            role,
            body,
            fields.request,
            fields.run,
            fields.internal,
            fields.inbox_alert
        ],
        |row| row.get(0),
    )
}

pub(crate) fn append(db: &Connection, thread: &str, role: &str, body: &str) -> Result<i64> {
    append_with(db, thread, role, body, Fields::default())
}

pub(crate) fn append_user(db: &Connection, thread: &str, body: &str) -> Result<i64> {
    append(db, thread, "user", body)
}

pub(crate) fn append_assistant(db: &Connection, thread: &str, body: &str) -> Result<i64> {
    append(db, thread, "assistant", body)
}

pub(crate) fn append_system(db: &Connection, thread: &str, body: &str) -> Result<i64> {
    append(db, thread, "system", body)
}

pub(crate) fn append_error(db: &Connection, thread: &str, body: &str) -> Result<i64> {
    append(db, thread, "error", body)
}
