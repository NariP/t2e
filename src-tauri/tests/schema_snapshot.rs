use rusqlite::Connection;
use t2e::{
    profile::ProfileRoot,
    workspace::{migrations, model},
};

const SNAPSHOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/schema.sql");

fn schema(db: &Connection) -> String {
    let mut query = db
        .prepare(
            "SELECT sql FROM main.sqlite_schema
             WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT GLOB '*_fts_*'
             ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name",
        )
        .unwrap();
    let statements: Vec<String> = query
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(|row| row.unwrap())
        .collect();
    format!("{};\n", statements.join(";\n"))
}

#[test]
fn fresh_workspace_schema_matches_the_checked_in_snapshot() {
    let historical = tempfile::tempdir().unwrap();
    let mut upgraded = Connection::open(historical.path().join("workspace.sqlite3")).unwrap();
    assert_eq!(migrations::version(&upgraded).unwrap(), 0);
    migrations::apply(&mut upgraded, historical.path(), migrations::MIGRATIONS).unwrap();
    assert_eq!(migrations::version(&upgraded).unwrap(), migrations::LATEST);
    let migrated_schema = schema(&upgraded);
    if std::env::var_os("T2E_UPDATE_SCHEMA").is_some() {
        std::fs::write(SNAPSHOT, &migrated_schema).unwrap();
        return;
    }
    let snapshot = std::fs::read_to_string(SNAPSHOT).unwrap();
    assert!(
        migrated_schema == snapshot,
        "src-tauri/schema.sql is out of date. Run the schema_snapshot test with T2E_UPDATE_SCHEMA=1, then run node scripts/schema-guard.mjs."
    );

    let fresh = tempfile::tempdir().unwrap();
    let bootstrapped = model::database(fresh.path()).unwrap();
    assert_eq!(
        migrations::version(&bootstrapped).unwrap(),
        migrations::LATEST
    );
    assert_eq!(schema(&bootstrapped), migrated_schema);
    assert!(!fresh
        .path()
        .join("backups/workspace.pre-v3.sqlite3")
        .exists());
    assert_eq!(
        bootstrapped
            .query_row("PRAGMA media_store.user_version", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(bootstrapped
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM spaces WHERE id='today')",
            [],
            |row| row.get::<_, bool>(0)
        )
        .unwrap());
}

#[test]
fn empty_workspace_retries_with_the_attachment_database_already_initialized() {
    let root = tempfile::tempdir().unwrap();
    let media_path = root.path().join("media.sqlite3");
    let media = Connection::open(&media_path).unwrap();
    media
        .execute_batch(include_str!("../media-schema.sql"))
        .unwrap();
    media.pragma_update(None, "user_version", 1).unwrap();
    Connection::open(root.path().join("workspace.sqlite3")).unwrap();
    let db = model::database(root.path()).unwrap();
    assert_eq!(migrations::version(&db).unwrap(), migrations::LATEST);
    assert!(!root
        .path()
        .join("backups/workspace.pre-v3.sqlite3")
        .exists());
}

#[test]
fn missing_workspace_surfaces_detached_attachments_as_a_startup_failure() {
    let root = tempfile::tempdir().unwrap();
    ProfileRoot(root.path().to_path_buf())
        .write("onboarding", &serde_json::json!({ "language": "en" }))
        .unwrap();
    let media_path = root.path().join("media.sqlite3");
    let media = Connection::open(&media_path).unwrap();
    media
        .execute_batch(include_str!("../media-schema.sql"))
        .unwrap();
    media.pragma_update(None, "user_version", 1).unwrap();
    media
        .execute(
            "INSERT INTO media_objects(digest,size,created_at) VALUES('fixture',4,1)",
            [],
        )
        .unwrap();
    media
        .execute(
            "INSERT INTO media_chunks(digest,sequence,data) VALUES('fixture',0,x'01020304')",
            [],
        )
        .unwrap();
    let Err(error) = ProfileRoot::start(root.path().to_path_buf()) else {
        panic!("A profile with detached attachments must fail during startup");
    };
    let failure = migrations::explain(root.path(), &error);
    assert!(failure
        .message
        .contains("Attachments already exist and were preserved."));
    assert!(failure.backup.is_none());
    let db = Connection::open(root.path().join("workspace.sqlite3")).unwrap();
    assert_eq!(migrations::version(&db).unwrap(), 0);
    assert_eq!(
        media
            .query_row(
                "SELECT data FROM media_chunks WHERE digest='fixture'",
                [],
                |row| row.get::<_, Vec<u8>>(0)
            )
            .unwrap(),
        [1, 2, 3, 4]
    );
}
