use t2e::workspace::{migrations, model};

const SNAPSHOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/schema.sql");

fn fresh_schema() -> String {
    let root = tempfile::tempdir().unwrap();
    let db = model::database(root.path()).unwrap();
    assert_eq!(migrations::version(&db).unwrap(), migrations::LATEST);
    let mut query = db
        .prepare(
            "SELECT sql FROM sqlite_schema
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
    let actual = fresh_schema();
    if std::env::var_os("T2E_UPDATE_SCHEMA").is_some() {
        std::fs::write(SNAPSHOT, &actual).unwrap();
        return;
    }
    let expected = std::fs::read_to_string(SNAPSHOT).unwrap_or_default();
    assert!(
        actual == expected,
        "src-tauri/schema.sql is out of date. Run the schema_snapshot test with T2E_UPDATE_SCHEMA=1, then run node scripts/schema-guard.mjs."
    );
}
