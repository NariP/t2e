import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { verifyCandidate } from "../../scripts/release-gate.mjs";

test("candidate gate requires unique positive receipts matching the candidate and immutable observations", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-proof-"));
  const { rm } = await import("node:fs/promises");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const digest = (v) => createHash("sha256").update(v).digest("hex");
  await writeFile(join(dir, "app.zip"), "binary");
  await mkdir(join(dir, "observations"));
  const body = "one scoped write, zero outbound calls";
  await writeFile(join(dir, "observations", "run.txt"), body);
  const one = {
    id: "F01-01",
    status: "passed",
    candidate: digest("binary"),
    test: "filesystem reconnect",
    observed: body,
    file: "observations/run.txt",
    sha256: digest(body),
  };
  const input = { stage: "private", file: "app.zip", sha256: digest("binary"), receipts: [one] };
  const check = (v) => verifyCandidate(dir, ["F01-01"], v);
  await check(input);
  await assert.rejects(verifyCandidate(dir, ["F01-01"], input, { stage: "beta" }), /stage/);
  await assert.rejects(
    verifyCandidate(dir, ["F01-01"], input, { source: "1".repeat(40) }),
    /revision/,
  );
  await assert.rejects(check({ ...input, receipts: [] }), /Missing/);
  await assert.rejects(check({ ...input, receipts: [one, one] }), /Duplicate/);
  await assert.rejects(check({ ...input, receipts: [{ ...one, status: "skipped" }] }), /passed/);
  await assert.rejects(
    check({ ...input, receipts: [{ ...one, candidate: digest("previous") }] }),
    /candidate/,
  );
  await assert.rejects(check({ ...input, receipts: [{ ...one, id: "F01-03" }] }), /Unknown/);
  await symlink(join(dir, "observations", "run.txt"), join(dir, "linked"));
  await assert.rejects(check({ ...input, receipts: [{ ...one, file: "linked" }] }), /link/);
  await writeFile(join(dir, "observations", "run.txt"), "modified");
  await assert.rejects(check(input), /hash/);
});

test("the release gate invoked through a symlink still blocks a candidate with missing results", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "t2e-release-command-"));
  const { rm } = await import("node:fs/promises");
  t.after(() => rm(temp, { recursive: true, force: true }));
  const alias = join(temp, "check-candidate.mjs");
  await symlink(new URL("../../scripts/release-gate.mjs", import.meta.url), alias);
  const command = spawnSync(process.execPath, [alias], { encoding: "utf8" });
  assert.notEqual(command.status, 0);
  assert.match(command.stderr, /Pass a candidate evidence manifest/);
  const digest = createHash("sha256").update("fixture").digest("hex");
  await writeFile(join(temp, "app.zip"), "fixture");
  await writeFile(join(temp, "source.tar.gz"), "fixture");
  const manifest = join(temp, "manifest.json");
  await writeFile(
    manifest,
    JSON.stringify({
      schemaVersion: 2,
      source: "local",
      stage: "private",
      file: "app.zip",
      sha256: digest,
      sourceArchive: { file: "source.tar.gz", sha256: digest },
      receipts: [],
      pending: [],
    }),
  );
  const blocked = spawnSync(process.execPath, [alias, manifest], { encoding: "utf8" });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /Missing [1-9]\d* receipts/);
});
