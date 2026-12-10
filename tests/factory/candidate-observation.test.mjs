import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { candidateManifest } from "../../scripts/candidate-evidence.mjs";
import { addObservation } from "../../scripts/candidate-observation.mjs";
import { verifyCandidate } from "../../scripts/release-gate.mjs";

test("a candidate can collect additional outcomes without repackaging, while a later failed verification blocks promotion", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-candidate-attempt-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "app.zip"), "test-only archived bundle");
  await writeFile(join(root, "source.tar.gz"), "test-only source");
  const manifest = await candidateManifest(root, {
    source: "local",
    stage: "private",
    file: "app.zip",
    sourceArchiveFile: "source.tar.gz",
    scope: ["AC-01"],
    observations: [],
  });
  const evidence = join(root, "smoke.log");
  await writeFile(evidence, "isolated profile opened and connection count was zero");
  const digest = createHash("sha256")
    .update(await readFile(evidence))
    .digest("hex");
  const result = {
    id: "AC-01",
    source: manifest.source,
    stage: manifest.stage,
    candidate: manifest.sha256,
    sourceArchiveSha256: manifest.sourceArchive.sha256,
    status: "passed",
    test: "open clean profile",
    observed: "zero connected accounts",
    sha256: digest,
  };
  await assert.rejects(
    addObservation(root, { ...result, candidate: "1".repeat(64) }, evidence),
    /candidate/i,
  );
  await assert.rejects(
    addObservation(root, { ...result, sha256: "0".repeat(64) }, evidence),
    /hash/i,
  );
  await assert.rejects(
    addObservation(root, { ...result, sourceArchiveSha256: "a".repeat(64) }, evidence),
    /source archive/i,
  );
  const saved = await addObservation(root, result, evidence);
  const again = await addObservation(root, result, evidence);
  assert.equal(again.history.length, 1);
  assert.deepEqual(again, saved);
  await verifyCandidate(root, ["AC-01"], saved, { requireSourceArchive: true });
  const file = join(root, saved.history[0].attachment.file);
  await writeFile(file, "broken");
  await assert.rejects(verifyCandidate(root, ["AC-01"], saved), /hash mismatch/);
  await writeFile(file, await readFile(evidence));
  const failed = await addObservation(
    root,
    { ...result, status: "failed", observed: "restore failed" },
    evidence,
  );
  assert.equal(failed.history.length, 2);
  assert.deepEqual(failed.pending, ["AC-01"]);
  await assert.rejects(verifyCandidate(root, ["AC-01"], failed), /Missing/);
  const retried = await addObservation(root, result, evidence);
  assert.equal(retried.history.length, 3);
  assert.deepEqual(retried.pending, []);
  assert.equal(retried.sha256, manifest.sha256);
  await writeFile(join(root, failed.history[1].file), "altered history");
  await assert.rejects(verifyCandidate(root, ["AC-01"], retried), /hash mismatch/);
});

test("concurrent observations keep both results and retain the initial packaged observation after a retry", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "candidate-concurrent-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "app.zip"), "archived application");
  await writeFile(join(root, "source.tar.gz"), "source before testing");
  const scope = ["AC-01", "AC-02"];
  const manifest = await candidateManifest(root, {
    source: "local",
    stage: "private",
    file: "app.zip",
    sourceArchiveFile: "source.tar.gz",
    scope,
    observations: [
      { id: "AC-01", test: "open candidate", observed: "opened", evidence: { count: 1 } },
    ],
  });
  const evidence = join(root, "observation.log");
  await writeFile(evidence, "verified twice");
  const result = {
    candidate: manifest.sha256,
    sourceArchiveSha256: manifest.sourceArchive.sha256,
    source: manifest.source,
    stage: manifest.stage,
    status: "passed",
    test: "retest",
    observed: "opened twice",
    sha256: createHash("sha256")
      .update(await readFile(evidence))
      .digest("hex"),
  };
  await Promise.all(scope.map((id) => addObservation(root, { ...result, id }, evidence)));
  const full = JSON.parse(await readFile(join(root, "manifest.json")));
  assert.deepEqual(new Set(full.receipts.map((row) => row.id)), new Set(scope));
  assert.equal(full.history.filter((row) => row.id === "AC-01").length, 2);
  assert.equal(full.history.find((row) => row.id === "AC-01").file, manifest.receipts[0].file);
  assert.equal(await readFile(join(root, "source.tar.gz"), "utf8"), "source before testing");
  await verifyCandidate(root, scope, full);
  const reversed = structuredClone(full);
  reversed.history.push(reversed.history.find((row) => row.id === "AC-01"));
  await assert.rejects(verifyCandidate(root, scope, reversed), /latest/i);
});
