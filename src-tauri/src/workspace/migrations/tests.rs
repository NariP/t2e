use super::*;

mod progress;

#[test]
fn version_9_keeps_only_the_latest_saved_skill_metrics() {
    let root = tempfile::tempdir().unwrap();
    let mut db = old(&root);
    apply(&mut db, root.path(), &MIGRATIONS[..8]).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('s','project','Site','team');
 INSERT INTO threads(id,space_id,title) VALUES('tt','s','Thread');
 INSERT INTO messages(id,thread_id,role,body) VALUES(900,'tt','user','fix');
 INSERT INTO prompt_observations VALUES(900,'team','s','fix',1);
 INSERT INTO improvement_proposals(id,org,space_id,pattern,target,patch,reason) VALUES(1,'team','s','fix','skill','a','x'),(2,'team','s','other','skill','b','x');
 INSERT INTO today_proposals VALUES(90,'team','Skill','saved');
 INSERT INTO proposal_data VALUES(90,'team','skill','improvement:1','[]','[]');
 INSERT INTO improvement_verifications(proposal_id,metrics) VALUES(1,'{}'),(2,'{}'),(1,'{ }');").unwrap();
    apply(&mut db, root.path(), MIGRATIONS).unwrap();
    assert_eq!(
        strings(&db, "SELECT metrics FROM improvement_verifications"),
        ["{ }"]
    );
    assert_eq!(strings(&db,"SELECT state||':'||applied_skill||':'||applied_seq FROM improvement_proposals WHERE org IS NOT NULL AND id=1"),["applied:repeat-90:900"]);
    assert!(db
        .execute(
            "INSERT INTO improvement_verifications(proposal_id,metrics) VALUES(1,'{}')",
            []
        )
        .is_err());
    let fresh = tempfile::tempdir().unwrap();
    assert_same(&shape(&db), &shape(&model::database(fresh.path()).unwrap()));
}

mod version_10;
mod version_13;
mod version_14;
mod version_15;
mod version_16;
mod version_17;
mod version_18;
mod version_19;
mod version_2;
mod version_20;
mod version_21;
mod version_22;
mod version_23;
mod version_24;
mod version_25;
mod version_26;
mod version_27;
mod version_4;

const S3B_FIXTURE: &str = "
    INSERT INTO spaces(id,kind,name,org) VALUES('a','bot','One','team'),('b','bot','Two','team');
    INSERT INTO threads(id,space,title) VALUES('a','a','One'),('b','b','Two');
    INSERT INTO inbox_sources(id,org,name,config) VALUES('a','team','One','{}'),('b','team','Two','{}');
    INSERT INTO notices(id,source,external,sender,title,body,place,reply_target,attention,important)
    VALUES (1,'a','one','','','','','',0,0),(2,'b','two','','','','','',0,0);
    INSERT INTO bot_renderer_settings(bot,meta) VALUES('a','{}'),('b','{}');
    INSERT INTO worker_hosts(id,org,name,alias,capabilities) VALUES
        ('a','team','One','one','[]'),('b','team','Two','two','[]');
    INSERT INTO messages(id,thread,role,body) VALUES(1,'a','user','First'),(2,'b','assistant','Second');";

fn s3b_apply(db: &mut Connection, root: &TempDir, through: i64) {
    let steps = fixture_steps();
    let end = steps.partition_point(|migration| migration.version <= through);
    apply_fixture(db, root.path(), &steps[..end]).unwrap();
}

fn step(db: &Connection, migration: &Migration) -> Result<()> {
    apply_batch(db, std::slice::from_ref(migration), Path::new(".")).map_err(|(_, reason)| reason)
}

fn assert_s3c_strict(db: &Connection, table: &str) {
    let strict: bool = db
        .query_row(
            "SELECT strict FROM pragma_table_list WHERE schema='main' AND name=?",
            [table],
            |row| row.get(0),
        )
        .unwrap();
    assert!(strict, "{table} must be STRICT");
}

fn s3b_fixture(root: &TempDir, through: i64) -> Connection {
    let mut db = Connection::open(file(root)).unwrap();
    db.execute_batch(include_str!("../../../tests/fixtures/schema-v1.sql"))
        .unwrap();
    db.execute_batch("PRAGMA user_version=1; PRAGMA foreign_keys=ON;")
        .unwrap();
    s3b_apply(&mut db, root, through);
    db.execute_batch(S3B_FIXTURE).unwrap();
    db
}

fn assert_s3b_flag(
    db: &Connection,
    old_table: &str,
    table: &str,
    key: &str,
    flag: &str,
    first_key: &str,
) {
    let sql = format!("SELECT {flag} FROM {table} ORDER BY {key}");
    assert_eq!(
        db.prepare(&sql)
            .unwrap()
            .query_map([], |row| row.get::<_, i64>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap(),
        [1, 0],
    );
    let remains: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name=?)",
            [old_table],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!remains);
    assert!(db
        .execute(
            &format!("UPDATE {table} SET {flag}=2 WHERE {key}={first_key}"),
            []
        )
        .is_err());
}

#[test]
fn s3b_migrations_v5_to_v12_each_preserve_a_marker_table_as_a_flag() {
    for (version, old_table, old_key, table, key, flag, first_key) in [
        (
            5,
            "thread_handoff",
            "thread",
            "threads",
            "id",
            "handoff",
            "'a'",
        ),
        (
            6,
            "thread_compacted",
            "thread",
            "threads",
            "id",
            "compacted",
            "'a'",
        ),
        (
            7,
            "inbox_archived",
            "notice",
            "notices",
            "id",
            "archived",
            "1",
        ),
        (
            8,
            "inbox_paused",
            "source",
            "inbox_sources",
            "id",
            "paused",
            "'a'",
        ),
        (
            9,
            "inbox_partial",
            "source",
            "inbox_sources",
            "id",
            "partial",
            "'a'",
        ),
        (
            10,
            "inbox_watch_sync",
            "bot",
            "bot_renderer_settings",
            "bot",
            "watch_synced",
            "'a'",
        ),
        (
            11,
            "disabled_workers",
            "id",
            "worker_hosts",
            "id",
            "disabled",
            "'a'",
        ),
        (
            12,
            "inbox_alert_messages",
            "message",
            "messages",
            "id",
            "inbox_alert",
            "1",
        ),
    ] {
        let root = tempdir().unwrap();
        let mut db = s3b_fixture(&root, version - 1);
        db.execute(
            &format!("INSERT INTO {old_table}({old_key}) VALUES({first_key})"),
            [],
        )
        .unwrap();
        s3b_apply(&mut db, &root, version);
        assert_s3b_flag(&db, old_table, table, key, flag, first_key);
    }
}

#[test]
fn s3a_records_queries_on_opened_reopened_and_read_only_workspace_connections() {
    use crate::sqlite_trace::capture;

    let root = tempfile::tempdir().unwrap();
    let db = super::database(root.path()).unwrap();
    let reopened = super::open::reopen(&db, std::time::Duration::ZERO).unwrap();
    let super::open::Reader::Current(reader) = super::open::reader(&file(&root)).unwrap() else {
        panic!("Expected an up-to-date workspace");
    };

    let queries = capture(|| {
        for (sql, connection) in [
            ("SELECT ?1 AS workspace", &db),
            ("SELECT ?1 AS reopened", &reopened),
            ("SELECT ?1 AS read_only", &reader),
        ] {
            connection
                .query_row(sql, ["synthetic binding"], |row| row.get::<_, String>(0))
                .unwrap();
        }
    });
    assert_eq!(
        queries,
        [
            "SELECT ?1 AS workspace",
            "SELECT ?1 AS reopened",
            "SELECT ?1 AS read_only"
        ]
    );
}

use crate::workspace::model;
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};
use tempfile::{tempdir, TempDir};

const LONGER_THAN_ANY_TEST: Duration = Duration::from_secs(100);

fn tell_before_each_rest(resting: std::sync::mpsc::Sender<()>) {
    barrier::TOLD_BEFORE_EACH_REST_IN_THIS_TEST.set(Some(Box::new(move || {
        let _ = resting.send(());
    })));
}

const OLD: &str = "PRAGMA journal_mode=DELETE;
    CREATE TABLE spaces(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),kind TEXT NOT NULL,name TEXT NOT NULL,org TEXT NOT NULL,path TEXT UNIQUE,connected INTEGER NOT NULL DEFAULT 1,memory TEXT NOT NULL DEFAULT '');
    CREATE TABLE threads(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),space TEXT NOT NULL REFERENCES spaces(id),title TEXT NOT NULL,draft TEXT NOT NULL DEFAULT '',archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE messages(id INTEGER PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,role TEXT NOT NULL,body TEXT NOT NULL,rating TEXT NOT NULL DEFAULT '',feedback TEXT NOT NULL DEFAULT '');
    INSERT INTO spaces(id,kind,name,org) VALUES('p','project','P','team');
    INSERT INTO threads(id,space,title) VALUES('t','p','Old');
    INSERT INTO messages(thread,role,body) VALUES('t','user','Earlier');";

pub(super) fn file(root: &TempDir) -> PathBuf {
    root.path()
        .canonicalize()
        .unwrap()
        .join("workspace.sqlite3")
}

fn old(root: &TempDir) -> Connection {
    let db = Connection::open(file(root)).unwrap();
    db.execute_batch(OLD).unwrap();
    db
}

fn saved(root: &TempDir) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(root.path().join("backups"))
        .map(|dir| {
            dir.map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

fn strings(db: &Connection, sql: &str) -> Vec<String> {
    db.prepare(sql)
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn shape(db: &Connection) -> Vec<String> {
    strings(
        db,
        "SELECT 'column '||s.name||' '||c.name||' '||c.type||' '||c.\"notnull\"||' '||coalesce(c.dflt_value,'-')||' '||c.pk
           FROM sqlite_schema s JOIN pragma_table_info(s.name) c WHERE s.type='table'
         UNION ALL SELECT 'index '||s.name||' '||i.\"unique\"||' '||i.partial||' '||(SELECT group_concat(coalesce(name,'expr')) FROM pragma_index_info(i.name))
           FROM sqlite_schema s JOIN pragma_index_list(s.name) i WHERE s.type='table'
         UNION ALL SELECT 'key '||s.name||' '||f.\"from\"||' '||f.\"table\"||' '||f.on_delete
           FROM sqlite_schema s JOIN pragma_foreign_key_list(s.name) f WHERE s.type='table'
         UNION ALL SELECT 'trigger '||name||' '||tbl_name FROM sqlite_schema WHERE type='trigger'
         ORDER BY 1",
    )
}

fn assert_same(found: &[String], expected: &[String]) {
    let only = |left: &[String], right: &[String]| {
        left.iter()
            .filter(|item| !right.contains(item))
            .cloned()
            .collect::<Vec<_>>()
    };
    assert_eq!(only(found, expected), Vec::<String>::new());
    assert_eq!(only(expected, found), Vec::<String>::new());
}

fn add(version: i64, up: Up) -> Migration {
    Migration {
        version,
        name: "sample",
        destructive: false,
        rebuilds: false,
        up,
    }
}

#[test]
fn versions_start_at_one_and_have_no_gaps() {
    let versions: Vec<i64> = MIGRATIONS.iter().map(|m| m.version).collect();
    assert_eq!(versions, (1..=LATEST).collect::<Vec<_>>());
}

#[test]
fn an_empty_profile_opens_at_the_latest_version_without_a_backup() {
    let root = tempdir().unwrap();
    let db = model::database(root.path()).unwrap();
    assert_eq!(version(&db).unwrap(), LATEST);
    assert!(saved(&root).is_empty());
    assert!(!model::table_exists(&db, "browser_publications").unwrap());
}

#[test]
fn old_and_v1_workspaces_reach_the_shape_of_a_new_one() {
    let fresh = tempdir().unwrap();
    let expected = shape(&model::database(fresh.path()).unwrap());
    let beta = tempdir().unwrap();
    drop(old(&beta));
    let db = model::database(beta.path()).unwrap();
    assert_eq!(version(&db).unwrap(), LATEST);
    assert_same(&shape(&db), &expected);
    assert_eq!(strings(&db, "SELECT body FROM messages"), ["Earlier"]);

    let v1 = tempdir().unwrap();
    let db = Connection::open(file(&v1)).unwrap();
    db.execute_batch(include_str!("../../../tests/fixtures/schema-v1.sql"))
        .unwrap();
    db.pragma_update(None, "user_version", 1).unwrap();
    drop(db);
    let db = model::database(v1.path()).unwrap();
    assert_eq!(version(&db).unwrap(), LATEST);
    assert_same(&shape(&db), &expected);
}

#[test]
fn a_used_workspace_is_backed_up_once_before_its_first_version() {
    let root = tempdir().unwrap();
    let before = old(&root);
    drop(before);
    drop(model::database(root.path()).unwrap());
    assert_eq!(
        saved(&root),
        ["workspace.pre-v1.sqlite3", "workspace.pre-v3.sqlite3"]
    );
    let path = root.path().join("backups/workspace.pre-v1.sqlite3");
    assert_eq!(path.metadata().unwrap().permissions().mode() & 0o077, 0);
    let copy = Connection::open(&path).unwrap();
    assert_eq!(version(&copy).unwrap(), 0);
    assert_eq!(strings(&copy, "SELECT body FROM messages"), ["Earlier"]);
    copy.execute_batch("UPDATE messages SET body='first backup'")
        .unwrap();
    drop(copy);

    let retry = tempdir().unwrap();
    drop(old(&retry));
    let retry_backups = retry.path().join("backups");
    fs::create_dir(&retry_backups).unwrap();
    let retry_path = retry_backups.join("workspace.pre-v1.sqlite3");
    fs::copy(&path, &retry_path).unwrap();
    drop(model::database(retry.path()).unwrap());
    let copy = Connection::open(retry_path).unwrap();
    assert_eq!(
        strings(&copy, "SELECT body FROM messages"),
        ["first backup"]
    );
}

#[test]
fn a_newer_workspace_is_refused_and_its_file_is_left_alone() {
    let root = tempdir().unwrap();
    let db = old(&root);
    db.pragma_update(None, "user_version", LATEST + 1).unwrap();
    drop(db);
    let before = fs::read(file(&root)).unwrap();
    let reason = model::database(root.path()).unwrap_err();
    assert!(reason.contains("a newer version"), "{reason}");
    assert!(reader(&file(&root)).is_err());
    assert!(is_behind(&file(&root)).is_err());
    assert_eq!(fs::read(file(&root)).unwrap(), before);
    assert!(!root.path().join("workspace.sqlite3-wal").exists());
    assert!(saved(&root).is_empty());
}

#[test]
fn two_connections_apply_each_migration_once() {
    static RUNS: AtomicUsize = AtomicUsize::new(0);
    static CONNECTIONS_THAT_MET_THE_LOCK: AtomicUsize = AtomicUsize::new(0);
    const CONNECTIONS: usize = 4;
    thread_local! {
        static THIS_CONNECTION_MET_THE_LOCK: std::cell::Cell<bool> =
            const { std::cell::Cell::new(false) };
    }
    fn keep_trying_while_locked(_: i32) -> bool {
        if !THIS_CONNECTION_MET_THE_LOCK.replace(true) {
            CONNECTIONS_THAT_MET_THE_LOCK.fetch_add(1, Ordering::SeqCst);
        }
        std::thread::yield_now();
        true
    }
    fn count(tx: &Transaction) -> Result<()> {
        RUNS.fetch_add(1, Ordering::SeqCst);
        crate::test_support::until_true("every other connection to meet the lock", || {
            CONNECTIONS_THAT_MET_THE_LOCK.load(Ordering::SeqCst) == CONNECTIONS - 1
        });
        tx.execute_batch("CREATE TABLE once(id INTEGER)")
            .map_err(err)
    }
    let root = tempdir().unwrap();
    let setup = Connection::open(file(&root)).unwrap();
    setup
        .execute_batch("PRAGMA journal_mode=WAL; PRAGMA user_version=1")
        .unwrap();
    std::thread::scope(|scope| {
        for _ in 0..CONNECTIONS {
            scope.spawn(|| {
                let mut db = Connection::open(file(&root)).unwrap();
                db.busy_handler(Some(keep_trying_while_locked)).unwrap();
                apply(&mut db, root.path(), &[add(2, Up::Run(count))]).unwrap();
            });
        }
    });
    assert_eq!(RUNS.load(Ordering::SeqCst), 1);
    assert_eq!(
        CONNECTIONS_THAT_MET_THE_LOCK.load(Ordering::SeqCst),
        CONNECTIONS - 1
    );
    assert_eq!(version(&setup).unwrap(), 2);
}

#[test]
fn a_failed_migration_keeps_the_version_and_schema_and_names_the_backup() {
    let root = tempdir().unwrap();
    let mut db = old(&root);
    db.pragma_update(None, "user_version", 1).unwrap();
    let before = shape(&db);
    let failing = Migration {
        destructive: true,
        ..add(2, Up::Sql("CREATE TABLE half(id); DROP TABLE missing;"))
    };
    let reason = apply(&mut db, root.path(), &[failing]).unwrap_err();
    for part in ["Version 2", "sample", "missing", "workspace.pre-v2.sqlite3"] {
        assert!(reason.contains(part), "{part}: {reason}");
    }
    assert_eq!(version(&db).unwrap(), 1);
    assert_eq!(shape(&db), before);
}

#[test]
fn an_upgrade_that_rewrites_data_is_backed_up_once_and_replaces_the_previous_backup() {
    let drops = |version, sql| Migration {
        destructive: true,
        ..add(version, Up::Sql(sql))
    };
    let root = tempdir().unwrap();
    let mut db = old(&root);
    db.pragma_update(None, "user_version", 1).unwrap();
    apply_fixture(
        &mut db,
        root.path(),
        &[add(3, Up::Sql("CREATE TABLE a(id)"))],
    )
    .unwrap();
    assert!(saved(&root).is_empty(), "nothing is rewritten");

    let broken = [drops(4, "DROP TABLE a"), drops(5, "DROP TABLE missing")];
    assert!(apply_fixture(&mut db, root.path(), &broken).is_err());
    assert_eq!(version(&db).unwrap(), 3);
    let fixed = [drops(4, "DROP TABLE a"), drops(5, "CREATE TABLE b(id)")];
    apply_fixture(&mut db, root.path(), &fixed).unwrap();
    assert_eq!(
        saved(&root),
        ["workspace.pre-v4-retry.sqlite3", "workspace.pre-v4.sqlite3"],
    );
    let copy = Connection::open(root.path().join("backups/workspace.pre-v4.sqlite3")).unwrap();
    assert!(model::table_exists(&copy, "a").unwrap());
    drop(copy);
    let copy =
        Connection::open(root.path().join("backups/workspace.pre-v4-retry.sqlite3")).unwrap();
    assert_eq!(version(&copy).unwrap(), 3);
    assert!(model::table_exists(&copy, "a").unwrap());
    drop(copy);

    fs::write(root.path().join("backups/workspace.pre-v1.sqlite3"), "kept").unwrap();
    apply_fixture(&mut db, root.path(), &[drops(6, "DROP TABLE b")]).unwrap();
    assert_eq!(
        saved(&root),
        ["workspace.pre-v1.sqlite3", "workspace.pre-v6.sqlite3"]
    );
}

pub(super) fn written_since_backup(root: &TempDir) -> PathBuf {
    let db = old(root);
    fs::create_dir(root.path().join("backups")).unwrap();
    let saved = root.path().join("backups/workspace.pre-v1.sqlite3");
    write_backup(&db, &saved).unwrap();
    enable_wal(&db).unwrap();
    model::configure_connection(&db).unwrap();
    db.execute_batch("UPDATE messages SET body='After'")
        .unwrap();
    drop(db);
    assert!(root.path().join("workspace.sqlite3-wal").exists());
    saved
}

pub(super) fn bodies(path: &Path) -> Vec<String> {
    strings(
        &Connection::open(path).unwrap(),
        "SELECT body FROM messages",
    )
}

#[test]
fn restoring_replaces_the_file_and_its_journal_and_keeps_the_replaced_data() {
    let root = tempdir().unwrap();
    let saved = written_since_backup(&root);
    restore(root.path(), &saved).unwrap();
    assert!(!root.path().join("workspace.sqlite3-wal").exists());
    assert_eq!(bodies(&file(&root)), ["Earlier"]);
    assert_eq!(bodies(&saved), ["Earlier"]);
    assert_eq!(
        bodies(&root.path().join("backups/workspace.replaced.sqlite3")),
        ["After"]
    );
    assert_eq!(
        version(&model::database(root.path()).unwrap()).unwrap(),
        LATEST
    );
}

#[test]
fn a_process_that_opened_the_workspace_cannot_restore_it() {
    let root = tempdir().unwrap();
    drop(old(&root));
    let db = model::database(root.path()).unwrap();
    let saved = root.path().join("backups/workspace.pre-v1.sqlite3");
    let reason = restore(root.path(), &saved).unwrap_err();
    assert!(reason.contains("Restart the app"), "{reason}");
    db.execute_batch("UPDATE messages SET body='After'")
        .unwrap();
    drop(db);
    assert!(restore(root.path(), &saved).is_err());
    assert_eq!(bodies(&file(&root)), ["After"]);

    let read = tempdir().unwrap();
    let mut raw = old(&read);
    apply(&mut raw, read.path(), MIGRATIONS).unwrap();
    let Reader::Current(_open) = reader(&file(&read)).unwrap() else {
        panic!("current")
    };
    let copy = read.path().join("copy.sqlite3");
    write_backup(&raw, &copy).unwrap();
    assert!(restore(read.path(), &copy).is_err());
}

#[test]
fn opens_the_workspace_for_another_test_process() {
    use std::io::{Read, Write};
    let Some(root) = std::env::var_os("T2E_TEST_OPEN_WORKSPACE") else {
        return;
    };
    let _ = std::io::stdin().read(&mut [0]).unwrap();
    open::WAIT_IN_THIS_TEST.set(open::WAIT);
    let found = model::database(Path::new(&root)).and_then(|db| version(&db));
    println!("\nopened {found:?}");
    std::io::stdout().flush().unwrap();
    let _ = std::io::stdin().read(&mut [0]).unwrap();
}

#[test]
fn two_processes_can_open_an_old_workspace_at_the_same_time() {
    use std::{
        io::{BufRead, BufReader, Write},
        process::{Command, Stdio},
    };
    for _ in 0..3 {
        let root = tempdir().unwrap();
        drop(old(&root));
        let mut children: Vec<_> = (0..2)
            .map(|_| {
                Command::new(std::env::current_exe().unwrap())
                    .args([
                        "--exact",
                        "workspace::migrations::tests::opens_the_workspace_for_another_test_process",
                        "--nocapture",
                    ])
                    .env("T2E_TEST_OPEN_WORKSPACE", root.path())
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap()
            })
            .collect();
        for child in &mut children {
            child.stdin.as_mut().unwrap().write_all(b"g").unwrap();
        }
        let results: Vec<String> = children
            .iter_mut()
            .map(|child| {
                BufReader::new(child.stdout.take().unwrap())
                    .lines()
                    .map_while(std::io::Result::ok)
                    .find(|line| line.starts_with("opened"))
                    .unwrap_or_default()
            })
            .collect();
        for child in &mut children {
            drop(child.stdin.take());
            child.wait().unwrap();
        }
        let opened = format!("opened Ok({LATEST})");
        assert_eq!(results, [opened.clone(), opened]);
    }
}

#[test]
fn a_failed_upgrade_rolls_back_the_batch_and_retry_copies_new_legacy_writes() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 1);
    db.execute_batch(
        "INSERT INTO thread_handoff(thread) VALUES('a');
         INSERT INTO thread_compacted(thread) VALUES('b');
         CREATE TRIGGER reject_compaction BEFORE UPDATE ON threads
         WHEN old.id='b' BEGIN SELECT RAISE(ABORT,'fixture rejects compaction'); END;",
    )
    .unwrap();
    let before = shape(&db);
    let error = apply(&mut db, root.path(), MIGRATIONS).unwrap_err();
    assert!(error.contains("fixture rejects compaction"), "{error}");
    assert!(
        error.contains("Version 2") && error.contains("thread_compacted"),
        "{error}"
    );
    assert_eq!(version(&db).unwrap(), 1);
    assert_eq!(shape(&db), before);
    assert_eq!(strings(&db, "SELECT thread FROM thread_handoff"), ["a"]);
    assert_eq!(strings(&db, "SELECT thread FROM thread_compacted"), ["b"]);
    assert_eq!(
        strings(&db, "SELECT body FROM messages ORDER BY id"),
        ["First", "Second"]
    );
    let foreign_keys: bool = db
        .pragma_query_value(None, "foreign_keys", |row| row.get(0))
        .unwrap();
    assert!(foreign_keys);
    drop(db);

    let mut older = Connection::open(file(&root)).unwrap();
    older
        .execute_batch(
            "PRAGMA foreign_keys=ON;
         DROP TRIGGER reject_compaction;
         DELETE FROM thread_handoff WHERE thread='a';
         INSERT INTO thread_handoff(thread) VALUES('b');
         INSERT INTO messages(id,thread,role,body) VALUES(3,'b','user','Saved before retry');",
        )
        .unwrap();
    apply(&mut older, root.path(), MIGRATIONS).unwrap();
    assert_eq!(version(&older).unwrap(), LATEST);
    assert_eq!(
        strings(&older, "SELECT id FROM threads WHERE handoff=1"),
        ["b"]
    );
    assert_eq!(
        strings(&older, "SELECT id FROM threads WHERE compacted=1"),
        ["b"]
    );
    assert_eq!(
        strings(
            &older,
            "SELECT body FROM messages WHERE id=3 AND created_at IS NULL"
        ),
        ["Saved before retry"]
    );

    let backups = root.path().join("backups");
    let original = Connection::open(backups.join("workspace.pre-v2.sqlite3")).unwrap();
    let retry = Connection::open(backups.join("workspace.pre-v2-retry.sqlite3")).unwrap();
    assert_eq!(version(&original).unwrap(), 1);
    assert_eq!(version(&retry).unwrap(), 1);
    assert_eq!(
        strings(&original, "SELECT thread FROM thread_handoff"),
        ["a"]
    );
    assert_eq!(strings(&retry, "SELECT thread FROM thread_handoff"), ["b"]);
    assert_eq!(
        strings(&retry, "SELECT body FROM messages WHERE id=3"),
        ["Saved before retry"]
    );
    assert!(!backups.join("unfinished-upgrade").exists());
}

#[test]
fn migration_batch_does_not_publish_intermediate_schema_versions() {
    let root = tempdir().unwrap();
    let mut db = old(&root);
    db.pragma_update(None, "user_version", 1).unwrap();
    apply(
        &mut db,
        root.path(),
        &[
            add(2, Up::Sql("CREATE TABLE sample(value TEXT)")),
            add(
                3,
                Up::Run(|tx| {
                    assert_eq!(version(tx)?, 1);
                    tx.execute("INSERT INTO sample(value) VALUES('batched')", [])
                        .map_err(err)?;
                    Ok(())
                }),
            ),
        ],
    )
    .unwrap();
    assert_eq!(version(&db).unwrap(), 3);
    assert_eq!(strings(&db, "SELECT value FROM sample"), ["batched"]);
}

#[test]
fn migration_batch_checks_foreign_keys_after_all_steps() {
    let root = tempdir().unwrap();
    let mut db = s3b_fixture(&root, 4);
    let creates_orphan = || Migration {
        rebuilds: true,
        ..add(
            5,
            Up::Sql("INSERT INTO today_message_times(message,at) VALUES(99001,100)"),
        )
    };
    let before = shape(&db);
    let error = apply_fixture(&mut db, root.path(), &[creates_orphan()]).unwrap_err();
    assert!(
        error.contains("1 row(s) point to a missing parent"),
        "{error}"
    );
    assert_eq!(version(&db).unwrap(), 4);
    assert_eq!(shape(&db), before);
    assert!(strings(&db, "SELECT cast(message AS text) FROM today_message_times").is_empty());
    let foreign_keys = |db: &Connection| {
        db.pragma_query_value(None, "foreign_keys", |row| row.get::<_, bool>(0))
            .unwrap()
    };
    assert!(foreign_keys(&db));

    apply_fixture(&mut db, root.path(), &[
        creates_orphan(),
        add(6, Up::Sql("INSERT INTO messages(id,thread,role,body) VALUES(99001,'a','user','Parent restored')")),
    ]).unwrap();
    assert_eq!(version(&db).unwrap(), 6);
    assert!(foreign_keys(&db));
    assert_eq!(broken_references(&db).unwrap(), 0);
}

#[test]
fn retrying_an_unfinished_upgrade_still_names_its_backup() {
    let root = tempdir().unwrap();
    let mut db = old(&root);
    db.pragma_update(None, "user_version", 1).unwrap();
    let list = [
        Migration {
            destructive: true,
            ..add(2, Up::Sql("CREATE TABLE a(id)"))
        },
        add(3, Up::Sql("INSERT INTO missing VALUES(1)")),
    ];
    for expected in ["workspace.pre-v2.sqlite3", "workspace.pre-v2-retry.sqlite3"] {
        let reason = apply_fixture(&mut db, root.path(), &list).unwrap_err();
        assert!(reason.contains(expected), "{reason}");
    }
    assert_eq!(version(&db).unwrap(), 1);

    let beta = tempdir().unwrap();
    let mut db = old(&beta);
    let list = [
        add(1, Up::Sql("CREATE TABLE a(id)")),
        add(2, Up::Sql("INSERT INTO missing VALUES(1)")),
    ];
    for expected in ["workspace.pre-v1.sqlite3", "workspace.pre-v1-retry.sqlite3"] {
        let reason = apply_fixture(&mut db, beta.path(), &list).unwrap_err();
        assert!(reason.contains(expected), "{reason}");
    }
}

#[test]
fn retry_after_an_old_app_writes_preserves_the_original_and_new_work() {
    let root = tempdir().unwrap();
    let mut db = old(&root);
    db.pragma_update(None, "user_version", 1).unwrap();
    let original = root.path().join("backups/workspace.pre-v2.sqlite3");
    let retry = root.path().join("backups/workspace.pre-v2-retry.sqlite3");
    let failing = [Migration {
        destructive: true,
        ..add(2, Up::Sql("DROP TABLE missing"))
    }];

    let error = apply(&mut db, root.path(), &failing).unwrap_err();
    assert!(error.contains("workspace.pre-v2.sqlite3"), "{error}");
    drop(db);

    let older = Connection::open(file(&root)).unwrap();
    older
        .execute("UPDATE messages SET body='Saved by the old app'", [])
        .unwrap();
    drop(older);

    let mut db = Connection::open(file(&root)).unwrap();
    let add_note = || Migration {
        destructive: true,
        ..add(2, Up::Sql("ALTER TABLE messages ADD COLUMN note TEXT"))
    };
    let later_failure = [add_note(), add(3, Up::Sql("DROP TABLE missing"))];
    let error = apply(&mut db, root.path(), &later_failure).unwrap_err();
    assert!(error.contains("workspace.pre-v2-retry.sqlite3"), "{error}");
    let failure = explain(root.path(), &std::io::Error::other(Unavailable(error)));
    assert_eq!(failure.backup.as_deref(), Some(retry.as_path()));
    assert_eq!(bodies(&retry), ["Saved by the old app"]);
    assert_eq!(version(&Connection::open(&retry).unwrap()).unwrap(), 1);
    let error = apply(&mut db, root.path(), &later_failure).unwrap_err();
    assert!(error.contains("workspace.pre-v2-retry.sqlite3"), "{error}");
    let final_step = [add_note(), add(3, Up::Sql("CREATE TABLE completed(id)"))];
    apply(&mut db, root.path(), &final_step).unwrap();

    assert_eq!(version(&db).unwrap(), 3);
    assert_eq!(bodies(&file(&root)), ["Saved by the old app"]);
    assert_eq!(bodies(&original), ["Earlier"]);
    assert_eq!(bodies(&retry), ["Saved by the old app"]);
    assert_eq!(version(&Connection::open(retry).unwrap()).unwrap(), 1);
    assert!(!root.path().join("backups/unfinished-upgrade").exists());
}

#[test]
fn retry_keeps_the_original_when_an_older_app_clears_the_marker() {
    let root = tempdir().unwrap();
    let mut db = old(&root);
    db.pragma_update(None, "user_version", 4).unwrap();
    let failing = [Migration {
        destructive: true,
        ..add(5, Up::Sql("DROP TABLE missing"))
    }];
    apply_fixture(&mut db, root.path(), &failing).unwrap_err();
    drop(db);

    backup::settled(root.path());
    let mut older = Connection::open(file(&root)).unwrap();
    older
        .execute("UPDATE messages SET body='Newer work'", [])
        .unwrap();
    let error = apply_fixture(&mut older, root.path(), &failing).unwrap_err();

    let backups = root.path().join("backups");
    assert_eq!(
        bodies(&backups.join("workspace.pre-v5.sqlite3")),
        ["Earlier"]
    );
    assert_eq!(
        bodies(&backups.join("workspace.pre-v5-retry.sqlite3")),
        ["Newer work"]
    );
    assert!(error.contains("workspace.pre-v5-retry.sqlite3"), "{error}");
}

#[test]
fn upgrading_after_restoring_v0_backs_up_new_work_without_overwriting_the_first_backup() {
    let root = tempdir().unwrap();
    let migrations = [
        add(1, Up::Baseline(crate::workspace::legacy_baseline::run)),
        Migration {
            destructive: true,
            ..add(2, Up::Sql("DROP TABLE missing"))
        },
    ];
    let mut db = old(&root);
    let original = root.path().join("backups/workspace.pre-v1.sqlite3");
    let retry = root.path().join("backups/workspace.pre-v2.sqlite3");
    let first = apply_fixture(&mut db, root.path(), &migrations).unwrap_err();
    assert!(first.contains("workspace.pre-v1.sqlite3"), "{first}");
    assert_eq!(
        version(&db).unwrap(),
        1,
        "the legacy baseline finishes separately"
    );
    drop(db);

    restore(root.path(), &original).unwrap();
    let mut db = Connection::open(file(&root)).unwrap();
    assert_eq!(version(&db).unwrap(), 0);
    db.execute("UPDATE messages SET body='Saved after restoring'", [])
        .unwrap();
    let later = apply_fixture(&mut db, root.path(), &migrations).unwrap_err();
    assert!(later.contains("workspace.pre-v2.sqlite3"), "{later}");
    assert_eq!(version(&db).unwrap(), 1);
    assert_eq!(bodies(&original), ["Earlier"]);
    assert_eq!(bodies(&retry), ["Saved after restoring"]);
    assert_eq!(version(&Connection::open(&retry).unwrap()).unwrap(), 0);

    let retry_error = apply_fixture(&mut db, root.path(), &migrations).unwrap_err();
    assert!(
        retry_error.contains("workspace.pre-v2-retry.sqlite3"),
        "{retry_error}"
    );
    assert_eq!(bodies(&retry), ["Saved after restoring"]);
}

fn relations() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "PRAGMA foreign_keys=ON; PRAGMA user_version=1;
         CREATE TABLE parents(id TEXT PRIMARY KEY,note TEXT,old TEXT);
         CREATE INDEX parents_note ON parents(note);
         CREATE TABLE children(id INTEGER PRIMARY KEY,parent TEXT NOT NULL REFERENCES parents(id) ON DELETE CASCADE);
         CREATE TABLE log(text TEXT);
         CREATE TRIGGER child_added AFTER INSERT ON children BEGIN
           INSERT INTO log SELECT note FROM parents WHERE id=new.parent; END;
         CREATE VIEW notes AS SELECT note FROM parents;
         INSERT INTO parents VALUES('a','hello','x'); INSERT INTO children VALUES(1,'a');",
    )
    .unwrap();
    db
}

#[test]
fn rebuilding_a_table_keeps_children_indexes_triggers_and_views() {
    let root = tempdir().unwrap();
    let db = relations();
    let migration = Migration {
        rebuilds: true,
        ..add(
            2,
            Up::Run(|tx| {
                rebuild(
                    tx,
                    "parents",
                    "(id TEXT PRIMARY KEY,note TEXT NOT NULL) STRICT",
                    &[("id", "id"), ("note", "coalesce(note,'')")],
                )
            }),
        )
    };
    step(&db, &migration).unwrap();
    assert!(saved(&root).is_empty());
    assert_eq!(version(&db).unwrap(), 2);
    db.execute_batch("INSERT INTO children VALUES(2,'a')")
        .unwrap();
    assert_eq!(strings(&db, "SELECT text FROM log"), ["hello", "hello"]);
    assert_eq!(strings(&db, "SELECT note FROM notes"), ["hello"]);
    assert_eq!(
        strings(
            &db,
            "SELECT name FROM pragma_index_list('parents') WHERE origin='c'"
        ),
        ["parents_note"]
    );
    assert!(db
        .execute_batch("INSERT INTO children VALUES(3,'missing')")
        .is_err());
    db.execute_batch("DELETE FROM parents").unwrap();
    assert!(strings(&db, "SELECT parent FROM children").is_empty());
}

#[test]
fn rebuilding_a_table_keeps_views_that_read_other_views() {
    let db = relations();
    db.execute_batch(
        "CREATE VIEW loud AS SELECT upper(note) AS text FROM notes;
         CREATE VIEW louder AS SELECT text||'!' AS text FROM loud;
         CREATE TRIGGER say INSTEAD OF INSERT ON louder BEGIN INSERT INTO log VALUES(new.text); END;",
    )
    .unwrap();
    let before = shape(&db);
    let migration = |column: &'static str| Migration {
        rebuilds: true,
        ..add(
            2,
            if column == "note" {
                Up::Run(|tx| {
                    rebuild(
                        tx,
                        "parents",
                        "(id TEXT PRIMARY KEY,note TEXT) STRICT",
                        &[("id", "id"), ("note", "note")],
                    )
                })
            } else {
                Up::Run(|tx| {
                    tx.execute_batch("DROP INDEX parents_note").map_err(err)?;
                    rebuild(
                        tx,
                        "parents",
                        "(id TEXT PRIMARY KEY,title TEXT) STRICT",
                        &[("id", "id"), ("title", "note")],
                    )
                })
            },
        )
    };
    let reason = step(&db, &migration("title")).unwrap_err();
    assert!(reason.contains("notes"), "{reason}");
    assert_eq!(shape(&db), before);
    step(&db, &migration("note")).unwrap();
    assert_eq!(strings(&db, "SELECT text FROM louder"), ["HELLO!"]);
    db.execute_batch("INSERT INTO louder VALUES('said')")
        .unwrap();
    assert_eq!(strings(&db, "SELECT text FROM log"), ["hello", "said"]);
}

#[test]
fn a_rebuild_that_breaks_a_reference_is_undone_and_foreign_keys_come_back() {
    let db = relations();
    let before = shape(&db);
    let migration = Migration {
        rebuilds: true,
        ..add(
            2,
            Up::Run(|tx| {
                rebuild(
                    tx,
                    "parents",
                    "(id TEXT PRIMARY KEY,note TEXT)",
                    &[("id", "id||'-moved'"), ("note", "note")],
                )
            }),
        )
    };
    let reason = step(&db, &migration).unwrap_err();
    assert!(reason.contains("1 row"), "{reason}");
    assert_eq!(version(&db).unwrap(), 1);
    assert_eq!(shape(&db), before);
    assert!(db
        .query_row("PRAGMA foreign_keys", [], |row| row.get::<_, bool>(0))
        .unwrap());
}

#[test]
fn an_upgrade_waits_for_a_process_that_still_has_the_workspace_open() {
    let root = tempdir().unwrap();
    drop(old(&root));
    let other = barrier::share(root.path()).unwrap().unwrap();
    let rests = std::rc::Rc::new(std::cell::Cell::new(0));
    let counted = rests.clone();
    barrier::TOLD_BEFORE_EACH_REST_IN_THIS_TEST
        .set(Some(Box::new(move || counted.set(counted.get() + 1))));
    open::WAIT_IN_THIS_TEST.set(Duration::ZERO);
    let reason = model::database(root.path()).unwrap_err();
    assert!(reason.contains("background work"), "{reason}");
    assert_eq!(version(&Connection::open(file(&root)).unwrap()).unwrap(), 0);
    assert!(saved(&root).is_empty());
    let a_second_wait_would_take = Duration::from_secs(20);
    open::WAIT_IN_THIS_TEST.set(a_second_wait_would_take);
    assert!(model::database(root.path()).is_err());
    assert_eq!(rests.get(), 0, "waits only once");
    drop(other);
    let db = crate::test_support::until("the upgrade after the other process left", || {
        model::database(root.path()).ok()
    });
    assert_eq!(version(&db).unwrap(), LATEST);
}

#[test]
fn an_upgrade_starts_as_soon_as_the_other_process_leaves() {
    let root = tempdir().unwrap();
    drop(old(&root));
    let other = barrier::share(root.path()).unwrap().unwrap();
    let (resting, rested) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        let opened = scope.spawn(|| {
            open::WAIT_IN_THIS_TEST.set(LONGER_THAN_ANY_TEST);
            tell_before_each_rest(resting);
            model::database(root.path()).map(|db| version(&db).unwrap())
        });
        rested
            .recv()
            .expect("the upgrade waits for the other process");
        drop(other);
        assert_eq!(opened.join().unwrap().unwrap(), LATEST);
    });
}

#[test]
fn an_upgrade_outlasts_a_collector_that_needs_longer_than_the_usual_patience() {
    let root = tempdir().unwrap();
    drop(old(&root));
    let collector = barrier::share(root.path()).unwrap().unwrap();
    assert!(!upgrade_is_waiting(root.path()));
    let usual_patience = open::WAIT_IN_THIS_TEST.get();
    let rests_that_outlast_the_usual_patience =
        usual_patience.as_millis() / barrier::RETRY.as_millis() + 2;
    let (resting, rested) = std::sync::mpsc::channel();
    let (reported, reports) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        let opened = scope.spawn(|| {
            open::WAIT_IN_THIS_TEST.set(usual_patience);
            tell_before_each_rest(resting);
            let _notice = super::progress::watch(move |event| {
                let _ = reported.send(event);
            });
            model::database(root.path()).map(|db| version(&db).unwrap())
        });
        for _ in 0..rests_that_outlast_the_usual_patience {
            rested.recv().expect("the upgrade still waits");
        }
        assert!(upgrade_is_waiting(root.path()), "the collector can tell");
        assert_eq!(reports.recv().unwrap(), super::progress::Event::Waiting);
        drop(collector);
        assert_eq!(opened.join().unwrap().unwrap(), LATEST);
    });
    assert!(!upgrade_is_waiting(root.path()));
}

#[test]
fn an_upgrade_or_a_restore_stops_a_collector_that_is_waiting_for_an_answer() {
    use crate::inbox::collector::stop::tests::Collector;
    for restoring in [false, true] {
        let root = tempdir().unwrap();
        let saved = root.path().join("saved.sqlite3");
        write_backup(&old(&root), &saved).unwrap();
        let scratch = tempfile::tempdir_in(root.path()).unwrap().keep();
        let collector = Collector::waiting_for_an_answer(root.path(), "polite");
        assert!(barrier::exclusive(root.path()).unwrap().is_none());
        open::STOP_IN_THIS_TEST.set(Some(Box::new(collector.stopper())));
        if restoring {
            restore(root.path(), &saved).unwrap();
        } else {
            let db = model::database(root.path()).unwrap();
            assert_eq!(version(&db).unwrap(), LATEST);
        }
        collector.ended_with_its_ai_call();
        assert!(!scratch.exists());
        open::STOP_IN_THIS_TEST.set(None);
    }
}

#[test]
fn an_upgrade_does_not_outwait_a_project_job_the_user_started() {
    let root = tempdir().unwrap();
    let db = old(&root);
    let mut worker = running_job(&db);
    let held_by_the_job = barrier::share(root.path()).unwrap().unwrap();
    open::WAIT_IN_THIS_TEST.set(Duration::from_millis(1));
    let rests = std::rc::Rc::new(std::cell::Cell::new(0));
    let counted = rests.clone();
    barrier::TOLD_BEFORE_EACH_REST_IN_THIS_TEST.set(Some(Box::new(move || {
        counted.set(counted.get() + 1);
        assert!(
            counted.get() < 5,
            "keeps waiting for a job that can take hours"
        );
    })));
    open::STOP_IN_THIS_TEST.set(Some(Box::new(|| {
        panic!("stops something while the user's job runs")
    })));
    let reason = model::database(root.path()).unwrap_err();
    assert!(reason.contains("background work"), "{reason}");
    let saved = root.path().join("saved.sqlite3");
    write_backup(&db, &saved).unwrap();
    rests.set(0);
    let reason = restore(root.path(), &saved).unwrap_err();
    assert!(reason.contains("background work"), "{reason}");
    drop(held_by_the_job);
    worker.kill().unwrap();
    worker.wait().unwrap();
}

#[test]
fn restoring_a_backup_outlasts_a_collector_and_tells_it_to_leave() {
    let root = tempdir().unwrap();
    let saved = root.path().join("saved.sqlite3");
    write_backup(&old(&root), &saved).unwrap();
    let collector = barrier::share(root.path()).unwrap().unwrap();
    let usual_patience = open::WAIT_IN_THIS_TEST.get();
    let rests_that_outlast_the_usual_patience =
        usual_patience.as_millis() / barrier::RETRY.as_millis() + 2;
    let (resting, rested) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        let restored = scope.spawn(|| {
            open::WAIT_IN_THIS_TEST.set(usual_patience);
            tell_before_each_rest(resting);
            restore(root.path(), &saved)
        });
        for _ in 0..rests_that_outlast_the_usual_patience {
            rested.recv().expect("the restore still waits");
        }
        assert!(upgrade_is_waiting(root.path()), "the collector can tell");
        drop(collector);
        restored.join().unwrap().unwrap();
    });
}

fn running_job(db: &Connection) -> std::process::Child {
    db.execute_batch(
        crate::workspace::legacy_baseline::workspace::BACKGROUND_COMMANDS
            .split("CREATE TRIGGER")
            .next()
            .unwrap(),
    )
    .unwrap();
    let worker = std::process::Command::new("/bin/sh")
        .args(["-c", "read wait", "--t2e-project-job", "/profile", "job"])
        .stdin(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    db.execute(
        "INSERT INTO background_commands(id,thread,recipe,script,cwd,state,pid,started) VALUES('job','t','build','build','.','running',?,unixepoch())",
        [worker.id()],
    )
    .unwrap();
    worker
}

#[test]
fn an_upgrade_waits_for_a_live_worker_that_holds_no_lock() {
    let root = tempdir().unwrap();
    let db = old(&root);
    let mut worker = running_job(&db);
    assert!(live_workers(&db).unwrap());
    db.execute_batch("UPDATE background_commands SET started=unixepoch()-3*3600")
        .unwrap();
    assert!(live_workers(&db).unwrap(), "a long job is still alive");
    open::WAIT_IN_THIS_TEST.set(Duration::ZERO);
    assert!(model::database(root.path()).is_err());
    db.execute("UPDATE background_commands SET pid=?", [std::process::id()])
        .unwrap();
    assert!(
        !live_workers(&db).unwrap(),
        "another program reuses the number"
    );
    db.execute("UPDATE background_commands SET pid=?", [worker.id()])
        .unwrap();
    worker.kill().unwrap();
    worker.wait().unwrap();
    assert!(!live_workers(&db).unwrap());
    drop(db);
    assert!(model::database(root.path()).is_ok());
}

#[test]
fn an_upgrade_right_after_a_released_hold_does_not_see_a_copy_a_starting_child_still_has() {
    let root = tempdir().unwrap();
    let held = barrier::share(root.path()).unwrap().unwrap();
    let inherited_by_a_starting_child = held.try_clone().unwrap();
    drop(held);
    assert!(barrier::exclusive(root.path()).unwrap().is_some());
    let starts = exclusive_file(root.path(), "background-starts.lock")
        .unwrap()
        .unwrap();
    let inherited_by_a_starting_child =
        (inherited_by_a_starting_child, starts.try_clone().unwrap());
    drop(starts);
    assert!(share_file(root.path(), "background-starts.lock")
        .unwrap()
        .is_some());
    drop(inherited_by_a_starting_child);
}

#[test]
fn an_open_workspace_still_allows_cleanup_but_blocks_another_upgrade() {
    let root = tempdir().unwrap();
    let _db = model::database(root.path()).unwrap();
    assert!(crate::storage::maintenance::exclusive(root.path()).is_ok());
    assert!(barrier::exclusive(root.path()).unwrap().is_none());
    assert!(barrier::share(root.path()).unwrap().is_some());
}

#[test]
fn a_background_process_leaves_an_old_workspace_for_the_app() {
    let root = tempdir().unwrap();
    drop(old(&root));
    assert!(is_behind(&file(&root)).unwrap());
    assert!(open::open(root.path(), false).is_err());
    assert_eq!(version(&Connection::open(file(&root)).unwrap()).unwrap(), 0);
    drop(model::database(root.path()).unwrap());
    assert!(!is_behind(&file(&root)).unwrap());
    assert!(open::open(root.path(), false).is_ok());
}

#[test]
fn a_second_connection_checks_the_version_before_it_writes() {
    let root = tempdir().unwrap();
    let db = model::database(root.path()).unwrap();
    assert!(reopen(&db, Duration::ZERO).is_ok());
    for other in [LATEST - 1, LATEST + 1] {
        db.pragma_update(None, "user_version", other).unwrap();
        assert!(reopen(&db, Duration::ZERO).is_err());
    }
}

#[test]
fn work_done_at_every_start_still_runs_after_the_first_version() {
    let root = tempdir().unwrap();
    let db = model::database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('p','project','P','team');
         INSERT INTO memories(id,space_id,category,body) VALUES(7,'p','run','expired');
         INSERT INTO automatic_run_records(memory_id,origin,request,created_at) VALUES(7,'automatic','r',1);
         DELETE FROM automatic_prune; DELETE FROM run_policy; DELETE FROM remote_preference;
         DELETE FROM runner_profiles; DELETE FROM spaces WHERE id='today';",
    )
    .unwrap();
    crate::workspace::startup::run(&db).unwrap();
    let count = |sql: &str| db.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
    assert_eq!(count("SELECT count(*) FROM memories"), 0);
    assert_eq!(count("SELECT count(*) FROM run_policy"), 1);
    assert_eq!(count("SELECT count(*) FROM remote_preference"), 1);
    assert_eq!(count("SELECT count(*) FROM runner_profiles"), 3);
    assert_eq!(count("SELECT count(*) FROM spaces WHERE id='today'"), 1);
}

#[test]
fn a_memory_is_saved_with_its_organization_and_excerpt() {
    let root = tempdir().unwrap();
    let db = model::database(root.path()).unwrap();
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org) VALUES('p','project','P','team'),('b','bot','B','team')",
    )
    .unwrap();
    let body = "가".repeat(130);
    for space in ["p", "b", "today"] {
        model::memory_tools::add(&db, space, "note", &body).unwrap();
    }
    assert_eq!(
        strings(
            &db,
            "SELECT space_id||' '||org||' '||scope_kind||' '||length(excerpt) FROM memories ORDER BY id"
        ),
        ["p team project 120", "b team org 120", "today  personal 120"]
    );
    assert!(model::memory_tools::add(&db, "missing", "note", "x").is_err());
}

#[test]
fn a_file_replaced_while_waiting_for_the_lock_is_the_one_that_opens() {
    let root = tempdir().unwrap();
    drop(model::database(root.path()).unwrap());
    let other = tempdir().unwrap();
    let db = model::database(other.path()).unwrap();
    db.execute_batch("INSERT INTO threads(id,space_id,title) VALUES('new','today','New file')")
        .unwrap();
    let replacement = root.path().join("replacement.sqlite3");
    write_backup(&db, &replacement).unwrap();
    let moved = tempdir().unwrap();
    let waiting = moved.path().join("profile");
    fs::create_dir(&waiting).unwrap();
    fs::copy(file(&root), waiting.join("workspace.sqlite3")).unwrap();
    fs::copy(
        root.path().join("media.sqlite3"),
        waiting.join("media.sqlite3"),
    )
    .unwrap();
    let restoring = barrier::exclusive(&waiting).unwrap().unwrap();
    let (resting, rested) = std::sync::mpsc::channel();
    let reader_resting = resting.clone();
    std::thread::scope(|scope| {
        let opened = scope.spawn(|| {
            tell_before_each_rest(resting);
            let db = model::database(&waiting).unwrap();
            strings(&db, "SELECT title FROM threads WHERE id='new'")
        });
        let reading = scope.spawn(|| {
            tell_before_each_rest(reader_resting);
            match reader(&waiting.join("workspace.sqlite3")) {
                Ok(Reader::Current(db)) => strings(&db, "SELECT title FROM threads WHERE id='new'"),
                _ => vec![],
            }
        });
        rested.recv().expect("an opening waits for the lock");
        fs::rename(
            crate::storage::media_database::backup_path(&replacement).unwrap(),
            waiting.join("media.sqlite3"),
        )
        .unwrap();
        fs::rename(&replacement, waiting.join("workspace.sqlite3")).unwrap();
        drop(restoring);
        assert_eq!(opened.join().unwrap(), ["New file"]);
        assert_eq!(reading.join().unwrap(), ["New file"]);
    });
}

#[test]
fn default_profiles_can_be_created_by_two_connections_at_once() {
    let root = tempdir().unwrap();
    let db = model::database(root.path()).unwrap();
    for _ in 0..150 {
        db.execute_batch("DELETE FROM runner_profiles").unwrap();
        let start = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let handles: Vec<_> = (0..2)
                .map(|_| {
                    let db = model::database(root.path()).unwrap();
                    let start = &start;
                    scope.spawn(move || {
                        start.wait();
                        crate::onboarding::profiles::ensure_defaults(&db)
                    })
                })
                .collect();
            for handle in handles {
                handle.join().unwrap().unwrap();
            }
        });
        assert_eq!(
            strings(
                &db,
                "SELECT runner||is_active FROM runner_profiles ORDER BY 1"
            )
            .len(),
            3
        );
    }
    db.execute_batch("UPDATE runner_profiles SET is_active=0")
        .unwrap();
    crate::onboarding::profiles::ensure_defaults(&db).unwrap();
    assert_eq!(
        strings(&db, "SELECT runner FROM runner_profiles WHERE is_active=1").len(),
        3
    );
}

#[test]
fn a_rebuild_that_breaks_a_trigger_is_undone() {
    for trigger in [
        "AFTER INSERT ON parents BEGIN INSERT INTO log VALUES(new.old); END",
        "AFTER UPDATE OF note ON parents BEGIN INSERT INTO log VALUES(new.old); END",
        "AFTER DELETE ON children BEGIN INSERT INTO log SELECT old FROM parents; END",
        "AFTER UPDATE OF rowid ON children BEGIN INSERT INTO log SELECT old FROM parents; END",
        "AFTER UPDATE OF note, \"old\" ON parents BEGIN INSERT INTO log VALUES('x'); END",
    ] {
        let db = relations();
        db.execute_batch(&format!("CREATE TRIGGER reads_old {trigger}"))
            .unwrap();
        let before = shape(&db);
        let migration = Migration {
            rebuilds: true,
            ..add(
                2,
                Up::Run(|tx| {
                    rebuild(
                        tx,
                        "parents",
                        "(id TEXT PRIMARY KEY,note TEXT)",
                        &[("id", "id"), ("note", "note")],
                    )
                }),
            )
        };
        let reason = step(&db, &migration).unwrap_err();
        assert!(reason.contains("old"), "{trigger}: {reason}");
        assert_eq!(version(&db).unwrap(), 1);
        assert_eq!(shape(&db), before);
    }
}

#[test]
fn a_read_connection_keeps_the_workspace_claimed_while_it_is_opened_for_writing() {
    use std::sync::atomic::AtomicBool;
    let source = tempdir().unwrap();
    let db = model::database(source.path()).unwrap();
    let copy = source.path().join("copy.sqlite3");
    write_backup(&db, &copy).unwrap();
    for _ in 0..60 {
        let root = tempdir().unwrap();
        fs::copy(&copy, file(&root)).unwrap();
        fs::copy(
            crate::storage::media_database::backup_path(&copy).unwrap(),
            root.path().join("media.sqlite3"),
        )
        .unwrap();
        let Reader::Current(_reading) = reader(&file(&root)).unwrap() else {
            panic!("current")
        };
        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let rival = scope.spawn(|| {
                while !done.load(Ordering::Relaxed) {
                    if barrier::exclusive(root.path()).unwrap().is_some() {
                        return true;
                    }
                }
                false
            });
            drop(model::database(root.path()).unwrap());
            done.store(true, Ordering::Relaxed);
            assert!(!rival.join().unwrap(), "another process claimed the file");
        });
    }
}

fn start_failure(root: &TempDir) -> StartFailure {
    let error = match crate::profile::ProfileRoot::start(root.path().to_owned()) {
        Err(error) => error,
        Ok(_) => panic!("the workspace opened"),
    };
    explain(&root.path().canonicalize().unwrap(), &error)
}

#[test]
fn startup_failures_read_the_display_language_without_opening_the_database() {
    for (language, expected) in [
        (None, "Could not open the saved records. Reason: "),
        (Some("en"), "Could not open the saved records. Reason: "),
        (Some("fr"), "Could not open the saved records. Reason: "),
        (Some("ko"), "저장된 기록을 열지 못했어요. 이유: "),
    ] {
        let root = tempdir().unwrap();
        if let Some(language) = language {
            crate::profile::ProfileRoot(root.path().to_owned())
                .write("onboarding", &serde_json::json!({"language": language}))
                .unwrap();
        }
        fs::write(file(&root), "not a database").unwrap();
        let failure = start_failure(&root);
        assert!(failure.message.starts_with(expected), "{}", failure.message);
        assert!(failure.backup.is_none());
    }
}

#[test]
fn migration_and_restore_errors_use_the_profile_language() {
    for language in [Language::English, Language::Korean] {
        let root = tempdir().unwrap();
        crate::profile::ProfileRoot(root.path().to_owned())
            .write(
                "onboarding",
                &serde_json::json!({"language": language.text("en", "ko")}),
            )
            .unwrap();
        let mut db = old(&root);
        assert_eq!(
            open::open(root.path(), false).unwrap_err(),
            language.text(
                "The workspace needs to be upgraded. Open the app first.",
                "저장소를 새 형식으로 바꿔야 해요. 앱을 먼저 열어 주세요."
            ),
        );
        let gate = barrier::share(root.path()).unwrap().unwrap();
        open::WAIT_IN_THIS_TEST.set(Duration::ZERO);
        assert_eq!(
            model::database(root.path()).unwrap_err(),
            barrier::busy(language)
        );
        drop(gate);

        let damaged = root.path().join("damaged.sqlite3");
        fs::write(&damaged, "not a database").unwrap();
        assert_eq!(
            restore(root.path(), &damaged).unwrap_err(),
            language.text("The backup file is damaged.", "백업 파일이 손상됐어요."),
        );

        let steps = [
            add(1, Up::Baseline(crate::workspace::legacy_baseline::run)),
            Migration {
                destructive: true,
                ..add(2, Up::Sql("DROP TABLE missing"))
            },
        ];
        let error = apply(&mut db, root.path(), &steps).unwrap_err();
        assert!(error.contains(language.text("Version 2", "2번")), "{error}");
        assert!(
            error.contains(language.text("Backup before upgrade:", "바꾸기 전 백업:")),
            "{error}"
        );
        drop(db);
        drop(model::database(root.path()).unwrap());
        let error = restore(root.path(), &damaged).unwrap_err();
        assert!(
            error.contains(language.text("Restart the app", "다시 시작")),
            "{error}"
        );
    }
}

#[test]
fn a_start_that_cannot_open_the_workspace_says_why_and_offers_the_newest_backup() {
    let newer = tempdir().unwrap();
    crate::profile::ProfileRoot(newer.path().to_owned())
        .write("onboarding", &serde_json::json!({"language": "ko"}))
        .unwrap();
    let saved = written_since_backup(&newer);
    let db = Connection::open(file(&newer)).unwrap();
    db.pragma_update(None, "user_version", LATEST + 1).unwrap();
    let recent = newer.path().join("backups/workspace.pre-v9.sqlite3");
    fs::copy(&saved, &recent).unwrap();
    let unusable = newer.path().join("backups/workspace.pre-v10.sqlite3");
    fs::copy(&recent, &unusable).unwrap();
    Connection::open(&unusable)
        .unwrap()
        .pragma_update(None, "user_version", LATEST + 1)
        .unwrap();
    drop(db);
    let failure = start_failure(&newer);
    let recent = recent.canonicalize().unwrap();
    assert_eq!(failure.backup.as_deref(), Some(recent.as_path()));
    for part in [
        "더 새 버전의 t2e가 저장한 기록이에요. 앱을 업데이트한 뒤 다시 열어 주세요.",
        "에 만든 백업으로 되돌릴 수 있어요.",
        "지금 파일은 백업 폴더에 남겨 둬요.",
        recent.to_str().unwrap(),
    ] {
        assert!(
            failure.message.contains(part),
            "{part}: {}",
            failure.message
        );
    }
    restore(newer.path(), &recent).unwrap();
    assert_eq!(bodies(&file(&newer)), ["Earlier"]);

    let damaged = tempdir().unwrap();
    fs::write(file(&damaged), "not a database, just text").unwrap();
    let failure = start_failure(&damaged);
    assert!(failure.backup.is_none());
    assert!(failure
        .message
        .starts_with("Could not open the saved records. Reason: "));
}

#[test]
fn a_start_held_back_by_background_work_only_asks_to_wait() {
    let root = tempdir().unwrap();
    written_since_backup(&root);
    let _other = barrier::share(root.path()).unwrap().unwrap();
    open::WAIT_IN_THIS_TEST.set(Duration::ZERO);
    let failure = start_failure(&root);
    assert_eq!(
        failure.message,
        "Background work is still running. Open the app again when it finishes."
    );
    assert!(failure.backup.is_none());
}

#[test]
fn a_restore_is_not_offered_for_other_failures_or_after_the_workspace_opened() {
    let root = tempdir().unwrap();
    written_since_backup(&root);
    let other = std::io::Error::other("no permission");
    let failure = explain(&root.path().canonicalize().unwrap(), &other);
    assert_eq!(
        failure.message,
        "Could not open the saved records. Reason: no permission"
    );
    assert!(failure.backup.is_none());

    drop(model::database(root.path()).unwrap());
    let later = std::io::Error::other(Unavailable("disk".into()));
    assert!(explain(&root.path().canonicalize().unwrap(), &later)
        .backup
        .is_none());
}

#[test]
fn opening_waits_longer_while_another_process_is_upgrading() {
    for read in [false, true] {
        let root = tempdir().unwrap();
        old(&root)
            .pragma_update(None, "user_version", LATEST)
            .unwrap();
        let upgrading = barrier::exclusive(root.path()).unwrap().unwrap();
        let usual_patience = open::WAIT_IN_THIS_TEST.get();
        let rests_that_outlast_the_usual_patience =
            usual_patience.as_millis() / barrier::RETRY.as_millis() + 1;
        let (resting, rested) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let opened = scope.spawn(|| {
                open::WAIT_IN_THIS_TEST.set(usual_patience);
                tell_before_each_rest(resting);
                if read {
                    reader(&file(&root)).map(|_| ())
                } else {
                    open::open(root.path(), false).map(|_| ())
                }
            });
            for _ in 0..rests_that_outlast_the_usual_patience {
                rested.recv().expect("the opening still waits");
            }
            drop(upgrading);
            let result = opened.join().unwrap();
            assert!(
                !result
                    .as_ref()
                    .is_err_and(|reason| reason == barrier::busy(Language::English)),
                "{result:?}"
            );
        });
    }
}

#[cfg(test)]
#[path = "tests/version_28.rs"]
mod version_28;

fn mark_s6_failed(root: &TempDir) {
    crate::profile::ProfileRoot(root.path().to_owned())
        .write(
            "workspace-integrity",
            &serde_json::json!({"day":"2026-12-20","healthy":false}),
        )
        .unwrap();
}

#[test]
fn s6_a_healthy_workspace_opens_after_a_previous_failed_check() {
    for malformed in [false, true] {
        let root = tempdir().unwrap();
        drop(old(&root));
        mark_s6_failed(&root);
        if malformed {
            fs::write(
                root.path().join("settings/workspace-integrity.json"),
                "malformed",
            )
            .unwrap();
        }
        let db = model::database(root.path()).unwrap();
        assert_eq!(version(&db).unwrap(), LATEST);
        assert_eq!(strings(&db, "SELECT body FROM messages"), ["Earlier"]);
    }
}

#[test]
fn s6_restoring_a_healthy_backup_discards_the_previous_integrity_state() {
    let root = tempdir().unwrap();
    let saved = written_since_backup(&root);
    mark_s6_failed(&root);
    restore(root.path(), &saved).unwrap();
    assert!(crate::profile::ProfileRoot(root.path().to_owned())
        .read("workspace-integrity")
        .unwrap()
        .is_none());
    let db = model::database(root.path()).unwrap();
    assert_eq!(version(&db).unwrap(), LATEST);
    assert_eq!(strings(&db, "SELECT body FROM messages"), ["Earlier"]);
}

#[test]
fn s7_media_child_process() {
    let Some(root) = std::env::var_os("T2E_TEST_MEDIA_SPLIT_ROOT") else {
        return;
    };
    model::database(Path::new(&root)).unwrap();
    panic!("migration did not stop at the requested step");
}

#[test]
fn a_first_open_that_cannot_make_the_attachment_store_leaves_the_workspace_to_be_made_again() {
    let root = tempdir().unwrap();
    let blocked = root.path().join(crate::storage::media_database::FILE);
    std::fs::create_dir(&blocked).unwrap();
    assert!(model::database(root.path()).is_err());
    let left = Connection::open(root.path().join("workspace.sqlite3")).unwrap();
    assert_eq!(version(&left).unwrap(), 0);
    drop(left);
    std::fs::remove_dir(&blocked).unwrap();
    let db = model::database(root.path()).unwrap();
    assert_eq!(version(&db).unwrap(), LATEST);
}

#[test]
fn s7_split_resumes_after_process_death_at_every_boundary() {
    use std::process::Command;
    for phase in ["copied", "verified", "removed"] {
        let root = tempdir().unwrap();
        let mut db = old(&root);
        apply(&mut db, root.path(), &MIGRATIONS[..2]).unwrap();
        let bytes = b"one verified chunk";
        let digest = crate::sha256_hex(bytes);
        db.execute(
            "INSERT INTO media_objects(digest,size) VALUES(?1,?2)",
            rusqlite::params![digest, bytes.len() as i64],
        )
        .unwrap();
        db.execute(
            "INSERT INTO media_chunks(digest,sequence,data) VALUES(?1,0,?2)",
            rusqlite::params![digest, &bytes[..]],
        )
        .unwrap();
        drop(db);
        let result = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "workspace::migrations::tests::s7_media_child_process",
            ])
            .env("T2E_TEST_MEDIA_SPLIT_ROOT", root.path())
            .env("T2E_TEST_MEDIA_SPLIT_STOP", phase)
            .output()
            .unwrap();
        assert_eq!(
            result.status.code(),
            Some(71),
            "{phase}: {}",
            String::from_utf8_lossy(&result.stdout)
        );
        let raw = Connection::open(file(&root)).unwrap();
        assert_eq!(
            version(&raw).unwrap(),
            if phase == "removed" {
                split_version()
            } else {
                split_version() - 1
            }
        );
        assert_eq!(
            model::table_exists(&raw, "media_chunks").unwrap(),
            phase != "removed"
        );
        if phase == "removed" {
            assert!(compaction_is_still_owed(&raw));
        }
        drop(raw);
        let reopened = model::database(root.path()).unwrap();
        assert_eq!(version(&reopened).unwrap(), LATEST);
        assert!(!compaction_is_still_owed(&reopened));
        let body: Vec<u8> = reopened
            .query_row(
                "SELECT data FROM media_store.media_chunks WHERE digest=?",
                [&digest],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(body, bytes);
    }
}

#[test]
fn s7_digest_mismatch_leaves_old_attachment_tables_and_version_intact() {
    let root = tempdir().unwrap();
    let mut db = old(&root);
    apply(&mut db, root.path(), &MIGRATIONS[..2]).unwrap();
    let digest = crate::sha256_hex(b"valid");
    db.execute(
        "INSERT INTO media_objects(digest,size) VALUES(?1,5)",
        [&digest],
    )
    .unwrap();
    db.execute(
        "INSERT INTO media_chunks(digest,sequence,data) VALUES(?1,0,?2)",
        rusqlite::params![digest, &b"other"[..]],
    )
    .unwrap();
    assert!(apply(&mut db, root.path(), MIGRATIONS)
        .unwrap_err()
        .contains("content verification"));
    assert_eq!(version(&db).unwrap(), split_version() - 1);
    let chunk: Vec<u8> = db
        .query_row(
            "SELECT data FROM media_chunks WHERE digest=?",
            [&digest],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(chunk, b"other");
}

fn compaction_is_still_owed(db: &Connection) -> bool {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM renderer_records WHERE key='media-split-vacuum-v29')",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

fn split_version() -> i64 {
    MIGRATIONS
        .iter()
        .find(|migration| matches!(migration.up, Up::MediaSplit))
        .unwrap()
        .version
}

#[test]
fn version_8_drops_the_imported_project_marker_table_and_keeps_the_projects() {
    let root = tempdir().unwrap();
    let mut db = Connection::open(file(&root)).unwrap();
    let through_7 = MIGRATIONS.partition_point(|migration| migration.version <= 7);
    apply(&mut db, root.path(), &MIGRATIONS[..through_7]).unwrap();
    assert_eq!(version(&db).unwrap(), 7);
    db.execute_batch(
        "INSERT INTO spaces(id,kind,name,org,path,connected) VALUES('moved','project','Moved','personal','/old/moved',0);
         INSERT INTO imported_project_folders(project_id,approved) VALUES('moved',0);",
    )
    .unwrap();
    apply(&mut db, root.path(), MIGRATIONS).unwrap();
    assert_eq!(version(&db).unwrap(), LATEST);
    assert!(!model::table_exists(&db, "imported_project_folders").unwrap());
    assert_eq!(
        strings(
            &db,
            "SELECT name FROM spaces WHERE id='moved' AND connected=0"
        ),
        ["Moved"]
    );
    let fresh = tempdir().unwrap();
    let new_install = model::database(fresh.path()).unwrap();
    assert!(!model::table_exists(&new_install, "imported_project_folders").unwrap());
}

#[test]
fn version_14_drops_requests_left_by_outside_devices_and_keeps_the_devices() {
    let root = tempdir().unwrap();
    let mut db = Connection::open(file(&root)).unwrap();
    let through_13 = MIGRATIONS.partition_point(|migration| migration.version <= 13);
    apply(&mut db, root.path(), &MIGRATIONS[..through_13]).unwrap();
    db.execute_batch(
        "INSERT INTO remote_devices(id,digest,org_ids,writable,name,expires) VALUES('laptop','digest','[\"personal\"]',1,'Laptop',4102444800);
         INSERT INTO client_requests(id,org,device,thread_id,prompt,state,expires) VALUES('one','personal','laptop','t','Question','pending',4102444800);",
    )
    .unwrap();
    apply(&mut db, root.path(), MIGRATIONS).unwrap();
    assert_eq!(version(&db).unwrap(), LATEST);
    assert!(!model::table_exists(&db, "client_requests").unwrap());
    assert_eq!(strings(&db, "SELECT name FROM remote_devices"), ["Laptop"]);
    db.execute("DELETE FROM remote_devices", []).unwrap();
    let fresh = tempdir().unwrap();
    let new_install = model::database(fresh.path()).unwrap();
    assert!(!model::table_exists(&new_install, "client_requests").unwrap());
}

#[test]
fn substring_upgrade() {
    let root = tempdir().unwrap();
    let fresh = tempdir().unwrap();
    let expected = shape(&model::database(fresh.path()).unwrap());
    let mut db = old(&root);
    apply(&mut db, root.path(), &MIGRATIONS[..10]).unwrap();
    db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('fixture','project','Fixture','personal');
INSERT INTO threads(id,space_id,title) VALUES('fixture','fixture','Fixture');
INSERT INTO memories(space_id,category,body) VALUES('fixture','note','preexisting');
INSERT INTO messages(thread_id,role,body,internal) VALUES('fixture','user','preexisting',0),('fixture','user','secret',1);
PRAGMA user_version=10;").unwrap();
    drop(db);
    let db = model::database(root.path()).unwrap();
    assert_same(&shape(&db), &expected);
    assert_eq!(
        strings(
            &db,
            "SELECT body FROM memories_fts WHERE memories_fts MATCH 'existing'"
        ),
        ["preexisting"]
    );
    assert_eq!(
        strings(
            &db,
            "SELECT body FROM messages_fts WHERE messages_fts MATCH 'existing OR secret'"
        ),
        ["preexisting"]
    );
}

#[test]
fn startup_and_upgrade_messages_follow_the_pack() {
    let entries=[("This workspace was written by a newer version of the app. Please update the app. (Workspace version {found}, this app supports version {LATEST}.)","FR {found} {LATEST}"),("The workspace could not be upgraded while background work is running. Try again when it finishes.","FR "),("\n\nYou can restore the backup created at {at}. Conversations and records saved after that time will no longer appear. The current file will be kept in the backup folder.\nBackup location: {path}","FR {at} {path}"),("Version {version}","FR {version}")].into_iter().collect::<std::collections::BTreeMap<_,_>>();
    let root = tempdir().unwrap();
    let _saved = written_since_backup(&root);
    fs::create_dir_all(root.path().join("language-packs")).unwrap();
    fs::write(
        root.path().join("language-packs/fr.json"),
        serde_json::json!({"code":"fr","name":"French","entries":entries}).to_string(),
    )
    .unwrap();
    crate::profile::ProfileRoot(root.path().to_owned())
        .write(
            "onboarding",
            &serde_json::json!({"language":"en","languagePack":"fr"}),
        )
        .unwrap();
    let language = Language::read(root.path());
    assert!(matches!(language, Language::Pack(_)));
    let error = std::io::Error::other(Unavailable("disk".into()));
    assert!(explain(root.path(), &error).message.contains("FR "));
    assert!(newer(language, 999).starts_with("FR 999"));
    assert_eq!(barrier::busy(language), "FR ");
    assert_eq!(version_label(language, 3), "FR 3");
}

#[test]
fn feature_upgrade_preserves_holder_and_states() {
    let root = tempfile::tempdir().unwrap();
    let mut db = old(&root);
    apply(&mut db, root.path(), &MIGRATIONS[..11]).unwrap();
    db.execute("DELETE FROM project_worktrees", []).unwrap();
    for (ch, state, branches, expected) in [
        ("a", "active", None, "active"),
        ("b", "source", Some(r#"{".":"bot/bbbbbbbb"}"#), "parked"),
        ("c", "removing", None, "removing"),
        ("d", "source", None, ""),
    ] {
        let id = ch.repeat(32);
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?1,'p','task')",
            [&id],
        )
        .unwrap();
        db.execute(
            "INSERT INTO project_worktrees(thread_id,state,kept_branches) VALUES(?1,?2,?3)",
            rusqlite::params![id, state, branches],
        )
        .unwrap();
        assert!(!expected.is_empty() || branches.is_none());
    }
    let owner = "a".repeat(32);
    let sibling = "e".repeat(32);
    let step = |child: &str| serde_json::json!({"kind":"work","title":"build","state":"done","child":child,"folder":owner});
    let body = serde_json::json!({"id":uuid::Uuid::nil(),"rev":1,"state":"done","draft":{"title":"Flow","steps":[]},"steps":[step(&owner),step(&sibling)],"options":{"runner":"claude","model":""}});
    db.execute(
        "INSERT INTO threads(id,space_id,title) VALUES(?1,'p','sibling')",
        [&sibling],
    )
    .unwrap();
    db.execute(
        "INSERT INTO bot_flows(id,thread_id,body) VALUES('flow',?1,?2)",
        rusqlite::params![owner, body.to_string()],
    )
    .unwrap();
    db.execute("INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt) VALUES('one',?1,?2,'build')",rusqlite::params![sibling,owner]).unwrap();
    db.execute(
        "INSERT INTO bot_flow_jobs(request,flow_id) VALUES('one','flow')",
        [],
    )
    .unwrap();
    db.pragma_update(None, "user_version", 11).unwrap();
    apply(&mut db, root.path(), MIGRATIONS).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT feature_id FROM threads WHERE id=?1",
            [sibling],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        owner
    );
    assert!(db
        .query_row(
            "SELECT json_extract(worktrees,'$.\".\".app_owned') FROM project_features WHERE id=?1",
            ["b".repeat(32)],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
    assert_eq!(
        db.query_row(
            "SELECT group_concat(state) FROM (SELECT state FROM project_features ORDER BY id)",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "active,parked,removing"
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM threads WHERE id=feature_id AND writes_feature=1",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        3
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM sqlite_schema WHERE name='project_worktrees'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn tasks_that_ended_before_the_update_are_not_tracked_as_leftovers() {
    let root = tempfile::tempdir().unwrap();
    let mut db = old(&root);
    apply(&mut db, root.path(), &MIGRATIONS[..12]).unwrap();
    let ids = ["1", "2", "3"].map(|ch| ch.repeat(32));
    for id in &ids {
        db.execute(
            "INSERT INTO threads(id,space_id,title) VALUES(?1,'p','task')",
            [id],
        )
        .unwrap();
    }
    db.execute(
        "INSERT INTO tasks(request,parent_thread_id,child_thread_id,prompt,state,finished) VALUES('ended',?1,?2,'ended','archived',5),('open',?1,?3,'open','ready',NULL)",
        rusqlite::params![ids[0], ids[1], ids[2]],
    )
    .unwrap();
    db.pragma_update(None, "user_version", 12).unwrap();
    apply(&mut db, root.path(), MIGRATIONS).unwrap();
    let tracked = |id: &str| {
        db.query_row(
            "SELECT leftover_tracked FROM tasks WHERE child_thread_id=?1 AND settled_at IS NULL",
            [id],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
    };
    assert_eq!((tracked(&ids[1]), tracked(&ids[2])), (0, 1));
}
