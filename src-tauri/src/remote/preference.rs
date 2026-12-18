use rusqlite::{params, Connection, OptionalExtension};
type Result<T> = std::result::Result<T, String>;
use crate::err;
fn schema(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS remote_preference(id INTEGER PRIMARY KEY CHECK(id=1),restore INTEGER NOT NULL,error TEXT,local_port INTEGER,external_port INTEGER);INSERT OR IGNORE INTO remote_preference(id,restore,error) VALUES(1,0,NULL)").map_err(err)?;
    for column in ["local_port", "external_port"] {
        let present = db
            .query_row(
                "SELECT 1 FROM pragma_table_info('remote_preference') WHERE name=?",
                [column],
                |_| Ok(()),
            )
            .optional()
            .map_err(err)?
            .is_some();
        if !present {
            db.execute_batch(&format!(
                "ALTER TABLE remote_preference ADD COLUMN {column} INTEGER"
            ))
            .map_err(err)?;
        }
    }
    Ok(())
}
pub(super) fn read(db: &Connection) -> Result<(bool, Option<String>)> {
    schema(db)?;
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
pub(super) fn ports(db: &Connection) -> Result<(Option<u16>, Option<u16>)> {
    schema(db)?;
    let port = |v: Option<i64>| v.and_then(|p| u16::try_from(p).ok()).filter(|p| *p != 0);
    db.query_row(
        "SELECT local_port,external_port FROM remote_preference WHERE id=1",
        [],
        |r| Ok((port(r.get(0)?), port(r.get(1)?))),
    )
    .map_err(err)
}
pub(super) fn save_ports(db: &Connection, local: u16, external: Option<u16>) -> Result<()> {
    schema(db)?;
    db.execute(
        "UPDATE remote_preference SET local_port=?,external_port=COALESCE(?,external_port) WHERE id=1",
        params![local, external],
    )
    .map_err(err)?;
    Ok(())
}
