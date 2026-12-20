use crate::err;
use rusqlite::{Connection, Transaction, TransactionBehavior};

pub(crate) fn immediate<T>(
    db: &Connection,
    operation: impl FnOnce(&Transaction<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate).map_err(err)?;
    let result = operation(&tx)?;
    tx.commit().map_err(err)?;
    Ok(result)
}
