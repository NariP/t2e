use crate::workspace::model::database;
use serde_json::Value;
use std::path::{Path, PathBuf};
pub struct LocalData {
    root: PathBuf,
    #[cfg(test)]
    _temporary: Option<tempfile::TempDir>,
}
impl LocalData {
    pub fn profile(root: &Path) -> Self {
        Self {
            root: root.into(),
            #[cfg(test)]
            _temporary: None,
        }
    }
    #[cfg(test)]
    pub fn temporary() -> Self {
        let dir = tempfile::tempdir().unwrap();
        Self {
            root: dir.path().into(),
            _temporary: Some(dir),
        }
    }
    fn connection(&self) -> Result<rusqlite::Connection, String> {
        let db = database(&self.root)?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS deployment_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL)").map_err(|e|e.to_string())?;
        Ok(db)
    }
    pub fn read(&self, key: &str) -> Result<Value, String> {
        use rusqlite::OptionalExtension;
        let text: Option<String> = self
            .connection()?
            .query_row(
                "SELECT value FROM deployment_cache WHERE key=?",
                [key],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        text.map(|v| serde_json::from_str(&v).map_err(|e| e.to_string()))
            .transpose()
            .map(Option::unwrap_or_default)
    }
    pub fn write(&self, key: &str, value: Value) -> Result<(), String> {
        self.connection()?.execute("INSERT INTO deployment_cache VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",rusqlite::params![key,value.to_string()]).map_err(|e|e.to_string())?;
        Ok(())
    }
}
