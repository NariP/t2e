import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  DEV_ID,
  appRunning,
  runningWork,
  signingIdentity,
  untilIdle,
} from "../../scripts/dev-app.mjs";
import { knownVersion } from "../../scripts/dev-profile.mjs";

test("the dev app build uses its own bundle name and identifier", async () => {
  const config = JSON.parse(await readFile("src-tauri/tauri.dev.conf.json", "utf8"));
  assert.deepEqual(config, { productName: "t2e.Dev", identifier: DEV_ID });
  const scripts = JSON.parse(await readFile("package.json", "utf8")).scripts;
  assert.equal(scripts["package:dev"], "node scripts/dev-app.mjs");
  assert.equal(scripts["install:dev"], "node scripts/dev-app.mjs --install");
});

test("the Developer ID identity is picked from the keychain list, never a development one", () => {
  const list = `  1) AAAA "Apple Development: Sample Person (TEAM000001)"
  2) BBBB "Developer ID Application: Sample Person (TEAM000001)"
     2 valid identities found`;
  assert.equal(signingIdentity(list), "Developer ID Application: Sample Person (TEAM000001)");
  assert.equal(
    signingIdentity('  1) AAAA "Apple Development: Sample Person (TEAM000001)"'),
    undefined,
  );
});

for (const [version, threadColumn] of [
  [1, "thread"],
  [2, "thread_id"],
  [knownVersion(), "thread_id"],
]) {
  test(`installing is held back while a conversation is still working in version ${version}`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "t2e-dev-app-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "workspace.sqlite3");
    assert.deepEqual(runningWork(file), [], "a profile that was never opened has no work");
    const db = new DatabaseSync(file);
    db.exec(`PRAGMA user_version=${version};
      CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT);
      CREATE TABLE run_jobs(id TEXT PRIMARY KEY,${threadColumn} TEXT,record TEXT);
      CREATE TABLE deliveries(request TEXT,${threadColumn} TEXT,text TEXT,state TEXT);
      INSERT INTO threads VALUES('a','Build bot'),('b','Done chat'),('c','Sending');
      INSERT INTO run_jobs VALUES('1','a','{"state":"running"}'),('2','b','{"state":"succeeded"}'),
        ('3','b','{"state":"uncertain"}'),('6','b','{"state":"waiting"}');
      INSERT INTO deliveries VALUES('4','c','hi','submitted'),('5','b','hi','done');`);
    db.close();
    assert.deepEqual(runningWork(file).sort(), ["Build bot", "Sending"]);
  });
}

test("a workspace written by a newer checkout is not touched", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-dev-app-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "workspace.sqlite3");
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA user_version=${knownVersion() + 1}`);
  db.close();
  assert.throws(() => runningWork(file), /newer version/);
});

test("helper processes that share the app binary do not count as the app still running", () => {
  const bin = "/Applications/t2e.Dev.app/Contents/MacOS/t2e";
  assert.equal(appRunning([`3440 ${bin}`]), true);
  assert.equal(
    appRunning([`96602 ${bin} --collect-notifications`, `3468 ${bin} chrome-extension://sample/`]),
    false,
  );
  assert.equal(appRunning([`96602 ${bin} --collect-notifications`, `3440 ${bin}`]), true);
  assert.equal(
    appRunning([`7 ${bin} --some-new-flag`]),
    true,
    "unknown arguments stay on the safe side",
  );
  assert.equal(appRunning(["", "812 /usr/bin/other"]), false);
  assert.equal(
    appRunning([`90 /bin/zsh -c ls -la ${bin}`, `91 sample ${bin}`]),
    false,
    "a command that only mentions the app is not the app",
  );
});

test("an install waits for working conversations only when asked, and force never waits", async () => {
  const answers = [["Build bot", "Build bot"], ["Build bot"], []];
  let asked = 0;
  let paused = 0;
  const working = () => answers[Math.min(asked++, answers.length - 1)];
  await untilIdle(working, { wait: true, pause: async () => paused++ });
  assert.equal(paused, 2);
  asked = 0;
  await assert.rejects(untilIdle(working), /1 conversation\(s\) are still working: Build bot\./);
  await untilIdle(() => assert.fail("force does not look"), { force: true });
  await assert.rejects(
    untilIdle(() => ["Stuck"], { wait: true, tries: 3, pause: async () => paused++ }),
    /still working: Stuck/,
  );
  assert.equal(paused, 5);
});
