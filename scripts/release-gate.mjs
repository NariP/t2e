import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export async function verifyArtifact(root, file, expected) {
  if (
    typeof file !== "string" ||
    !file ||
    isAbsolute(file) ||
    file.split(/[\\/]/u).some((p) => p === ".." || !p)
  )
    throw new Error("Invalid evidence file");
  const path = join(root, file);
  const actual = await realpath(path);
  const inside = relative(root, actual);
  if (
    actual !== path ||
    inside.startsWith(`..${sep}`) ||
    inside === ".." ||
    !(await lstat(path)).isFile()
  )
    throw new Error(`Invalid linked or non-file evidence: ${file}`);
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  if (digest.digest("hex") !== expected) throw new Error(`Evidence hash mismatch: ${file}`);
}
async function readObservation(root, row, manifest) {
  await verifyArtifact(root, row.file, row.sha256);
  const receipt = JSON.parse(await readFile(join(root, row.file), "utf8"));
  if (
    receipt.id !== row.id ||
    receipt.source !== manifest.source ||
    (receipt.sourceArchiveSha256 !== undefined &&
      receipt.sourceArchiveSha256 !== manifest.sourceArchive?.sha256) ||
    receipt.stage !== manifest.stage ||
    receipt.candidate !== manifest.sha256 ||
    (receipt.status ?? "passed") !== row.status ||
    ![receipt.test, receipt.observed].every((v) => typeof v === "string" && v.trim()) ||
    !receipt.evidence
  )
    throw Error(`Observation does not match the recorded result: ${row.id}`);
  if (receipt.evidence.attachment) {
    const { file, sha256 } = receipt.evidence.attachment;
    await verifyArtifact(root, file, sha256);
  }
  return receipt;
}

async function verifyHistory(root, manifest) {
  const latest = new Map();
  for (const row of manifest.history ?? []) {
    if (!["passed", "failed", "not-run"].includes(row.status))
      throw Error(`Invalid historical status: ${row.id}`);
    await readObservation(root, row, manifest);
    latest.set(row.id, row);
  }
  for (const [id, row] of latest) {
    const receipt = manifest.receipts.find((r) => r.id === id);
    if (
      row.status === "passed"
        ? receipt?.sha256 !== row.sha256 || manifest.pending.includes(id)
        : receipt || !manifest.pending.includes(id)
    )
      throw Error(`Latest observation does not match candidate state: ${id}`);
  }
}

export async function verifyCandidate(dir, requirements, manifest, expected = {}) {
  const root = await realpath(dir);
  if (!["private", "beta", "v1"].includes(manifest.stage)) throw new Error("Unknown release stage");
  if (expected.stage && manifest.stage !== expected.stage) throw Error("Different candidate stage");
  if (expected.source && manifest.source !== expected.source)
    throw Error("Different source revision");
  await verifyArtifact(root, manifest.file, manifest.sha256);
  if (expected.requireSourceArchive && (manifest.schemaVersion !== 2 || !manifest.sourceArchive))
    throw Error("Missing bound source archive");
  if (manifest.sourceArchive)
    await verifyArtifact(root, manifest.sourceArchive.file, manifest.sourceArchive.sha256);
  if (!Array.isArray(manifest.receipts)) throw new Error("Missing receipts");
  if (manifest.schemaVersion === 2) await verifyHistory(root, manifest);
  const required = new Set(requirements);
  if (!required.size || required.size !== requirements.length)
    throw new Error("Release scope is empty or repeated");
  const seen = new Set();
  for (const row of manifest.receipts) {
    if (!required.has(row.id)) throw new Error(`Unknown ID: ${row.id}`);
    if (seen.has(row.id)) throw new Error(`Duplicate ID: ${row.id}`);
    if (row.status !== "passed") throw new Error(`Expected passed: ${row.id}`);
    if (row.candidate !== manifest.sha256) throw new Error(`Different candidate: ${row.id}`);
    if (
      typeof row.test !== "string" ||
      !row.test.trim() ||
      typeof row.observed !== "string" ||
      !row.observed.trim()
    )
      throw new Error(`Missing observation: ${row.id}`);
    if (manifest.schemaVersion === 2) {
      const receipt = await readObservation(root, row, manifest);
      if (receipt.test !== row.test || receipt.observed !== row.observed)
        throw Error(`Observation does not match the recorded result: ${row.id}`);
    } else {
      await verifyArtifact(root, row.file, row.sha256);
    }
    seen.add(row.id);
  }
  const missing = [...required].filter((id) => !seen.has(id));
  if (missing.length) throw new Error(`Missing ${missing.length} receipts: ${missing.join(", ")}`);
  return { stage: manifest.stage, verified: seen.size, sha256: manifest.sha256 };
}
if (import.meta.main) {
  const file = process.argv[2];
  if (!file) throw new Error("Pass a candidate evidence manifest.");
  const scope = JSON.parse(
    await readFile(new URL("../quality/release-scope.json", import.meta.url), "utf8"),
  );
  const manifest = JSON.parse(await readFile(file, "utf8"));
  const result = await verifyCandidate(
    dirname(resolve(file)),
    [...scope.features, ...scope.acceptance, ...scope.quality],
    manifest,
    {
      stage: process.env.T2E_EXPECTED_STAGE,
      source: process.env.T2E_EXPECTED_SOURCE,
      requireSourceArchive: true,
    },
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
