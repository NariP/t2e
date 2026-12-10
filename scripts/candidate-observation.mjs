import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { verifyArtifact } from "./release-gate.mjs";

const digest = (data) => createHash("sha256").update(data).digest("hex");
async function hashFile(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
async function recordObservation(root, input, evidence) {
  const file = join(root, "manifest.json");
  const manifest = JSON.parse(await readFile(file, "utf8"));
  if (
    manifest.schemaVersion !== 2 ||
    !manifest.sourceArchive ||
    input.candidate !== manifest.sha256 ||
    input.source !== manifest.source ||
    input.stage !== manifest.stage
  )
    throw Error("Observation belongs to a different candidate, source or stage");
  if (input.sourceArchiveSha256 !== manifest.sourceArchive.sha256)
    throw Error("Observation belongs to a different source archive");
  const { id, status, test, observed, sha256 } = input;
  if (
    ![...manifest.pending, ...manifest.receipts.map((r) => r.id)].includes(id) ||
    !["passed", "failed", "not-run"].includes(status) ||
    ![test, observed].every((v) => typeof v === "string" && v.trim()) ||
    !/^[a-f0-9]{64}$/.test(sha256)
  )
    throw Error("Invalid observation or ID");
  await verifyArtifact(root, manifest.file, manifest.sha256);
  await verifyArtifact(root, manifest.sourceArchive.file, manifest.sourceArchive.sha256);
  if (!(await lstat(evidence)).isFile()) throw Error("Select an evidence file");
  const attachments = join(root, "attachments");
  await mkdir(attachments, { recursive: true });
  const attachment = { file: `attachments/${sha256}`, sha256 };
  const pending = join(attachments, `.capture-${randomUUID()}`);
  try {
    await copyFile(evidence, pending);
    if ((await hashFile(pending)) !== sha256) throw Error("Observation attachment hash mismatch");
    try {
      await link(pending, join(root, attachment.file));
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      await verifyArtifact(root, attachment.file, sha256);
    }
  } finally {
    await rm(pending, { force: true });
  }
  const history = manifest.history ?? [];
  const data = {
    id,
    source: manifest.source,
    sourceArchiveSha256: input.sourceArchiveSha256,
    stage: manifest.stage,
    candidate: manifest.sha256,
    status,
    test,
    observed,
    evidence: { attachment },
  };
  const contents = `${JSON.stringify(data, null, 2)}\n`;
  const fingerprint = digest(contents);
  if (history.findLast((row) => row.id === id)?.sha256 === fingerprint) return manifest;
  const previous = manifest.receipts.find((row) => row.id === id);
  if (previous && !history.some((row) => row.id === id)) {
    history.push({ id, status: previous.status, file: previous.file, sha256: previous.sha256 });
  }
  const report = `observations/${id}-${fingerprint}.json`;
  await writeFile(join(root, report), contents);
  history.push({ id, status, file: report, sha256: fingerprint, attachment });
  manifest.history = history;
  manifest.receipts = manifest.receipts.filter((row) => row.id !== id);
  manifest.pending = manifest.pending.filter((value) => value !== id);
  if (status === "passed") {
    manifest.receipts.push({
      id,
      status,
      candidate: manifest.sha256,
      test,
      observed,
      file: report,
      sha256: fingerprint,
    });
  } else {
    manifest.pending.push(id);
  }
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
  return manifest;
}
async function withCandidateLock(root, input, evidence) {
  const lock = new DatabaseSync(join(root, ".observations.lock.sqlite"));
  try {
    lock.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
    return await recordObservation(root, input, evidence);
  } finally {
    lock.close();
  }
}
const pendingWrites = new Map();

export async function addObservation(dir, input, evidence) {
  const root = await realpath(dir);
  const previous = pendingWrites.get(root) ?? Promise.resolve();
  const write = previous.then(
    () => withCandidateLock(root, input, evidence),
    () => withCandidateLock(root, input, evidence),
  );
  pendingWrites.set(root, write);
  try {
    return await write;
  } finally {
    if (pendingWrites.get(root) === write) pendingWrites.delete(root);
  }
}

if (import.meta.main) {
  const [dir, result, evidence] = process.argv.slice(2);
  if (!dir || !result || !evidence)
    throw Error("Pass the candidate directory, the observation JSON and its evidence file");
  const updated = await addObservation(dir, JSON.parse(await readFile(result, "utf8")), evidence);
  console.log(`${updated.receipts.length} passed; ${updated.pending.length} still required.`);
}
