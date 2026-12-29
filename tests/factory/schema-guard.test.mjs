import assert from "node:assert/strict";
import test from "node:test";
import { inspectJsonKeyNames } from "../../scripts/schema-guard-json-keys.mjs";
import {
  BUDGET,
  allowedSql,
  allowedSqlProblems,
  budgetProblems,
  inspectMigrations,
  inspectPlans,
  inspectQueryShape,
  inspectRepository,
  inspectSchema,
  inspectSources,
  inspectStateWrites,
} from "../../scripts/schema-guard.mjs";

const PARENTS = `
  CREATE TABLE threads(id TEXT PRIMARY KEY) STRICT;
  CREATE TABLE messages(id INTEGER PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id), body TEXT NOT NULL) STRICT;
  CREATE INDEX messages_by_thread ON messages(thread,id);
`;

test("queries guard rejects implicit INSERT columns and SELECT stars but permits count and multiplication", () => {
  const files = [
    {
      name: "feed.rs",
      text: `fn f(db: &Connection) {
    db.execute("Insert Or Replace Into [messages] VALUES(1,'t','note')", []);
    db.execute("WITH s AS (SELECT 't', 'note') INSERT INTO messages SELECT 2,* FROM s", []);
    db.prepare("SELECT count(*), id * 2 FROM messages");
    db.prepare("SELECT m.*, id FROM messages m");
    db.prepare("SELECT id, * FROM messages");
  }`,
    },
  ];
  const found = inspectQueryShape(files);
  assert.deepEqual(found.implicitInsertColumns, ["feed.rs:2 messages", "feed.rs:3 messages"]);
  assert.deepEqual(found.selectStars, ["feed.rs:3", "feed.rs:5", "feed.rs:6"]);
});

test("state writers are confined to the transition function even for upserts and batches", () => {
  const files = [
    {
      name: "workspace/delegation.rs",
      text: `fn set_state() {
    exec("UPDATE tasks SET state='ready'");
}
fn bypass() {
    exec("INSERT OR REPLACE INTO tasks(request,state) VALUES('r','ready')");
    exec("SELECT 1; update [tasks] set finished=1, state='done'");
    exec("UPDATE tasks SET interrupted=1 WHERE state='failed'");
}`,
    },
    {
      name: "examples/fixture.rs",
      text: `fn run() {
    exec("WITH source AS (SELECT 'x') INSERT INTO thread_decisions(id) SELECT * FROM source");
    exec("INSERT INTO threads(id) VALUES('x') ON CONFLICT(id) DO UPDATE SET archived=1");
    exec("INSERT INTO threads(id,title) VALUES('x','Draft')");
}`,
    },
    {
      name: "workspace/legacy_baseline/workspace.rs",
      text: "const LEGACY: &str = \"UPDATE tasks SET state='ready'\";",
    },
  ];
  assert.deepEqual(inspectStateWrites(files).stateWriters, [
    "workspace/delegation.rs:5 tasks.state",
    "workspace/delegation.rs:6 tasks.state",
    "examples/fixture.rs:2 thread_decisions.state",
    "examples/fixture.rs:3 threads.archived",
  ]);
});

test("a foreign key column needs an index that starts with it", () => {
  const bare = inspectSchema(
    `${PARENTS} CREATE TABLE jobs(id TEXT PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id)) STRICT;`,
  );
  assert.deepEqual(bare.fkWithoutIndex, ["jobs(thread)"]);
  const indexed = inspectSchema(
    `${PARENTS} CREATE TABLE jobs(id TEXT PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id)) STRICT;
     CREATE INDEX jobs_by_thread ON jobs(thread);`,
  );
  assert.deepEqual(indexed.fkWithoutIndex, []);
  const keyed = inspectSchema(
    `${PARENTS} CREATE TABLE marks(thread TEXT NOT NULL REFERENCES threads(id), name TEXT NOT NULL, PRIMARY KEY(thread,name)) STRICT;`,
  );
  assert.deepEqual(keyed.fkWithoutIndex, []);
});

test("foreign key column names retain specific natural keys", () => {
  const found = inspectSchema(`${PARENTS}
    CREATE TABLE media_objects(digest TEXT PRIMARY KEY) STRICT;
    CREATE TABLE media_chunks(digest TEXT REFERENCES media_objects(digest)) STRICT;
    CREATE TABLE other_chunks(digest TEXT REFERENCES media_objects(digest)) STRICT;
    CREATE TABLE related(thread_id TEXT REFERENCES threads(id)) STRICT;
    CREATE TABLE unusual(owner TEXT REFERENCES threads(id)) STRICT;`);
  assert.deepEqual(found.foreignKeyColumnNames, [
    "messages.thread",
    "other_chunks.digest",
    "unusual.owner",
  ]);
});

test("tables without STRICT are listed", () => {
  const found = inspectSchema(`${PARENTS} CREATE TABLE loose(id INTEGER PRIMARY KEY, name TEXT);`);
  assert.deepEqual(found.notStrict, ["loose"]);
});

test("JSON and flag columns need a CHECK, state columns are only reported", () => {
  const found = inspectSchema(`${PARENTS}
    CREATE TABLE open_values(
      id INTEGER PRIMARY KEY,
      tags TEXT NOT NULL DEFAULT '[]',
      items_json TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL
    ) STRICT;
    CREATE TABLE closed_values(
      id INTEGER PRIMARY KEY,
      tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags)),
      archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
      state TEXT NOT NULL CHECK(state IN ('open','done'))
    ) STRICT;`);
  assert.deepEqual(found.jsonWithoutCheck, ["open_values.tags", "open_values.items_json"]);
  assert.deepEqual(found.flagWithoutCheck, ["open_values.archived"]);
  assert.deepEqual(found.stateWithoutCheck, ["open_values.state"]);
});

test("time columns end in _at and hold integers", () => {
  const found = inspectSchema(`${PARENTS}
    CREATE TABLE times(id INTEGER PRIMARY KEY, created INTEGER, stamp TEXT, seen_at TEXT, made_at INTEGER) STRICT;`);
  assert.deepEqual(found.timeNames, ["times.created", "times.seen_at"]);
});

test("a thread column needs a foreign key", () => {
  const found = inspectSchema(`${PARENTS}
    CREATE TABLE loose_refs(id INTEGER PRIMARY KEY, thread TEXT NOT NULL, thread_id TEXT) STRICT;`);
  assert.deepEqual(found.threadRefWithoutFk, ["loose_refs.thread", "loose_refs.thread_id"]);
});

test("runner scratch cleanup can retain the disk record after deleting its thread", () => {
  const found = inspectSchema(`${PARENTS}
    CREATE TABLE runner_scratch(thread_id TEXT PRIMARY KEY, path TEXT) STRICT;
    CREATE TABLE needs_fk(thread TEXT PRIMARY KEY) STRICT;`);
  assert.deepEqual(found.threadRefWithoutFk, ["needs_fk.thread"]);
});

test("one-to-one tables of threads and messages are counted", () => {
  const found = inspectSchema(`${PARENTS}
    CREATE TABLE thread_flags(thread TEXT PRIMARY KEY REFERENCES threads(id)) STRICT;
    CREATE TABLE message_times(message INTEGER PRIMARY KEY REFERENCES messages(id), seen_at INTEGER) STRICT;`);
  assert.deepEqual(found.threadExtensions, ["thread_flags"]);
  assert.deepEqual(found.messageExtensions, ["message_times"]);
});

test("triggers that write messages are listed", () => {
  const found = inspectSchema(`${PARENTS}
    CREATE TABLE jobs(id INTEGER PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id), state TEXT NOT NULL) STRICT;
    CREATE INDEX jobs_by_thread ON jobs(thread);
    CREATE TRIGGER job_note AFTER UPDATE OF state ON jobs BEGIN
      INSERT INTO messages(thread,body) VALUES(new.thread,'done'); END;
    CREATE TRIGGER job_touch AFTER INSERT ON jobs BEGIN UPDATE jobs SET state='new' WHERE id=new.id; END;`);
  assert.deepEqual(found.messageTriggers, ["job_note"]);
});

test("sources are checked for unused tables and deferred transactions", () => {
  const files = [
    {
      name: "model.rs",
      text: `const SCHEMA: &str = "CREATE TABLE used(id INTEGER); CREATE TABLE unused(id INTEGER);";
        fn read(db: &Connection) { db.query_row("SELECT id FROM used", [], |r| r.get(0)); }
        fn write(db: &mut Connection) { let tx = db.transaction().unwrap(); }`,
    },
    {
      name: "late.rs",
      text: `#[cfg(test)]
mod tests;
fn read(db: &Connection) { db.query_row("SELECT id FROM late", [], |r| r.get(0)); }
#[cfg(test)]
mod inline { fn seed(db: &mut Connection) { db.transaction(); } }`,
    },
    {
      name: "model_tests.rs",
      text: `fn seed(db: &mut Connection) { db.execute("INSERT INTO unused VALUES(1)", []); db.transaction(); }`,
    },
  ];
  const found = inspectSources(files, ["used", "unused", "late"]);
  assert.deepEqual(found.unusedTables, ["unused"]);
  assert.deepEqual(found.deferredTransactions, ["model.rs:3"]);
});

test("queries that scan a large table are listed with their location", () => {
  const files = [
    {
      name: "feed.rs",
      text: `fn page(db: &Connection) { db.prepare("SELECT body FROM messages WHERE thread=? ORDER BY id"); }
        fn search(db: &Connection) { db.prepare("SELECT id FROM messages WHERE body=?1"); }
        fn small(db: &Connection) { db.prepare("SELECT id FROM threads WHERE id<>?"); }
        fn text() -> &'static str { "Select a conversation first" }`,
    },
  ];
  const found = inspectPlans(PARENTS, files, ["messages"]);
  assert.deepEqual(found.largeTableScans, ["feed.rs:2 messages"]);
});

test("an index no query uses and no foreign key needs is reported", () => {
  const schema = `${PARENTS}
    CREATE TABLE notes(id INTEGER PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id), title TEXT, kind TEXT) STRICT;
    CREATE INDEX notes_by_thread ON notes(thread);
    CREATE INDEX notes_by_title ON notes(title);
    CREATE INDEX notes_by_kind ON notes(kind);`;
  const files = [
    {
      name: "notes.rs",
      text: `fn find(db: &Connection) { db.prepare("SELECT id FROM notes WHERE title=?"); }`,
    },
  ];
  assert.deepEqual(inspectPlans(schema, files, []).unusedIndexes, ["notes_by_kind"]);
});

test("schema statements belong to migrations and the frozen baseline", () => {
  const ddl = (name) => ({
    name,
    text: `fn f(db: &Connection) { db.execute_batch("CREATE TABLE IF NOT EXISTS a(id); CREATE UNIQUE INDEX b ON a(id)"); }
      fn g(db: &Connection) { db.execute_batch(&format!("ALTER TABLE {t} ADD COLUMN c")); }`,
  });
  const files = [
    ddl("notes.rs"),
    ddl("notes_tests.rs"),
    ddl("workspace/migrations/rebuild.rs"),
    ddl("workspace/legacy_baseline/today.rs"),
  ];
  assert.deepEqual(inspectMigrations(files).ddlOutsideMigrations, [
    "notes.rs:1 CREATE TABLE",
    "notes.rs:1 CREATE UNIQUE INDEX",
    "notes.rs:2 ALTER TABLE",
  ]);
});

test("schema statements are found in any case and at any place in a batch", () => {
  const files = [
    {
      name: "notes.rs",
      text: `fn f(db: &Connection) { db.execute_batch("DELETE FROM a; create table b(id); Create Index c ON b(id)"); }`,
    },
  ];
  assert.deepEqual(
    inspectMigrations(files).ddlOutsideMigrations.map((item) => item.toLowerCase()),
    ["notes.rs:1 create table", "notes.rs:1 create index"],
  );
});

test("every statement of a batch is compiled and checked for scans", () => {
  const files = [
    {
      name: "feed.rs",
      text: `fn a(db: &Connection) { db.execute_batch("PRAGMA foreign_keys=ON; DELETE FROM messages WHERE id=1; UPDATE messages SET gone=';' WHERE id=1;
        DELETE FROM messages WHERE body='x'"); }`,
    },
  ];
  const found = inspectPlans(PARENTS, files, ["messages"]);
  assert.deepEqual(found.unpreparedSql, ["feed.rs: UPDATE messages SET gone=';' WHERE id=1"]);
  assert.deepEqual(found.largeTableScans, ["feed.rs:2 messages"]);
});

test("both finite SQL variants are prepared against the snapshot", () => {
  const text = `fn list(db: &Connection, wide: bool) {
    let column = if wide { "body" } else { "nonexistent" };
    db.prepare(&format!("SELECT {column} FROM messages"));
  }`;
  const found = inspectPlans(PARENTS, [{ name: "feed.rs", text }], []);
  assert.deepEqual(found.preparedSql, ["SELECT body FROM messages"]);
  assert.deepEqual(found.unpreparedSql, ["feed.rs: SELECT nonexistent FROM messages"]);
});

test("SQL is prepared when its column list, FROM clause or CTE comes from fragments", () => {
  const text = `const COLUMNS: &str = "missing";
    const SOURCE: &str = "FROM messages";
    const PREFIX: &str = "WITH c AS (SELECT id FROM messages)";
    fn f(db: &Connection) {
      db.prepare(&format!("SELECT {COLUMNS} {SOURCE}"));
      db.prepare(&format!("{} SELECT missing FROM c", PREFIX));
    }`;
  const found = inspectPlans(PARENTS, [{ name: "feed.rs", text }], []);
  assert.deepEqual(found.unpreparedSql, [
    "feed.rs: SELECT missing FROM messages",
    "feed.rs: WITH c AS (SELECT id FROM messages) SELECT missing FROM c",
  ]);
});

test("a Rust quote character cannot swallow the SQLite statements that follow", () => {
  const text = `fn f(db: &Connection) {
    let quote = '"';
    db.prepare("SELECT missing FROM messages");
    db.execute(r##"INSERT INTO messages VALUES(1,'t','example')"##, []);
  }`;
  const files = [{ name: "feed.rs", text }];
  assert.deepEqual(inspectPlans(PARENTS, files, []).unpreparedSql, [
    "feed.rs: SELECT missing FROM messages",
  ]);
  assert.deepEqual(inspectQueryShape(files).implicitInsertColumns, ["feed.rs:4 messages"]);
});

test("bindings and row accesses are checked against SQLite metadata", () => {
  const text = `fn read(db: &Connection) {
    db.query_row("SELECT body FROM messages WHERE id=?1 OR id=?1", params![first], |row| row.get::<_, String>(0));
    db.query_row("SELECT id,body FROM messages WHERE id=?3", params![first, second], |row| row.get::<_, String>(2));
    let mut stmt = db.prepare("SELECT body AS headline FROM messages WHERE id=?").unwrap();
    stmt.query_map([id], |r| r.get::<_, String>("body"));
    let sql = "SELECT body FROM messages WHERE id=?";
    db.query_row(sql, [], |row| row.get::<_, String>(0));
  }`;
  const found = inspectPlans(PARENTS, [{ name: "feed.rs", text }], []);
  assert.deepEqual(found.bindingMismatches, [
    "feed.rs:3 expected 3 SQL parameters, found 2 arguments",
    "feed.rs:3 column index 2 exceeds the 2 selected columns",
    "feed.rs:5 column body is absent from the result",
    "feed.rs:7 expected 1 SQL parameters, found 0 arguments",
  ]);
});

test("organization reads include scoped tables behind CTEs and exclude SQL literals as predicates", () => {
  const schema = "CREATE TABLE spaces(id TEXT, org TEXT);";
  const text = `fn read(db: &Connection) {
    db.prepare("WITH p AS (SELECT id FROM spaces) SELECT id FROM p");
    db.prepare("SELECT id FROM spaces WHERE org=?1");
    db.prepare("SELECT id FROM spaces WHERE id='org=personal'");
  }`;
  assert.deepEqual(
    inspectPlans(schema, [{ name: "space.rs", text }], []).organizationReads.map(
      (item) => item.split(" ")[0],
    ),
    ["space.rs:2", "space.rs:4"],
  );
});

test("a comment in front of a statement does not hide it", () => {
  const files = [
    {
      name: "feed.rs",
      text: `const A: &str = r#"SELECT id FROM threads WHERE id=1; -- a note; with a semicolon
        UPDATE messages SET missing=1 WHERE id=1; /* another */ DELETE FROM gone"#;
      const B: &str = "-- one\\n UPDATE messages SET absent=1 WHERE id=1";`,
    },
  ];
  assert.deepEqual(inspectPlans(PARENTS, files, []).unpreparedSql, [
    "feed.rs: UPDATE messages SET missing=1 WHERE id=1",
    "feed.rs: DELETE FROM gone",
    "feed.rs: UPDATE messages SET absent=1 WHERE id=1",
  ]);
});

test("dropping objects and creating views also belongs to migrations", () => {
  const files = [
    {
      name: "notes.rs",
      text: `fn f(db: &Connection) { db.execute_batch("DROP TABLE a; drop index b; DROP TRIGGER c; DROP VIEW d; CREATE VIEW e AS SELECT 1"); }`,
    },
  ];
  assert.equal(inspectMigrations(files).ddlOutsideMigrations.length, 5);
});

test("the list of SQL that cannot be compiled names each statement", () => {
  const allowed = [
    { file: "a.rs", sql: "SELECT x FROM y" },
    { file: "a.rs", sql: "SELECT z FROM y" },
  ];
  const found = allowed.map(({ file, sql }) => `${file}: ${sql}`);
  assert.deepEqual(allowedSqlProblems(found, allowed), []);
  const swapped = allowedSqlProblems([found[0], "a.rs: SELECT other FROM y"], allowed);
  assert.equal(swapped.length, 2, "fixing one and breaking another still fails");
  assert.match(swapped[0], /SELECT other FROM y/);
  assert.match(swapped[1], /SELECT z FROM y.*remove/s);
});

test("migration versions start at one and leave no gap", () => {
  const list = (...versions) => [
    {
      name: "workspace/migrations/mod.rs",
      text: versions.map((n) => `Migration { version: ${n}, name: "x" }`).join(),
    },
  ];
  assert.deepEqual(inspectMigrations(list(1, 2, 3)).migrationGaps, []);
  assert.deepEqual(inspectMigrations(list(1, 3, 3)).migrationGaps, ["2 is 3"]);
  assert.deepEqual(inspectMigrations(list()).migrationGaps, ["no migrations"]);
});

test("a query that does not compile against the snapshot is listed", () => {
  const files = [
    {
      name: "feed.rs",
      text: `fn a(db: &Connection) { db.prepare("SELECT body FROM messages WHERE id=?"); }
        fn b(db: &Connection) { db.prepare("SELECT gone FROM messages WHERE id=?"); }
        fn c(db: &Connection) { db.execute("INSERT INTO missing(id) VALUES(?)", [1]); }
        fn d() -> &'static str { "Select a conversation first" }
        fn e() -> &'static str { "Update the app from the settings" }`,
    },
    { name: "feed_tests.rs", text: `fn a() { db.prepare("SELECT gone FROM messages WHERE 1"); }` },
  ];
  assert.deepEqual(inspectPlans(PARENTS, files, []).unpreparedSql, [
    "feed.rs: SELECT gone FROM messages WHERE id=?",
    "feed.rs: INSERT INTO missing(id) VALUES(?)",
  ]);
});

test("a budget fails when the count rises and when it can be lowered", () => {
  const budget = { fkWithoutIndex: 1, notStrict: 0 };
  assert.deepEqual(budgetProblems({ fkWithoutIndex: ["a(b)"], notStrict: [] }, budget), []);
  const over = budgetProblems({ fkWithoutIndex: ["a(b)", "c(d)"], notStrict: [] }, budget);
  assert.equal(over.length, 1);
  assert.match(over[0], /fkWithoutIndex: 2 found, budget 1/);
  assert.match(over[0], /c\(d\)/);
  const under = budgetProblems({ fkWithoutIndex: [], notStrict: [] }, budget);
  assert.equal(under.length, 1);
  assert.match(under[0], /lower BUDGET\.fkWithoutIndex to 0/);
});

test("the repository stays within its schema budget", async () => {
  const found = await inspectRepository(new URL("../..", import.meta.url).pathname);
  assert.deepEqual(budgetProblems(found, BUDGET), []);
  assert.deepEqual(allowedSqlProblems(found.unpreparedSql, await allowedSql()), []);
  for (const rule of ["deferredTransactions", "ddlOutsideMigrations", "migrationGaps"])
    assert.equal(BUDGET[rule], 0);
});

test("the prepared catalog includes assembled product queries and the separate worker database", async () => {
  const found = await inspectRepository(new URL("../..", import.meta.url).pathname);
  for (const sql of [
    /SELECT m\.id,m\.scope_kind[\s\S]+ORDER BY memories_fts\.rank/u,
    /SELECT json_group_array\(s\.id\)\s+FROM inputs s JOIN inbox_background/u,
    /SELECT t\.id,t\.title,s\.name\s+FROM threads t[\s\S]+ORDER BY s\.name,t\.title,t\.id/u,
    /UPDATE tasks SET state=CASE WHEN requeued[\s\S]+RETURNING request,child_thread_id,state/u,
  ]) {
    assert.ok(
      found.preparedSql.some((query) => sql.test(query)),
      String(sql),
    );
  }
  assert.ok(
    found.separateUnpreparedSql.some((query) =>
      query.startsWith("worker/worker.sqlite3: jobs/worker.rs:"),
    ),
  );
});

test("JSON key guard rejects newly written legacy names but permits explicit reader aliases", () => {
  const old = [
    {
      name: "routines/model.rs",
      text: "struct Definition {\n    pub project: String,\n    pub thread: Option<String>,\n}\njson_extract(definition,'$.project')",
    },
    {
      name: "extensions/provider.rs",
      text: 'let external = json!({"organization": "provider", "project": "service"});',
    },
    { name: "flows.rs", text: "struct Seed {\n    project: Option<String>,\n}" },
  ];
  const canonical = [
    {
      name: "routines/model.rs",
      text: 'struct Definition {\n    #[serde(alias = "project")]\n    pub space_id: String,\n    #[serde(rename = "sessionId", alias = "thread")]\n    pub thread_id: Option<String>,\n}',
    },
    old[1],
    {
      name: "flows.rs",
      text: 'struct Seed {\n    #[serde(rename = "projectId", alias = "project")]\n    project_id: Option<String>,\n}',
    },
  ];
  const reports = (files) =>
    inspectJsonKeyNames(files).filter(
      (line) => line.startsWith("routines/model.rs:") || line.startsWith("extensions/"),
    );
  assert.match(reports(old).join("\n"), /legacy JSON read/u);
  assert.match(reports(old).join("\n"), /reintroduces project/u);
  assert.deepEqual(reports(canonical), []);
  assert.ok(inspectJsonKeyNames(old).includes("flows.rs: Seed reintroduces project"));
  assert.ok(!inspectJsonKeyNames(canonical).some((error) => error.startsWith("flows.rs:")));
});

test("S6 large table scan count is unchanged with 100,000 messages and jobs", async () => {
  const fixture = `
    INSERT INTO spaces(id,kind,name,org) VALUES('synthetic','project','Synthetic','personal');
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<400)
      INSERT INTO threads(id,space_id,title) SELECT 'thread-'||i,'synthetic','Synthetic' FROM seq;
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<100000)
      INSERT INTO messages(thread_id,role,body)
        SELECT 'thread-'||(1+(i%400)),'user','Synthetic' FROM seq;
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<100000)
      INSERT INTO run_jobs(id,thread_id,record)
        SELECT 'job-'||i,'thread-'||(1+(i%400)),'{"state":"waiting","nextAt":0}' FROM seq;
  `;
  const before = await inspectRepository(process.cwd());
  const populated = await inspectRepository(process.cwd(), fixture);
  assert.equal(before.largeTableScans.length, BUDGET.largeTableScans);
  assert.deepEqual(populated.largeTableScans, before.largeTableScans);
});

test("only pure FTS sync is exempt", () => {
  const found = inspectSchema(`${PARENTS}
    CREATE VIRTUAL TABLE sample_fts USING fts5(body);
    CREATE TRIGGER pure AFTER INSERT ON messages BEGIN
      INSERT INTO sample_fts(body) VALUES(new.body);
    END;
    CREATE TRIGGER mixed AFTER INSERT ON messages BEGIN
      INSERT INTO sample_fts(body) VALUES(new.body);
      DELETE FROM threads;
    END;`);
  assert.deepEqual(found.triggers, ["mixed"]);
});
