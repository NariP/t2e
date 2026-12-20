use rusqlite::{Connection, OpenFlags, Result};
use std::path::Path;

pub(crate) fn open(path: impl AsRef<Path>) -> Result<Connection> {
    Connection::open(path).map(configure)
}

pub(crate) fn open_with_flags(path: impl AsRef<Path>, flags: OpenFlags) -> Result<Connection> {
    Connection::open_with_flags(path, flags).map(configure)
}

fn configure(db: Connection) -> Connection {
    #[cfg(test)]
    crate::sqlite_trace::attach(&db);
    db
}
