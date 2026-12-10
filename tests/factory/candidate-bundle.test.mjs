import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { candidateManifest, stageFromTag } from "../../scripts/candidate-evidence.mjs";
import { verifyCandidate } from "../../scripts/release-gate.mjs";
test("a candidate archive carries its actual audit, keeps unobserved IDs missing and fails after editing evidence", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "candidate-progress-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "desktop.zip"), "example candidate");
  await writeFile(join(dir, "source.tar.gz"), "fixture source");
  const source = "a".repeat(40);
  const scope = ["artifact-audit", "AC-01"];
  const audit = {
    id: "artifact-audit",
    test: "package audit",
    observed: "notices match inspected archive",
    evidence: { notices: 3 },
  };
  const manifest = await candidateManifest(dir, {
    source,
    stage: "private",
    file: "desktop.zip",
    scope,
    sourceArchiveFile: "source.tar.gz",
    observations: [audit],
  });
  assert.deepEqual(manifest.pending, ["AC-01"]);
  assert.equal(manifest.sha256, createHash("sha256").update("example candidate").digest("hex"));
  await verifyCandidate(dir, ["artifact-audit"], manifest, { source, stage: "private" });
  await assert.rejects(verifyCandidate(dir, scope, manifest), /Missing 1/);
  const saved = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  assert.equal(saved.receipts[0].candidate, manifest.sha256);
  const relabeled = structuredClone(saved);
  relabeled.receipts[0].observed = "Independent installation passed";
  await assert.rejects(verifyCandidate(dir, ["artifact-audit"], relabeled), /observation.*match/i);
  await writeFile(join(dir, "source.tar.gz"), "changed source");
  await assert.rejects(verifyCandidate(dir, ["artifact-audit"], saved), /hash mismatch/);
  const mismatchedSource = structuredClone(saved);
  mismatchedSource.sourceArchive.sha256 = createHash("sha256")
    .update("changed source")
    .digest("hex");
  await assert.rejects(
    verifyCandidate(dir, ["artifact-audit"], mismatchedSource),
    /observation.*match/i,
  );
  await writeFile(join(dir, "source.tar.gz"), "fixture source");
  await writeFile(join(dir, saved.receipts[0].file), "changed");
  await assert.rejects(verifyCandidate(dir, ["artifact-audit"], saved), /hash mismatch/);
});
test("private candidates stay off public CI artifacts while release candidates require a matching explicit tag", () => {
  assert.equal(stageFromTag("refs/tags/v1.0.0-beta.2", false), "beta");
  assert.equal(stageFromTag("refs/tags/v1.2.3", false), "v1");
  assert.equal(stageFromTag("refs/tags/v0.1.0-private.4", true), "private");
  assert.throws(() => stageFromTag("refs/tags/v0.1.0-private.4", false), /private/);
  assert.throws(() => stageFromTag("refs/heads/master", true), /tag/);
});
