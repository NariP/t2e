use rusqlite::{params, Connection};
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub(super) fn read(db: &Connection) -> Result<(bool, Option<String>)> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS remote_preference(id INTEGER PRIMARY KEY CHECK(id=1),restore INTEGER NOT NULL,error TEXT);INSERT OR IGNORE INTO remote_preference VALUES(1,0,NULL)").map_err(err)?;
    db.query_row(
        "SELECT restore,error FROM remote_preference WHERE id=1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .map_err(err)
}
pub(super) fn set(db: &Connection, enabled: bool, connected: bool) -> Result<()> {
    let (prev, _) = read(db)?;
    if enabled && !prev && !connected {
        return Err("Enable private remote access before choosing automatic restoration".into());
    }
    db.execute(
        "UPDATE remote_preference SET restore=?,error=NULL WHERE id=1",
        [enabled],
    )
    .map_err(err)?;
    Ok(())
}
pub(super) fn failed(db: &Connection, message: &str) -> Result<()> {
    db.execute(
        "UPDATE remote_preference SET error=? WHERE id=1 AND restore=1",
        params![message.chars().take(256).collect::<String>()],
    )
    .map_err(err)?;
    Ok(())
}
pub(super) fn should_restore(db: &Connection, isolated: bool) -> Result<bool> {
    Ok(!isolated && read(db)?.0)
}
