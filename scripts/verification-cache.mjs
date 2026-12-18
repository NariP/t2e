import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { buildDependencyGraph, isGlobalInput, manifests } from "./verify-changed-plan.mjs";

export const CACHE_SCHEMA_VERSION = 1;

const declarationPattern = /^src-tauri\/declarations\/[^/]+\.json$/u;

function hashValue(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function fileRecord(fileHashes, path) {
  const info = fileHashes.get(path);
  if (!info) return [path, "missing", "missing"];
  return [path, info.kind, info.sha256];
}

function cratePrefixes(manifest) {
  const base = `${dirname(manifest)}/`;
  const list = [base, "vendor/agent-kit-task-queue/"];
  if (manifest === "src-tauri/Cargo.toml") list.push("integrations/agent-desktop/");
  if (manifest === "quality/rust-properties/Cargo.toml") list.push("integrations/chrome-host/");
  return list;
}

export function computeTargetDigests({
  sources,
  fileHashes,
  tests,
  environment = {
    platform: process.platform,
    arch: process.arch,
    node: process.version.split(".")[0],
  },
}) {
  const { forward } = buildDependencyGraph(sources);
  const allPaths = [...fileHashes.keys()].sort();
  const declarations = allPaths.filter((path) => declarationPattern.test(path));
  const globalEntries = allPaths
    .filter((path) => isGlobalInput(path))
    .map((path) => fileRecord(fileHashes, path));
  const globalDigest = hashValue([
    "global",
    CACHE_SCHEMA_VERSION,
    environment.platform,
    environment.arch,
    environment.node,
    globalEntries,
  ]);

  const crateDigests = new Map();
  for (const manifest of manifests) {
    const prefixes = cratePrefixes(manifest);
    const records = allPaths
      .filter((path) => prefixes.some((prefix) => path.startsWith(prefix)))
      .map((path) => fileRecord(fileHashes, path));
    crateDigests.set(manifest, hashValue(["crate", globalDigest, manifest, records]));
  }

  const manifestSet = new Set(manifests);
  const testDigests = new Map();
  for (const testFile of tests) {
    const seenNodes = new Set([testFile]);
    const queue = [testFile];
    const closureFiles = new Set([testFile]);
    const linkedCrates = new Set();
    let needsDeclarations = /^tests\/bridge\//u.test(testFile);

    for (const current of queue) {
      for (const dep of forward.get(current) ?? []) {
        if (seenNodes.has(dep)) continue;
        seenNodes.add(dep);
        if (dep.startsWith("folder:")) {
          const prefix = `${dep.slice("folder:".length)}/`;
          for (const path of allPaths) {
            if (!path.startsWith(prefix)) continue;
            closureFiles.add(path);
            if (sources.has(path) && !seenNodes.has(path)) {
              seenNodes.add(path);
              queue.push(path);
            }
          }
          continue;
        }
        closureFiles.add(dep);
        if (manifestSet.has(dep)) linkedCrates.add(dep);
        if (declarationPattern.test(dep)) needsDeclarations = true;
        queue.push(dep);
      }
    }

    if (needsDeclarations) {
      for (const path of declarations) closureFiles.add(path);
    }

    const fileRecords = [...closureFiles].sort().map((path) => fileRecord(fileHashes, path));
    const crateRecords = [...linkedCrates].sort().map((m) => [m, crateDigests.get(m)]);
    testDigests.set(
      testFile,
      hashValue(["node", CACHE_SCHEMA_VERSION, testFile, globalDigest, crateRecords, fileRecords]),
    );
  }

  return { globalDigest, tests: testDigests, crates: crateDigests };
}

export async function loadVerificationCache(cacheFile) {
  try {
    const parsed = JSON.parse(await readFile(cacheFile, "utf8"));
    if (parsed?.schemaVersion !== CACHE_SCHEMA_VERSION) {
      return { schemaVersion: CACHE_SCHEMA_VERSION, node: {}, rust: {} };
    }
    return {
      schemaVersion: CACHE_SCHEMA_VERSION,
      node: parsed.node && typeof parsed.node === "object" ? parsed.node : {},
      rust: parsed.rust && typeof parsed.rust === "object" ? parsed.rust : {},
    };
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    return { schemaVersion: CACHE_SCHEMA_VERSION, node: {}, rust: {} };
  }
}

export async function saveVerificationCache(cacheFile, cache) {
  await mkdir(dirname(cacheFile), { recursive: true });
  const temp = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, `${JSON.stringify(cache, null, 2)}\n`);
  await rename(temp, cacheFile);
}

export function mappedExpectations(plan) {
  const byFile = new Map();
  for (const entry of plan) {
    if (entry.suite !== "node" && entry.suite !== "rust") continue;
    const names = byFile.get(entry.file) ?? new Set();
    names.add(entry.name);
    byFile.set(entry.file, names);
  }
  return byFile;
}

function stripCacheMeta(row) {
  const { cached: _cached, cachedFrom: _cachedFrom, ...rest } = row;
  return rest;
}

function isCacheableRows(rows) {
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.some((r) => r.status === "passed") &&
    rows.every((r) => r.status === "passed" || r.status === "skipped")
  );
}

export function partitionCachedNodeTests({ tests, digests, cache, expectations }) {
  const toRun = [];
  const cachedFiles = [];
  const cachedRows = [];
  for (const file of tests) {
    const entry = cache?.node?.[file];
    const digest = digests.get(file);
    const expected = expectations.get(file);
    const allSafe =
      isCacheableRows(entry?.rows) &&
      entry.rows.every((r) => r.suite === "node" && r.file === file);
    const recordedPassed = allSafe
      ? new Set(entry.rows.filter((r) => r.status === "passed").map((r) => r.name))
      : null;
    const coversExpected =
      !expected ||
      (recordedPassed !== null && [...expected].every((name) => recordedPassed.has(name)));
    if (digest && entry?.digest === digest && allSafe && coversExpected) {
      cachedFiles.push(file);
      for (const row of entry.rows) {
        cachedRows.push({ ...row, cached: true, cachedFrom: entry.sourceRunId ?? null });
      }
    } else {
      toRun.push(file);
    }
  }
  return { toRun, cachedFiles, cachedRows };
}

export function recordPassedNodeTests({ cache, runId, executedFiles, digests, rows }) {
  const grouped = new Map();
  for (const row of rows) {
    if (row.suite !== "node" || !row.file) continue;
    const list = grouped.get(row.file) ?? [];
    list.push(stripCacheMeta(row));
    grouped.set(row.file, list);
  }
  cache.node ??= {};
  for (const file of executedFiles) {
    const digest = digests.get(file);
    const fileRows = grouped.get(file) ?? [];
    if (!digest || !isCacheableRows(fileRows)) continue;
    cache.node[file] = {
      digest,
      sourceRunId: runId,
      updatedAt: new Date().toISOString(),
      rows: fileRows,
    };
  }
}

export function partitionCachedRustCrates({ crates, digests, cache, expectations }) {
  const toRun = [];
  const cachedCrates = [];
  const checkRows = [];
  const rustRowsByCrate = new Map();
  for (const manifest of crates) {
    const entry = cache?.rust?.[manifest];
    const digest = digests.get(manifest);
    const prefix = `${dirname(manifest)}/`;
    const allSafe =
      entry?.checkRow?.status === "passed" &&
      isCacheableRows(entry?.rows) &&
      entry.rows.every((r) => r.suite === "rust");
    let coversExpected = allSafe;
    if (coversExpected) {
      const recordedByFile = new Map();
      for (const row of entry.rows) {
        if (row.status !== "passed") continue;
        const set = recordedByFile.get(row.file) ?? new Set();
        set.add(row.name);
        recordedByFile.set(row.file, set);
      }
      for (const [file, names] of expectations) {
        if (!file.startsWith(prefix)) continue;
        const recorded = recordedByFile.get(file);
        if (!recorded || ![...names].every((name) => recorded.has(name))) {
          coversExpected = false;
          break;
        }
      }
    }
    if (digest && entry?.digest === digest && allSafe && coversExpected) {
      cachedCrates.push(manifest);
      checkRows.push({
        ...entry.checkRow,
        cached: true,
        cachedFrom: entry.sourceRunId ?? null,
      });
      rustRowsByCrate.set(
        manifest,
        entry.rows.map((row) => ({ ...row, cached: true, cachedFrom: entry.sourceRunId ?? null })),
      );
    } else {
      toRun.push(manifest);
    }
  }
  return { toRun, cachedCrates, checkRows, rustRowsByCrate };
}

export function ensureTauriBundleResources(env = process.env) {
  const required = [
    [".out/attribution/LICENSE", ["scripts/attribution.mjs", "--offline"]],
    [".out/agent-desktop/agent-desktop", ["scripts/build-agent-desktop.mjs"]],
    [".out/simulator/host.mjs", ["integrations/simulator/build.mjs"]],
    [".out/agent-bridge/agent-bridge.mjs", ["integrations/agent-bridge/build.mjs"]],
    [".out/browser-engine/worker.mjs", ["integrations/browser-engine/build.mjs"]],
    [".out/t2e-chrome-extension.zip", ["integrations/chrome-extension/build.mjs"]],
    [".out/telegram/agent.mjs", ["integrations/telegram/build.mjs"]],
  ];
  for (const [marker, argv] of required) {
    if (existsSync(resolve(marker))) continue;
    const result = spawnSync(process.execPath, argv, { env, stdio: "inherit" });
    if (result.status !== 0) throw result.error ?? Error(`${argv.join(" ")} failed`);
  }
}

export function recordPassedRustCrate({ cache, runId, manifest, digest, checkRow, rows }) {
  if (!digest || checkRow?.status !== "passed") return;
  if (!isCacheableRows(rows)) return;
  cache.rust ??= {};
  cache.rust[manifest] = {
    digest,
    sourceRunId: runId,
    updatedAt: new Date().toISOString(),
    checkRow: stripCacheMeta(checkRow),
    rows: rows.map(stripCacheMeta),
  };
}
