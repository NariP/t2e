import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { knownVersion, withDevProfile } from "../../scripts/dev-profile.mjs";

test("development window gets a consistent private copy; nested auth and future jobs stay behind", async (t) => {
  const source = await mkdtemp(join(tmpdir(), "t2e-dev-source-"));
  t.after(() => rm(source, { recursive: true, force: true }));
  const db = new DatabaseSync(join(source, "workspace.sqlite3"));
  t.after(() => db.close());
  db.exec(
    "PRAGMA journal_mode=WAL;CREATE TABLE sample(note TEXT);INSERT INTO sample VALUES('before')",
  );
  await mkdir(join(source, "settings"));
  await writeFile(
    join(source, "settings", "organizations.json"),
    JSON.stringify({
      organizations: [{ id: "personal", name: "Personal", color: "#123456" }],
      accounts: [{ id: "fixture-key" }],
      current: "personal",
      defaults: [],
    }),
  );
  await writeFile(
    join(source, "settings", "onboarding.json"),
    JSON.stringify({
      runner: "codex",
      language: "ko",
      guideFinished: true,
      chrome: { personal: [{ name: "Real", id: "ignored" }] },
    }),
  );
  for (const name of ["vault.sqlite", "jobs.json", "chrome", "auth.json"])
    await writeFile(join(source, name), "sensitive fixture");
  let temporary;
  await withDevProfile(source, async (env) => {
    temporary = env.T2E_PROFILE_ROOT;
    assert.equal(env.T2E_DEV_INSTANCE, "1");
    assert.notEqual(temporary, source);
    assert.deepEqual((await readdir(temporary)).sort(), ["settings", "workspace.sqlite3"]);
    assert.deepEqual(
      JSON.parse(await readFile(join(temporary, "settings", "organizations.json"), "utf8"))
        .accounts,
      [],
    );
    assert.deepEqual(
      JSON.parse(await readFile(join(temporary, "settings", "onboarding.json"), "utf8")).chrome,
      {},
    );
    const copy = new DatabaseSync(join(temporary, "workspace.sqlite3"));
    try {
      assert.equal(copy.prepare("SELECT note FROM sample").get().note, "before");
      copy.exec("UPDATE sample SET note='after'");
    } finally {
      copy.close();
    }
  });
  assert.equal(db.prepare("SELECT note FROM sample").get().note, "before");
  await assert.rejects(lstat(temporary), { code: "ENOENT" });
});

test("empty development profile opens without importing; a symlinked source is rejected", async (t) => {
  await withDevProfile(null, async (env) =>
    assert.deepEqual(await readdir(env.T2E_PROFILE_ROOT), []),
  );
  const source = await mkdtemp(join(tmpdir(), "t2e-dev-source-"));
  t.after(() => rm(source, { recursive: true, force: true }));
  await writeFile(join(source, "private"), "fixture");
  await symlink("private", join(source, "workspace.sqlite3"));
  await assert.rejects(
    withDevProfile(source, async () => assert.fail("must not start")),
    /regular file/,
  );
});

test("cloned development SQLite strips runner_profiles.account_hint without changing source", async (t) => {
  const source = await mkdtemp(join(tmpdir(), "t2e-dev-profiles-"));
  t.after(() => rm(source, { recursive: true, force: true }));
  const db = new DatabaseSync(join(source, "workspace.sqlite3"));
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE runner_profiles(id TEXT PRIMARY KEY, runner TEXT NOT NULL, label TEXT NOT NULL, account_hint TEXT NOT NULL DEFAULT '', org TEXT, is_active INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);" +
      "INSERT INTO runner_profiles VALUES('prof_claude_work','claude','Work','real-user@work.example','company',1,100,100);",
  );
  await withDevProfile(source, async (env) => {
    const copy = new DatabaseSync(join(env.T2E_PROFILE_ROOT, "workspace.sqlite3"));
    try {
      const row = copy
        .prepare("SELECT label, account_hint FROM runner_profiles WHERE id=?")
        .get("prof_claude_work");
      assert.equal(row.label, "Work");
      assert.equal(row.account_hint, "");
    } finally {
      copy.close();
    }
  });
  const srcRow = db
    .prepare("SELECT account_hint FROM runner_profiles WHERE id=?")
    .get("prof_claude_work");
  assert.equal(srcRow.account_hint, "real-user@work.example");
});

test("the copy keeps the schema version and a newer workspace is refused", async (t) => {
  const source = await mkdtemp(join(tmpdir(), "t2e-dev-version-"));
  t.after(() => rm(source, { recursive: true, force: true }));
  const db = new DatabaseSync(join(source, "workspace.sqlite3"));
  t.after(() => db.close());
  db.exec("CREATE TABLE sample(note TEXT); PRAGMA user_version=1");
  await withDevProfile(source, async (env) => {
    const copy = new DatabaseSync(join(env.T2E_PROFILE_ROOT, "workspace.sqlite3"));
    try {
      assert.equal(copy.prepare("PRAGMA user_version").get().user_version, 1);
    } finally {
      copy.close();
    }
  });
  db.exec(`PRAGMA user_version=${knownVersion() + 1}`);
  await assert.rejects(
    withDevProfile(source, async () => assert.fail("must not start")),
    /newer version/,
  );
});

test("S7 copies split attachments and refuses a copy with missing referenced objects", async (t) => {
  const source = await mkdtemp(join(tmpdir(), "t2e-dev-media-"));
  t.after(() => rm(source, { recursive: true, force: true }));
  const workspace = new DatabaseSync(join(source, "workspace.sqlite3"));
  workspace.exec(`PRAGMA user_version=3;
    CREATE TABLE media_links(digest TEXT);
    CREATE TABLE media_drafts(digest TEXT);
    CREATE TABLE message_attachments(digest TEXT);
    INSERT INTO media_links VALUES('fixture');`);
  workspace.close();
  const media = new DatabaseSync(join(source, "media.sqlite3"));
  try {
    media.exec(`PRAGMA user_version=1;
      CREATE TABLE media_objects(digest TEXT PRIMARY KEY);
      CREATE TABLE media_chunks(digest TEXT, sequence INTEGER, data BLOB);
      INSERT INTO media_objects VALUES('fixture');
      INSERT INTO media_chunks VALUES('fixture',0,X'010203');`);
    await withDevProfile(source, async (env) => {
      assert.ok((await readdir(env.T2E_PROFILE_ROOT)).includes("media.sqlite3"));
      const copied = new DatabaseSync(join(env.T2E_PROFILE_ROOT, "media.sqlite3"), {
        readOnly: true,
      });
      try {
        assert.equal(
          copied.prepare("SELECT hex(data) AS bytes FROM media_chunks").get().bytes,
          "010203",
        );
      } finally {
        copied.close();
      }
    });
    media.exec("DELETE FROM media_objects");
    await assert.rejects(
      withDevProfile(source, async () => assert.fail("must not open the incomplete copy")),
      /Attachments changed during the copy/,
    );
  } finally {
    media.close();
  }
});
