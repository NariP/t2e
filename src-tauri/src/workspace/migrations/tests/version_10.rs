use super::*;

#[test]
fn s3b_migration_v10_preserves_inbox_watch_sync_as_a_flag() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 9);
    db.execute("INSERT INTO inbox_watch_sync(bot) VALUES('a')", [])
        .unwrap();
    s3b_apply(&mut db, &root, 10);
    assert_s3b_flag(
        &db,
        "inbox_watch_sync",
        "bot_renderer_settings",
        "bot",
        "watch_synced",
        "'a'",
    );
}

#[test]
fn external_defaults_match_snapshot() {
    for fresh in [false, true] {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        if fresh {
            db.execute_batch(include_str!("../../../../schema.sql"))
                .unwrap();
        } else {
            db.execute_batch("CREATE TABLE remote_preference(id INTEGER PRIMARY KEY,restore INTEGER NOT NULL,error TEXT,local_port INTEGER,external_port INTEGER) STRICT; INSERT INTO remote_preference(id,restore) VALUES(1,1);").unwrap();
            let super::super::Up::Sql(sql) = super::super::MIGRATIONS
                .iter()
                .find(|m| m.version == 10)
                .expect("missing migration 10")
                .up
            else {
                panic!()
            };
            db.execute_batch(sql).unwrap();
        }
        db.execute_batch("INSERT OR IGNORE INTO remote_preference(id,restore) VALUES(1,0)")
            .unwrap();
        assert_eq!(db.query_row("SELECT restore,external_restore,external_error,funnel_local_port FROM remote_preference WHERE id=1",[],|r|Ok((r.get::<_,bool>(0)?,r.get::<_,bool>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,Option<u16>>(3)?))).unwrap(),(!fresh,false,None,None));
    }
}
