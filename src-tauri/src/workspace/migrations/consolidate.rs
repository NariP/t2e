use super::{rebuild, Result};
use crate::err;
use rusqlite::Transaction;

pub(super) fn flag(
    tx: &Transaction,
    child: &str,
    child_key: &str,
    parent: &str,
    parent_key: &str,
    flag: &str,
) -> Result<()> {
    tx.execute_batch(&format!(
        "ALTER TABLE {parent} ADD COLUMN {flag} INTEGER NOT NULL DEFAULT 0 CHECK({flag} IN (0,1));"
    ))
    .map_err(err)?;
    let old: i64 = tx
        .query_row(&format!("SELECT count(*) FROM {child}"), [], |row| {
            row.get(0)
        })
        .map_err(err)?;
    let transferred = tx.execute(
        &format!("UPDATE {parent} SET {flag}=1 WHERE {parent_key} IN (SELECT {child_key} FROM {child})"),
        [],
    ).map_err(err)?;
    if old != transferred as i64 {
        return Err(format!("{child}: {old} flags found, {transferred} copied."));
    }
    tx.execute_batch(&format!("DROP TABLE {child};"))
        .map_err(err)
}
