use rusqlite::{Connection, OpenFlags, Result};
use std::path::Path;

pub(crate) fn open(path: impl AsRef<Path>) -> Result<Connection> {
    open_with_flags(path, OpenFlags::default())
}

pub(crate) fn open_with_flags(path: impl AsRef<Path>, flags: OpenFlags) -> Result<Connection> {
    #[cfg(test)]
    TEST_OPENS.with(|count| count.set(count.get() + 1));
    t2e_worker::storage::prepare();
    let db = configure(Connection::open_with_flags(path, flags)?);
    crate::clock::follow_in_sql(&db)?;
    Ok(db)
}

fn configure(db: Connection) -> Connection {
    #[cfg(test)]
    crate::sqlite_trace::attach(&db);
    db
}

pub(crate) fn vault(path: impl AsRef<Path>) -> std::result::Result<Connection, String> {
    let db = open(path).map_err(crate::err)?;
    t2e_worker::storage::upgrade_to_v1(&db, |tx| {
        use crate::workspace::legacy_baseline::other_files::{BROWSER_LOGINS, VAULT};
        tx.execute_batch(VAULT).map_err(crate::err)?;
        tx.execute_batch(BROWSER_LOGINS).map_err(crate::err)
    })?;
    Ok(db)
}

pub(crate) fn read_vault(path: impl AsRef<Path>) -> std::result::Result<Connection, String> {
    let db = open_with_flags(path, t2e_worker::storage::READ_ONLY).map_err(crate::err)?;
    t2e_worker::storage::configure_reader(&db)?;
    Ok(db)
}

#[cfg(test)]
thread_local! {
    static TEST_OPENS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
#[used]
#[cfg_attr(target_vendor = "apple", link_section = "__DATA,__mod_init_func")]
#[cfg_attr(not(target_vendor = "apple"), link_section = ".init_array")]
static PREPARE_BEFORE_TESTS: extern "C" fn() = {
    extern "C" fn prepare() {
        t2e_worker::storage::prepare();
    }
    prepare
};

#[cfg(test)]
#[test]
fn sqlite_keeps_no_memory_counters_so_threads_do_not_queue_on_one_lock() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE kept(body); INSERT INTO kept VALUES(zeroblob(200000));")
        .unwrap();
    let (mut used, mut peak) = (0, 0);
    let code = unsafe {
        rusqlite::ffi::sqlite3_status(
            rusqlite::ffi::SQLITE_STATUS_MEMORY_USED,
            &mut used,
            &mut peak,
            0,
        )
    };
    assert_eq!((code, used, peak), (rusqlite::ffi::SQLITE_OK, 0, 0));
}

#[cfg(test)]
pub(crate) fn count_opens(action: impl FnOnce()) -> usize {
    TEST_OPENS.with(|count| count.set(0));
    action();
    TEST_OPENS.with(std::cell::Cell::get)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    fn version(db: &Connection) -> i64 {
        t2e_worker::storage::version(db).unwrap()
    }

    #[test]
    fn s6_an_old_vault_gets_a_version_and_keeps_its_rows() {
        let root = tempfile::tempdir().unwrap();
        let vault_path = root.path().join("vault.sqlite");
        let db = open(&vault_path).unwrap();
        use crate::workspace::legacy_baseline::other_files::*;
        db.execute_batch(VAULT).unwrap();
        db.execute(
            "INSERT INTO secrets(id,ciphertext) VALUES('sample',?1)",
            params![&b"fixture-data"[..]],
        )
        .unwrap();
        drop(db);
        assert_eq!(version(&read_vault(&vault_path).unwrap()), 0);
        let db = vault(&vault_path).unwrap();
        assert_eq!(version(&db), 1);
        assert_eq!(
            db.query_row(
                "SELECT ciphertext FROM secrets WHERE id='sample'",
                [],
                |r| r.get::<_, Vec<u8>>(0)
            )
            .unwrap(),
            b"fixture-data"
        );
        assert!(db.execute("INSERT INTO browser_logins(id,org,origin,label) VALUES('orphan','org','example.invalid','Synthetic')", []).is_err());
    }

    #[test]
    fn s6_orphaned_legacy_vault_is_left_byte_for_byte_unchanged() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("vault.sqlite");
        let db = open(&path).unwrap();
        use crate::workspace::legacy_baseline::other_files::*;
        db.pragma_update(None, "foreign_keys", false).unwrap();
        db.execute_batch(VAULT).unwrap();
        db.execute_batch(BROWSER_LOGINS).unwrap();
        db.execute("INSERT INTO browser_logins(id,org,origin,label) VALUES('orphan','org','example.invalid','Synthetic')", []).unwrap();
        drop(db);
        let prior = std::fs::read(&path).unwrap();
        assert!(vault(&path).unwrap_err().contains("missing row"));
        assert_eq!(std::fs::read(&path).unwrap(), prior);
        assert_eq!(version(&read_vault(&path).unwrap()), 0);
    }
}
