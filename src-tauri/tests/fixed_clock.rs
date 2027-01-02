use t2e::workspace::model;

const HELD: i64 = 1_781_492_400;

#[test]
fn a_held_clock_is_what_database_queries_and_column_defaults_read_until_it_is_moved() {
    t2e::clock::hold_at(HELD);
    let profile = tempfile::tempdir().unwrap();
    let mut db = model::database(profile.path()).unwrap();
    let database_clock = |db: &rusqlite::Connection| -> i64 {
        db.query_row("SELECT unixepoch()", [], |row| row.get(0))
            .unwrap()
    };
    assert_eq!(database_clock(&db), HELD);
    let thread = model::mutate(
        &mut db,
        serde_json::from_value(
            serde_json::json!({"kind":"newThread","space":"today","title":"Clock"}),
        )
        .unwrap(),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    db.execute(
        "INSERT INTO messages(thread_id,role,body) VALUES(?,'user','stamped by the column default')",
        [&thread],
    )
    .unwrap();
    let stamped: i64 = db
        .query_row(
            "SELECT created_at FROM messages WHERE thread_id=?",
            [&thread],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stamped, HELD);
    t2e::clock::hold_at(HELD + 90);
    assert_eq!(database_clock(&db), HELD + 90);
    let later = model::database(profile.path()).unwrap();
    assert_eq!(database_clock(&later), HELD + 90);
}
