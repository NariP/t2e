import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  checksums,
  prebuiltState,
  verifyPrebuilt,
  waitForPrebuilt,
} from "../../scripts/prebuilt-release.mjs";

const run = (status, conclusion = null, extra = {}) => ({
  id: 1,
  run_number: 1,
  event: "push",
  head_branch: "release/0.1",
  status,
  conclusion,
  ...extra,
});
const done = (extra) => run("completed", "success", extra);

test("a tag is published only when the build and the checks of the same commit both passed", () => {
  assert.deepEqual(prebuiltState({ build: [done({ id: 7 })], checks: [done()] }), {
    state: "ready",
    run: 7,
  });
  assert.equal(prebuiltState({ build: [done()], checks: [run("in_progress")] }).state, "wait");
  assert.equal(prebuiltState({ build: [run("queued")], checks: [done()] }).state, "wait");
  assert.equal(prebuiltState({ build: [], checks: [done()] }).state, "missing");
  const failed = prebuiltState({ build: [done()], checks: [run("completed", "failure")] });
  assert.equal(failed.state, "failed");
  assert.match(failed.reason, /checks/);
});

test("only pushes to a release branch count, and the newest run decides", () => {
  const other = [done({ event: "workflow_dispatch" }), done({ head_branch: "main" })];
  assert.equal(prebuiltState({ build: other, checks: [done()] }).state, "missing");
  const rows = [run("completed", "failure", { run_number: 3 }), done({ id: 9, run_number: 4 })];
  assert.equal(prebuiltState({ build: rows, checks: [done()] }).run, 9);
});

test("publishing waits for running work, then stops on a failure or when nothing was started", async () => {
  const replies = [
    { build: [run("in_progress")], checks: [run("queued")] },
    { build: [done({ id: 5 })], checks: [done()] },
  ];
  let naps = 0;
  const pause = async () => {
    naps++;
  };
  assert.equal(await waitForPrebuilt({ read: async () => replies.shift(), pause }), 5);
  assert.equal(naps, 1);
  await assert.rejects(
    waitForPrebuilt({
      read: async () => ({ build: [run("completed", "cancelled")], checks: [done()] }),
      pause,
    }),
    /build.*cancelled/,
  );
  naps = 0;
  await assert.rejects(
    waitForPrebuilt({ read: async () => ({ build: [], checks: [] }), pause, graceTries: 3 }),
    /release branch/,
  );
  assert.equal(naps, 3);
});

test("a prebuilt release must match its checksums and the tagged version", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-prebuilt-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = {
    "t2e-1.2.3-beta.1-aarch64.dmg": "disk",
    "t2e_aarch64.app.tar.gz": "archive",
    "latest.json": JSON.stringify({ version: "1.2.3-beta.1" }),
  };
  for (const [name, body] of Object.entries(files)) await writeFile(join(dir, name), body);
  await checksums(dir);
  const listed = await readFile(join(dir, "SHA256SUMS"), "utf8");
  assert.ok(listed.includes(createHash("sha256").update("disk").digest("hex")));
  await verifyPrebuilt(dir, "1.2.3-beta.1");
  await assert.rejects(verifyPrebuilt(dir, "1.2.3-beta.2"), /version/);
  await writeFile(join(dir, "extra.txt"), "x");
  await assert.rejects(verifyPrebuilt(dir, "1.2.3-beta.1"), /Unexpected/);
  await rm(join(dir, "extra.txt"));
  await writeFile(join(dir, "t2e_aarch64.app.tar.gz"), "changed");
  await assert.rejects(verifyPrebuilt(dir, "1.2.3-beta.1"), /checksum/i);
});

test("release branches build and verify, and tags only publish the prebuilt files", async () => {
  const release = await readFile(".github/workflows/release.yml", "utf8");
  const check = await readFile(".github/workflows/check.yml", "utf8");
  assert.match(release, /branches:\s*\['release\/\*\*'\]/);
  assert.match(check, /branches: \[main, develop, 'release\/\*\*'\]/);
  assert.doesNotMatch(check, /^ {4}tags:/m);
  assert.match(check, /startsWith\(github\.ref, 'refs\/heads\/release\/'\)/);
  assert.match(check, /src-tauri -> \.\.\/\.out\/cargo-target/);
  assert.match(
    check,
    /T2E_VERIFY_CACHE: \$\{\{ startsWith\(github\.ref, 'refs\/heads\/release\/'\) && '0' \|\| '1' \}\}/,
  );
  assert.match(check, /verification\.mjs merge/);
  assert.match(check, /regressions\.mjs/);
  const [, publish] = release.split("\n  publish:\n");
  const build = release.split("\n  build:\n")[1].split("\n  publish:\n")[0];
  assert.match(build, /github\.ref_type == 'branch'/);
  assert.doesNotMatch(build, /action-gh-release/);
  assert.match(publish, /github\.ref_type == 'tag'/);
  assert.match(publish, /runs-on: ubuntu/);
  assert.match(publish, /contents: write/);
  assert.match(publish, /prebuilt-release\.mjs wait/);
  assert.match(publish, /prebuilt-release\.mjs verify/);
  assert.doesNotMatch(publish, /secrets\.|release-macos\.mjs/);
});
