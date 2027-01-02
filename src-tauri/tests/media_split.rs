use rusqlite::{params, Connection};
use std::{fs, path::Path};
use t2e::workspace::{migrations, model};

fn old_profile(root: &Path) -> String {
    let mut db = Connection::open(root.join("workspace.sqlite3")).unwrap();
    let before = migrations::MIGRATIONS
        .iter()
        .position(|step| step.name == "split_attachments")
        .unwrap();
    migrations::apply(&mut db, root, &migrations::MIGRATIONS[..before]).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('fixture','project','Fixture','personal');
        INSERT INTO threads(id,space_id,title) VALUES('first','fixture','First'),('second','fixture','Second');").unwrap();
    let bytes = b"Synthetic attachment bytes";
    use sha2::{Digest, Sha256};
    let digest = format!("{:x}", Sha256::digest(bytes));
    db.execute(
        "INSERT INTO media_objects(digest,size) VALUES(?1,?2)",
        params![digest, bytes.len() as i64],
    )
    .unwrap();
    db.execute(
        "INSERT INTO media_chunks(digest,sequence,data) VALUES(?1,0,?2)",
        params![digest, &bytes[..]],
    )
    .unwrap();
    db.execute("INSERT INTO media_links(thread_id,digest,name) VALUES('first',?1,'fixture.png'),('second',?1,'fixture.png')", [&digest]).unwrap();
    digest
}

#[test]
fn s7_migrated_profile_keeps_links_and_moves_attachment_bytes() {
    let root = tempfile::tempdir().unwrap();
    let digest = old_profile(root.path());
    let db = model::database(root.path()).unwrap();
    assert_eq!(migrations::version(&db).unwrap(), migrations::LATEST);
    let media = Connection::open(root.path().join("media.sqlite3")).unwrap();
    let data: Vec<u8> = media
        .query_row(
            "SELECT data FROM media_chunks WHERE digest=?1",
            [&digest],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(data, b"Synthetic attachment bytes");
    assert_eq!(
        db.query_row("SELECT count(*) FROM media_links", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert!(!db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM main.sqlite_schema WHERE name='media_chunks')",
            [],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
    assert!(root
        .path()
        .join("backups/workspace.pre-v3.sqlite3")
        .is_file());
}

#[test]
fn s7_workspace_backup_contains_a_matching_pair() {
    let root = tempfile::tempdir().unwrap();
    let digest = old_profile(root.path());
    let db = model::database(root.path()).unwrap();
    let saved = root.path().join("snapshot.sqlite3");
    migrations::write_backup(&db, &saved).unwrap();
    let workspace = Connection::open(saved).unwrap();
    assert_eq!(
        workspace
            .query_row("SELECT count(*) FROM media_links", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        2
    );
    let media = Connection::open(root.path().join("snapshot.sqlite3.media.sqlite3")).unwrap();
    assert_eq!(
        media
            .query_row(
                "SELECT data FROM media_chunks WHERE digest=?",
                [digest],
                |r| r.get::<_, Vec<u8>>(0)
            )
            .unwrap(),
        b"Synthetic attachment bytes"
    );
}

#[test]
fn s7_restoring_a_pair_copies_verified_attachments_before_replacing_the_workspace() {
    let source = tempfile::tempdir().unwrap();
    let digest = old_profile(source.path());
    let source_db = model::database(source.path()).unwrap();
    let destination = tempfile::tempdir().unwrap();
    let mut destination_db =
        Connection::open(destination.path().join("workspace.sqlite3")).unwrap();
    migrations::apply(
        &mut destination_db,
        destination.path(),
        migrations::MIGRATIONS,
    )
    .unwrap();
    drop(destination_db);
    let saved = destination.path().join("backups/paired.sqlite3");
    fs::create_dir_all(saved.parent().unwrap()).unwrap();
    migrations::write_backup(&source_db, &saved).unwrap();
    fs::write(
        destination.path().join("media.sqlite3"),
        b"broken attachment file",
    )
    .unwrap();
    migrations::restore(destination.path(), &saved).unwrap();
    assert_eq!(
        fs::read(
            destination
                .path()
                .join("backups/workspace.replaced.sqlite3.media.sqlite3")
        )
        .unwrap(),
        b"broken attachment file"
    );
    let target = model::database(destination.path()).unwrap();
    let data: Vec<u8> = target
        .query_row(
            "SELECT data FROM media_store.media_chunks WHERE digest=?",
            [digest],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(data, b"Synthetic attachment bytes");
    assert_eq!(
        target
            .query_row("SELECT count(*) FROM media_links", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        2
    );
}
