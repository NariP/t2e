use super::media::*;
use rusqlite::Connection;
use std::io::Cursor;
use tempfile::tempdir;
fn profile() -> (tempfile::TempDir, Connection) {
    let (profile, db) = crate::test_support::profile_database();
    db.execute_batch(
        "INSERT INTO threads(id,space_id,title) VALUES('a','today','one'),('b','today','two');",
    )
    .unwrap();
    (profile, db)
}
#[test]
fn deleting_archived_thread_preserves_referenced_blob_and_original() {
    let (_profile, mut conn) = profile();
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
    let (_profile, mut conn) = profile();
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
    let (_profile, mut conn) = profile();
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
    let (_profile, mut db) = profile();
    for id in ["a", "b"] {
        store(&mut db, id, "shared.png", Cursor::new(b"01234567")).unwrap();
    }
    db.execute(
        "INSERT INTO messages(thread_id,role,body,feedback) VALUES ('a','assistant','한글','')",
        [],
    )
    .unwrap();
    assert_eq!(usage(&db).unwrap(), (12, 8));
}
#[test]
fn running_delivery_keeps_archived_thread_out_of_cleanup() {
    let (_profile, db) = profile();
    db.execute(
        "INSERT INTO deliveries(request,thread_id,text,state) VALUES('request','a','work','submitted')",
        [],
    )
    .unwrap();
    db.execute("UPDATE threads SET archived=1", []).unwrap();
    assert!(plan_sessions(&db, &["a".into()]).is_err());
}

#[test]
fn s7_cleanup_protects_pending_writes_and_keeps_orphans_for_a_day() {
    let (profile, mut db) = profile();
    let bytes = vec![42; 2 * CHUNK + 379];
    let upload = store(&mut db, "a", "shared.png", Cursor::new(&bytes)).unwrap();
    store(&mut db, "b", "shared.png", Cursor::new(&bytes)).unwrap();
    let media = super::media_database::writer(profile.path()).unwrap();
    let now = crate::test_support::NOW;
    media
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
        .unwrap();
    let before_bytes = std::fs::metadata(profile.path().join(super::media_database::FILE))
        .unwrap()
        .len();
    let day = super::media_database::DAY;
    let lock = super::media_database::keep_objects(profile.path()).unwrap();
    assert_eq!(
        super::media_database::collect(profile.path(), &db, now).unwrap(),
        None
    );
    drop(lock);
    media
        .execute(
            "UPDATE media_objects SET unlinked_at=? WHERE digest=?",
            rusqlite::params![now - day, upload.digest],
        )
        .unwrap();
    super::media_database::verify_references(&db).unwrap();
    db.execute("DELETE FROM threads WHERE id='a'", []).unwrap();
    assert_eq!(
        super::media_database::collect(profile.path(), &db, now).unwrap(),
        Some(0)
    );
    assert_eq!(
        read_chunk(&db, "b", &upload.digest, 0).unwrap(),
        &bytes[..CHUNK]
    );
    db.execute("DELETE FROM threads WHERE id='b'", []).unwrap();
    assert_eq!(
        super::media_database::collect(profile.path(), &db, now).unwrap(),
        Some(0)
    );
    assert_eq!(
        super::media_database::collect(profile.path(), &db, now + day - 1).unwrap(),
        Some(0)
    );
    assert_eq!(
        super::media_database::collect(profile.path(), &db, now + day).unwrap(),
        Some(1)
    );
    let rows: i64 = media
        .query_row("SELECT count(*) FROM media_chunks", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 0);
    let after = std::fs::metadata(profile.path().join(super::media_database::FILE))
        .unwrap()
        .len();
    let page_size: i64 = media
        .pragma_query_value(None, "page_size", |row| row.get(0))
        .unwrap();
    let free: i64 = media
        .pragma_query_value(None, "freelist_count", |row| row.get(0))
        .unwrap();
    assert_eq!(free, 0);
    assert!(before_bytes - after >= bytes.len() as u64 - page_size as u64);
}

#[test]
fn s7_export_reads_the_linked_attachment_from_the_second_database() {
    let (profile, mut db) = profile();
    let file = store(&mut db, "a", "preview.png", Cursor::new(b"fixture")).unwrap();
    let root = crate::profile::ProfileRoot(profile.path().to_owned());
    let exported = super::renderer_files::attachment(&root, "today", &file.digest, true).unwrap();
    assert_eq!(exported, "data:image/png;base64,Zml4dHVyZQ==");
    assert!(super::renderer_files::attachment(&root, "another", &file.digest, true).is_err());
}

#[test]
fn s7_a_failed_link_leaves_a_reclaimable_orphan() {
    let (profile, mut db) = profile();
    let mut objects = ObjectWrites::open(&db).unwrap();
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    let bytes = b"Saved before the link";
    assert!(store_in(
        &tx,
        &mut objects,
        "absent",
        "orphan.png",
        Cursor::new(bytes)
    )
    .is_err());
    drop(tx);
    drop(objects);
    let media = super::media_database::writer(profile.path()).unwrap();
    let digest = crate::sha256_hex(bytes);
    let body: Vec<u8> = media
        .query_row(
            "SELECT data FROM media_chunks WHERE digest=?",
            [&digest],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(body, bytes);
    let now = crate::test_support::NOW;
    let day = super::media_database::DAY;
    assert_eq!(
        super::media_database::collect(profile.path(), &db, now).unwrap(),
        Some(0)
    );
    assert_eq!(
        super::media_database::collect(profile.path(), &db, now + day).unwrap(),
        Some(1)
    );
}
