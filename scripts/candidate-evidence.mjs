import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { auditDistribution } from "./audit-distribution.mjs";
import { inspectPackagedContracts } from "./packaged-contracts.mjs";

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
export function stageFromTag(ref, privateRepository) {
  const match = /^refs\/tags\/v\d+\.\d+\.\d+(?:-(private|beta)\.\d+)?$/.exec(ref);
  if (!match) throw Error("Expected a version tag");
  const stage = match[1] ?? "v1";
  if (stage === "private" && !privateRepository)
    throw Error("Use a private repository or run locally for private candidates");
  return stage;
}
export async function candidateManifest(
  dir,
  { source, stage, file, scope, observations, sourceArchiveFile },
) {
  if (
    !["private", "beta", "v1"].includes(stage) ||
    !(/^[0-9a-f]{40}$/.test(source) || source === "local")
  )
    throw Error("Invalid source or stage");
  if (basename(file) !== file || !file)
    throw Error("Expected the packaged candidate in the output directory");
  const candidate = await sha256(join(dir, file));
  let sourceArchive;
  if (sourceArchiveFile !== undefined) {
    if (
      !sourceArchiveFile ||
      basename(sourceArchiveFile) !== sourceArchiveFile ||
      sourceArchiveFile === file
    )
      throw Error("Expected a separate packaged source archive");
    sourceArchive = { file: sourceArchiveFile, sha256: await sha256(join(dir, sourceArchiveFile)) };
  }
  const pending = new Set(scope);
  const receipts = [];
  await mkdir(join(dir, "observations"), { recursive: true });
  for (const observation of observations) {
    const { id, test, observed, evidence } = observation;
    if (!pending.delete(id) || !/^[\w-]+$/.test(id) || !test || !observed || !evidence)
      throw Error("Invalid or repeated observation");
    const report = `observations/${id}.json`;
    const data = `${JSON.stringify({ id, source, stage, candidate, status: "passed", sourceArchiveSha256: sourceArchive?.sha256, test, observed, evidence }, null, 2)}\n`;
    await writeFile(join(dir, report), data);
    receipts.push({
      id,
      test,
      observed,
      status: "passed",
      candidate,
      file: report,
      sha256: await sha256(join(dir, report)),
    });
  }
  const manifest = {
    schemaVersion: 2,
    source,
    stage,
    file,
    sha256: candidate,
    sourceArchive,
    receipts,
    pending: [...pending],
  };
  await writeFile(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}
if (import.meta.main) {
  const [app, archive, output] = process.argv.slice(2);
  if (!app || !archive || !output)
    throw Error("Pass the macOS app, source archive and a new evidence directory");
  const stage = process.env.GITHUB_ACTIONS
    ? stageFromTag(
        process.env.T2E_CANDIDATE_REF ?? "",
        process.env.T2E_PRIVATE_REPOSITORY === "true",
      )
    : "private";
  const source = process.env.GITHUB_ACTIONS ? process.env.GITHUB_SHA : "local";
  const { features, acceptance, quality } = JSON.parse(
    await readFile(new URL("../quality/release-scope.json", import.meta.url), "utf8"),
  );
  const target = resolve(output);
  await mkdir(dirname(target), { recursive: true });
  const dir = await mkdtemp(join(dirname(target), "candidate-build-"));
  try {
    const file = "desktop.zip";
    await copyFile(archive, join(dir, "source.tar.gz"));
    execFileSync("ditto", ["-c", "-k", "--keepParent", resolve(app), join(dir, file)]);
    const unpacked = join(dir, "inspection");
    await mkdir(unpacked);
    execFileSync("ditto", ["-x", "-k", join(dir, file), unpacked]);
    const findings = await auditDistribution(
      join(dir, "source.tar.gz"),
      join(unpacked, basename(app)),
    );
    const contracts = await inspectPackagedContracts(
      join(unpacked, basename(app), "Contents", "Resources"),
      join(dir, "source.tar.gz"),
    );
    await rm(unpacked, { recursive: true });
    const manifest = await candidateManifest(dir, {
      source,
      stage,
      file,
      scope: [...features, ...acceptance, ...quality],
      sourceArchiveFile: "source.tar.gz",
      observations: [
        ...contracts,
        {
          id: "artifact-audit",
          test: "auditDistribution of extracted desktop.zip",
          observed:
            "The packaged application, browser extension and pinned Kit sources matched the recorded notices and manifests.",
          evidence: { sourceArchiveSha256: await sha256(join(dir, "source.tar.gz")), findings },
        },
      ],
    });
    await rename(dir, target);
    console.log(
      `Collected ${manifest.receipts.length} receipts. Still required: ${manifest.pending.length}.`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
