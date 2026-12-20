import assert from "node:assert/strict";
import test from "node:test";
import {
  BUDGET,
  budgetProblems,
  inspectPlans,
  inspectRepository,
  inspectSchema,
  inspectSources,
} from "../../scripts/schema-guard.mjs";

const PARENTS = `
  CREATE TABLE threads(id TEXT PRIMARY KEY) STRICT;
  CREATE TABLE messages(id INTEGER PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id), body TEXT NOT NULL) STRICT;
  CREATE INDEX messages_by_thread ON messages(thread,id);
`;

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
  assert.deepEqual(found.timeNames, ["times.created", "times.stamp", "times.seen_at"]);
});

test("a thread column needs a foreign key", () => {
  const found = inspectSchema(`${PARENTS}
    CREATE TABLE loose_refs(id INTEGER PRIMARY KEY, thread TEXT NOT NULL, thread_id TEXT) STRICT;`);
  assert.deepEqual(found.threadRefWithoutFk, ["loose_refs.thread", "loose_refs.thread_id"]);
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
  assert.equal(BUDGET.deferredTransactions, 0);
});
