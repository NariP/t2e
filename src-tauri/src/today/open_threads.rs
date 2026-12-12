use rusqlite::Connection;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenThreadItem {
    pub id: String,
    pub org: String,
    pub source_kind: String,
    pub source_id: String,
    pub source_ref: String,
    pub title: String,
    pub due_at: Option<String>,
    pub project_id: Option<String>,
    pub routine_id: Option<String>,
}

pub fn list(
    _db: &Connection,
    _org: &str,
    _hidden: &[String],
) -> std::result::Result<Vec<OpenThreadItem>, String> {
    Ok(Vec::new())
}
