use super::media::*;
use rusqlite::Connection;
use std::io::Cursor;
use tempfile::tempdir;
fn profile() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,draft TEXT,archived INTEGER);CREATE TABLE messages(id INTEGER PRIMARY KEY, thread TEXT REFERENCES threads(id) ON DELETE CASCADE, role TEXT, body TEXT,feedback TEXT);CREATE TABLE deliveries(request TEXT PRIMARY KEY,thread TEXT REFERENCES threads(id) ON DELETE CASCADE,text TEXT,state TEXT);INSERT INTO threads VALUES('a','one','',0),('b','two','',0);").unwrap();
    setup(&conn).unwrap();
    conn
}
#[test]
fn deleting_archived_thread_preserves_referenced_blob_and_original() {
    let mut conn = profile();
    let fixture = tempdir().unwrap();
    let original = fixture.path().join("input.png");
    std::fs::write(&original, b"shared").unwrap();
    for id in ["a", "b"] {
        store(
            &mut conn,
            id,
            "same.png",
            std::fs::File::open(&original).unwrap(),
        )
        .unwrap();
    }
    let extra = store(&mut conn, "a", "mine.png", Cursor::new(b"unique")).unwrap();
    conn.execute("UPDATE threads SET archived=1 WHERE id='a'", [])
        .unwrap();
    let selection = archived(&conn).unwrap();
    assert_eq!(selection.len(), 1);
    let preview = plan_sessions(&conn, &["a".into()]).unwrap();
    assert_eq!(
        preview
            .attachments
            .iter()
            .map(|v| v.name.as_str())
            .collect::<Vec<_>>(),
        ["mine.png"]
    );
    erase(&mut conn, &preview).unwrap();
    assert!(archived(&conn).unwrap().is_empty());
    let b = list(&conn, "b").unwrap();
    assert_eq!(read_chunk(&conn, "b", &b[0].digest, 0).unwrap(), b"shared");
    assert!(read_chunk(&conn, "b", &extra.digest, 0).is_err());
    assert!(original.exists());
}
#[test]
fn new_references_invalidate_confirmation_and_active_sessions_cannot_be_removed() {
    let mut conn = profile();
    assert!(plan_sessions(&conn, &["a".into()]).is_err());
    store(&mut conn, "a", "mine.png", Cursor::new(b"data")).unwrap();
    conn.execute("UPDATE threads SET archived=1 WHERE id='a'", [])
        .unwrap();
    let plan = plan_sessions(&conn, &["a".into()]).unwrap();
    store(&mut conn, "b", "also.png", Cursor::new(b"data")).unwrap();
    assert!(erase(&mut conn, &plan).is_err());
    assert_eq!(list(&conn, "a").unwrap().len(), 1);
    assert!(store(&mut conn, "a", "new.png", Cursor::new(b"no")).is_err());
}
#[test]
fn media_chunks_and_names_are_scoped_and_deduplicated() {
    let mut conn = profile();
    let bytes = vec![42; CHUNK + 11];
    let media = store(&mut conn, "a", "photo.png", Cursor::new(&bytes)).unwrap();
    store(&mut conn, "a", "photo.png", Cursor::new(&bytes)).unwrap();
    assert_eq!(list(&conn, "a").unwrap().len(), 1);
    assert_eq!(
        read_chunk(&conn, "a", &media.digest, 0).unwrap().len(),
        CHUNK
    );
    assert_eq!(read_chunk(&conn, "a", &media.digest, 1).unwrap().len(), 11);
    assert!(read_chunk(&conn, "b", &media.digest, 0).is_err());
    assert!(store(&mut conn, "a", "../project.png", Cursor::new(&bytes)).is_err());
    assert!(read_chunk(&conn, "a", &media.digest, 2).is_err());
}

#[test]
fn usage_includes_live_text_and_counts_shared_bytes_once() {
    let mut db = profile();
    for id in ["a", "b"] {
        store(&mut db, id, "shared.png", Cursor::new(b"01234567")).unwrap();
    }
    db.execute(
        "INSERT INTO messages(thread,role,body,feedback) VALUES ('a','assistant','한글','')",
        [],
    )
    .unwrap();
    assert_eq!(usage(&db).unwrap(), (12, 8));
}
#[test]
fn running_delivery_keeps_archived_thread_out_of_cleanup() {
    let db = profile();
    db.execute(
        "INSERT INTO deliveries VALUES('request','a','work','submitted')",
        [],
    )
    .unwrap();
    db.execute("UPDATE threads SET archived=1", []).unwrap();
    assert!(plan_sessions(&db, &["a".into()]).is_err());
}
