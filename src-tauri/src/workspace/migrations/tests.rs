use super::*;

mod version_2;
mod version_3;
mod version_4;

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
    time::{Duration, Instant},
};
use tempfile::{tempdir, TempDir};

const OLD: &str = "PRAGMA journal_mode=DELETE;
    CREATE TABLE spaces(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),kind TEXT NOT NULL,name TEXT NOT NULL,org TEXT NOT NULL,path TEXT UNIQUE,connected INTEGER NOT NULL DEFAULT 1,memory TEXT NOT NULL DEFAULT '');
    CREATE TABLE threads(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),space TEXT NOT NULL REFERENCES spaces(id),title TEXT NOT NULL,draft TEXT NOT NULL DEFAULT '',archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE messages(id INTEGER PRIMARY KEY,thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,role TEXT NOT NULL,body TEXT NOT NULL,rating TEXT NOT NULL DEFAULT '',feedback TEXT NOT NULL DEFAULT '');
    INSERT INTO spaces(id,kind,name,org) VALUES('p','project','P','team');
    INSERT INTO threads(id,space,title) VALUES('t','p','Old');
    INSERT INTO messages(thread,role,body) VALUES('t','user','Earlier');";

fn file(root: &TempDir) -> PathBuf {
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
    assert_eq!(saved(&root), ["workspace.pre-v1.sqlite3"]);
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
    fn count(tx: &Transaction) -> Result<()> {
        RUNS.fetch_add(1, Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(50));
        tx.execute_batch("CREATE TABLE once(id INTEGER)")
            .map_err(err)
    }
    let root = tempdir().unwrap();
    let setup = Connection::open(file(&root)).unwrap();
    setup
        .execute_batch("PRAGMA journal_mode=WAL; PRAGMA user_version=1")
        .unwrap();
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                let mut db = Connection::open(file(&root)).unwrap();
                db.busy_timeout(Duration::from_secs(5)).unwrap();
                apply(&mut db, root.path(), &[add(2, Up::Run(count))]).unwrap();
            });
        }
    });
    assert_eq!(RUNS.load(Ordering::SeqCst), 1);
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
    apply(
        &mut db,
        root.path(),
        &[add(2, Up::Sql("CREATE TABLE a(id)"))],
    )
    .unwrap();
    assert!(saved(&root).is_empty(), "nothing is rewritten");

    let broken = [drops(3, "DROP TABLE a"), drops(4, "DROP TABLE missing")];
    assert!(apply(&mut db, root.path(), &broken).is_err());
    assert_eq!(version(&db).unwrap(), 3);
    let fixed = [drops(3, "DROP TABLE a"), drops(4, "CREATE TABLE b(id)")];
    apply(&mut db, root.path(), &fixed).unwrap();
    assert_eq!(saved(&root), ["workspace.pre-v3.sqlite3"]);
    let copy = Connection::open(root.path().join("backups/workspace.pre-v3.sqlite3")).unwrap();
    assert!(model::table_exists(&copy, "a").unwrap());
    drop(copy);

    fs::write(root.path().join("backups/workspace.pre-v1.sqlite3"), "kept").unwrap();
    apply(&mut db, root.path(), &[drops(5, "DROP TABLE b")]).unwrap();
    assert_eq!(
        saved(&root),
        ["workspace.pre-v1.sqlite3", "workspace.pre-v5.sqlite3"]
    );
}

#[test]
fn a_backup_needs_room_for_the_whole_file() {
    assert!(backup::ensure_room(10, 1 << 30, Language::English).is_ok());
    for (language, expected) in [
        (Language::English, "not enough space"),
        (Language::Korean, "공간"),
    ] {
        let reason = backup::ensure_room(1 << 30, 1 << 20, language).unwrap_err();
        assert!(reason.contains(expected), "{reason}");
    }
}

fn written_since_backup(root: &TempDir) -> PathBuf {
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

fn bodies(path: &Path) -> Vec<String> {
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
fn a_failed_restore_leaves_everything_committed_in_place() {
    let root = tempdir().unwrap();
    let saved = written_since_backup(&root);
    let reason =
        open::restore_with(root.path(), &saved, |_, _| Err("no permission".into())).unwrap_err();
    assert_eq!(reason, "no permission");
    assert_eq!(bodies(&file(&root)), ["After"]);

    fs::write(&saved, "not a database").unwrap();
    assert!(restore(root.path(), &saved).is_err());
    assert_eq!(bodies(&file(&root)), ["After"]);
}

#[test]
fn a_damaged_workspace_can_still_be_replaced_by_its_backup() {
    let root = tempdir().unwrap();
    let saved = written_since_backup(&root);
    fs::write(file(&root), "damaged").unwrap();
    assert!(open::restore_with(root.path(), &saved, |_, _| Err("no".into())).is_err());
    assert!(root.path().join("workspace.sqlite3-wal").exists());
    restore(root.path(), &saved).unwrap();
    assert_eq!(bodies(&file(&root)), ["Earlier"]);
    assert!(root
        .path()
        .join("backups/workspace.replaced.sqlite3-wal")
        .exists());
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
    let raw = old(&read);
    raw.pragma_update(None, "user_version", LATEST).unwrap();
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
    for round in ["first", "retry"] {
        let reason = apply(&mut db, root.path(), &list).unwrap_err();
        assert!(
            reason.contains("workspace.pre-v2.sqlite3"),
            "{round}: {reason}"
        );
    }
    assert_eq!(version(&db).unwrap(), 2);

    let beta = tempdir().unwrap();
    let mut db = old(&beta);
    let list = [
        add(1, Up::Sql("CREATE TABLE a(id)")),
        add(2, Up::Sql("INSERT INTO missing VALUES(1)")),
    ];
    for round in ["first", "retry"] {
        let reason = apply(&mut db, beta.path(), &list).unwrap_err();
        assert!(
            reason.contains("workspace.pre-v1.sqlite3"),
            "{round}: {reason}"
        );
    }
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
    let first = apply(&mut db, root.path(), &migrations).unwrap_err();
    assert!(first.contains("workspace.pre-v1.sqlite3"), "{first}");
    drop(db);

    restore(root.path(), &original).unwrap();
    let mut db = Connection::open(file(&root)).unwrap();
    assert_eq!(version(&db).unwrap(), 0);
    db.execute("UPDATE messages SET body='Saved after restoring'", [])
        .unwrap();
    let later = apply(&mut db, root.path(), &migrations).unwrap_err();
    assert!(later.contains("workspace.pre-v2.sqlite3"), "{later}");
    assert_eq!(bodies(&original), ["Earlier"]);
    assert_eq!(bodies(&retry), ["Saved after restoring"]);
    assert_eq!(version(&Connection::open(&retry).unwrap()).unwrap(), 0);

    let retry_error = apply(&mut db, root.path(), &migrations).unwrap_err();
    assert!(
        retry_error.contains("workspace.pre-v2.sqlite3"),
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
    let mut db = relations();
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
    step(&mut db, &migration).unwrap();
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
    let mut db = relations();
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
    let reason = step(&mut db, &migration("title")).unwrap_err();
    assert!(reason.contains("notes"), "{reason}");
    assert_eq!(shape(&db), before);
    step(&mut db, &migration("note")).unwrap();
    assert_eq!(strings(&db, "SELECT text FROM louder"), ["HELLO!"]);
    db.execute_batch("INSERT INTO louder VALUES('said')")
        .unwrap();
    assert_eq!(strings(&db, "SELECT text FROM log"), ["hello", "said"]);
}

#[test]
fn a_rebuild_that_breaks_a_reference_is_undone_and_foreign_keys_come_back() {
    let mut db = relations();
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
    let reason = step(&mut db, &migration).unwrap_err();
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
    let reason = model::database(root.path()).unwrap_err();
    assert!(reason.contains("background work"), "{reason}");
    assert_eq!(version(&Connection::open(file(&root)).unwrap()).unwrap(), 0);
    assert!(saved(&root).is_empty());
    let again = Instant::now();
    assert!(model::database(root.path()).is_err());
    assert!(
        again.elapsed() < Duration::from_millis(300),
        "waits only once"
    );
    drop(other);
    assert_eq!(
        version(&model::database(root.path()).unwrap()).unwrap(),
        LATEST
    );
}

#[test]
fn an_upgrade_starts_as_soon_as_the_other_process_leaves() {
    let root = tempdir().unwrap();
    drop(old(&root));
    let other = barrier::share(root.path()).unwrap().unwrap();
    std::thread::scope(|scope| {
        let opened = scope.spawn(|| model::database(root.path()).map(|db| version(&db).unwrap()));
        std::thread::sleep(Duration::from_millis(150));
        drop(other);
        assert_eq!(opened.join().unwrap().unwrap(), LATEST);
    });
}

#[test]
fn an_upgrade_waits_for_a_live_worker_that_holds_no_lock() {
    let root = tempdir().unwrap();
    let db = old(&root);
    db.execute_batch(
        crate::workspace::legacy_baseline::workspace::BACKGROUND_COMMANDS
            .split("CREATE TRIGGER")
            .next()
            .unwrap(),
    )
    .unwrap();
    let mut worker = std::process::Command::new("/bin/sh")
        .args(["-c", "read wait", "--t2e-project-job", "/profile", "job"])
        .stdin(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    db.execute(
        "INSERT INTO background_commands(id,thread,recipe,script,cwd,state,pid,started) VALUES('job','t','build','build','.','running',?,unixepoch())",
        [worker.id()],
    )
    .unwrap();
    assert!(live_workers(&db).unwrap());
    db.execute_batch("UPDATE background_commands SET started=unixepoch()-3*3600")
        .unwrap();
    assert!(live_workers(&db).unwrap(), "a long job is still alive");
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
         INSERT INTO memories(id,space,category,body) VALUES(7,'p','run','expired');
         INSERT INTO automatic_run_records(memory,origin,request,created_at) VALUES(7,'automatic','r',1);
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
            "SELECT space||' '||org||' '||scope_kind||' '||length(excerpt) FROM memories ORDER BY id"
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
    db.execute_batch("INSERT INTO threads(id,space,title) VALUES('new','today','New file')")
        .unwrap();
    let replacement = root.path().join("replacement.sqlite3");
    write_backup(&db, &replacement).unwrap();
    let moved = tempdir().unwrap();
    let waiting = moved.path().join("profile");
    fs::create_dir(&waiting).unwrap();
    fs::copy(file(&root), waiting.join("workspace.sqlite3")).unwrap();
    let restoring = barrier::exclusive(&waiting).unwrap().unwrap();
    std::thread::scope(|scope| {
        let opened = scope.spawn(|| {
            let db = model::database(&waiting).unwrap();
            strings(&db, "SELECT title FROM threads WHERE id='new'")
        });
        let reading = scope.spawn(|| match reader(&waiting.join("workspace.sqlite3")) {
            Ok(Reader::Current(db)) => strings(&db, "SELECT title FROM threads WHERE id='new'"),
            _ => vec![],
        });
        std::thread::sleep(Duration::from_millis(150));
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
        let mut db = relations();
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
        let reason = step(&mut db, &migration).unwrap_err();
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
    write_backup(&db, &unusable).unwrap();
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
        std::thread::scope(|scope| {
            let opened = scope.spawn(|| {
                if read {
                    reader(&file(&root)).map(|_| ())
                } else {
                    open::open(root.path(), false).map(|_| ())
                }
            });
            std::thread::sleep(Duration::from_millis(900));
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
