use rusqlite::{params, Connection};
type Result<T> = std::result::Result<T, String>;
use crate::err;
pub(crate) fn start(db: &Connection) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO remote_preference(id,restore,error) VALUES(1,0,NULL)",
        [],
    )
    .map_err(err)?;
    Ok(())
}
pub(super) fn read(db: &Connection) -> Result<(bool, Option<String>)> {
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
    let port = |v: Option<i64>| v.and_then(|p| u16::try_from(p).ok()).filter(|p| *p != 0);
    db.query_row(
        "SELECT local_port,external_port FROM remote_preference WHERE id=1",
        [],
        |r| Ok((port(r.get(0)?), port(r.get(1)?))),
    )
    .map_err(err)
}
pub(super) fn save_ports(db: &Connection, local: u16, external: Option<u16>) -> Result<()> {
    db.execute(
        "UPDATE remote_preference SET local_port=?,external_port=COALESCE(?,external_port) WHERE id=1",
        params![local, external],
    )
    .map_err(err)?;
    Ok(())
}

pub(super) fn external(db: &Connection) -> Result<(bool, Option<String>, Option<u16>)> {
    db.query_row("SELECT external_restore,external_error,funnel_local_port FROM remote_preference WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get::<_,Option<i64>>(2)?.and_then(|p|u16::try_from(p).ok()).filter(|p|*p!=0)))).map_err(err)
}
pub(super) fn set_external(db: &Connection, enabled: bool, connected: bool) -> Result<()> {
    if enabled && !connected && !external(db)?.0 {
        return Err("Enable external connection before choosing automatic restoration.".into());
    }
    db.execute(
        "UPDATE remote_preference SET external_restore=?,external_error=NULL WHERE id=1",
        [enabled],
    )
    .map_err(err)?;
    Ok(())
}
pub(super) fn funnel_port(db: &Connection, port: u16) -> Result<()> {
    db.execute(
        "UPDATE remote_preference SET funnel_local_port=? WHERE id=1",
        [port],
    )
    .map_err(err)?;
    Ok(())
}
pub(super) fn external_failure(db: &Connection, message: &str) -> Result<()> {
    db.execute(
        "UPDATE remote_preference SET external_error=? WHERE id=1 AND external_restore=1",
        [message],
    )
    .map_err(err)?;
    Ok(())
}
