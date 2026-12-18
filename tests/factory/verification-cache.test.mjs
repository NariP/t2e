import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  CACHE_SCHEMA_VERSION,
  computeTargetDigests,
  loadVerificationCache,
  mappedExpectations,
  partitionCachedNodeTests,
  partitionCachedRustCrates,
  recordPassedNodeTests,
  recordPassedRustCrate,
  saveVerificationCache,
} from "../../scripts/verification-cache.mjs";

function makeFixtureState(overrides = {}) {
  const sources = new Map([
    ["package.json", ""],
    ["desktop-ui/src/lib/util.ts", "export const x = 1;"],
    ["desktop-ui/src/view.tsx", 'import "./lib/util";'],
    ["tests/view.test.mjs", 'import "../desktop-ui/src/view";'],
    ["tests/unrelated.test.mjs", 'console.log("ok");'],
    ["tests/scanner.test.mjs", 'readdirSync(resolve("scripts/extras"), { recursive: true });'],
    ["scripts/extras/a.mjs", "export const a = 1;"],
    ["src-tauri/Cargo.toml", ""],
    ["src-tauri/src/lib.rs", ""],
    ["src-tauri/declarations/core-tools.json", "{}"],
    ["tests/bridge/tools.test.mjs", 'console.log("bridge");'],
    ["CHANGELOG.md", "# notes"],
  ]);
  const hashes = new Map();
  let n = 1;
  for (const path of sources.keys()) {
    const fallback = `h-${n++}`;
    hashes.set(path, { kind: "file", sha256: overrides[path] ?? fallback });
  }
  return {
    sources,
    hashes,
    tests: [
      "tests/view.test.mjs",
      "tests/unrelated.test.mjs",
      "tests/scanner.test.mjs",
      "tests/bridge/tools.test.mjs",
    ],
    environment: { platform: "darwin", arch: "arm64", node: "v24.0.0" },
  };
}

test("Merkle target digests keep unrelated tests invariant and invalidate direct, transitive, folder-scan, declaration and global changes", () => {
  const base = makeFixtureState();
  const baseDigests = computeTargetDigests({
    sources: base.sources,
    fileHashes: base.hashes,
    tests: base.tests,
    environment: base.environment,
  });

  const docChanged = makeFixtureState({ "CHANGELOG.md": "changed-changelog" });
  const docDigests = computeTargetDigests({
    sources: docChanged.sources,
    fileHashes: docChanged.hashes,
    tests: docChanged.tests,
    environment: docChanged.environment,
  });
  for (const t of base.tests) {
    assert.equal(docDigests.tests.get(t), baseDigests.tests.get(t));
  }

  const utilChanged = makeFixtureState({ "desktop-ui/src/lib/util.ts": "changed-util" });
  const utilDigests = computeTargetDigests({
    sources: utilChanged.sources,
    fileHashes: utilChanged.hashes,
    tests: utilChanged.tests,
    environment: utilChanged.environment,
  });
  assert.notEqual(
    utilDigests.tests.get("tests/view.test.mjs"),
    baseDigests.tests.get("tests/view.test.mjs"),
  );
  assert.equal(
    utilDigests.tests.get("tests/unrelated.test.mjs"),
    baseDigests.tests.get("tests/unrelated.test.mjs"),
  );

  const addedFolderFile = makeFixtureState();
  addedFolderFile.sources.set("scripts/extras/b.mjs", "export const b = 2;");
  addedFolderFile.hashes.set("scripts/extras/b.mjs", { kind: "file", sha256: "h-new-b" });
  const folderDigests = computeTargetDigests({
    sources: addedFolderFile.sources,
    fileHashes: addedFolderFile.hashes,
    tests: addedFolderFile.tests,
    environment: addedFolderFile.environment,
  });
  assert.notEqual(
    folderDigests.tests.get("tests/scanner.test.mjs"),
    baseDigests.tests.get("tests/scanner.test.mjs"),
  );
  assert.equal(
    folderDigests.tests.get("tests/unrelated.test.mjs"),
    baseDigests.tests.get("tests/unrelated.test.mjs"),
  );

  const declChanged = makeFixtureState({
    "src-tauri/declarations/core-tools.json": "changed-decl",
  });
  const declDigests = computeTargetDigests({
    sources: declChanged.sources,
    fileHashes: declChanged.hashes,
    tests: declChanged.tests,
    environment: declChanged.environment,
  });
  assert.notEqual(
    declDigests.tests.get("tests/bridge/tools.test.mjs"),
    baseDigests.tests.get("tests/bridge/tools.test.mjs"),
  );
  assert.notEqual(
    declDigests.crates.get("src-tauri/Cargo.toml"),
    baseDigests.crates.get("src-tauri/Cargo.toml"),
  );
  assert.equal(
    declDigests.tests.get("tests/unrelated.test.mjs"),
    baseDigests.tests.get("tests/unrelated.test.mjs"),
  );

  const globalChanged = makeFixtureState({ "package.json": "changed-pkg" });
  const globalDigests = computeTargetDigests({
    sources: globalChanged.sources,
    fileHashes: globalChanged.hashes,
    tests: globalChanged.tests,
    environment: globalChanged.environment,
  });
  for (const t of base.tests) {
    assert.notEqual(globalDigests.tests.get(t), baseDigests.tests.get(t));
  }
});

test("verification cache never inherits skips, failures, empty suites or missing mapped expectations", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "verification-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cachePath = join(dir, "v1.json");
  const base = makeFixtureState();
  const digests = computeTargetDigests({
    sources: base.sources,
    fileHashes: base.hashes,
    tests: base.tests,
    environment: base.environment,
  });
  const expectations = mappedExpectations([
    { suite: "node", file: "tests/view.test.mjs", name: "renders view", ids: ["F01-01"] },
    { suite: "node", file: "tests/unrelated.test.mjs", name: "works", ids: ["F01-02"] },
    { suite: "rust", file: "src-tauri/src/lib.rs", name: "core::ok", ids: ["F01-03"] },
  ]);

  let cache = await loadVerificationCache(cachePath);
  assert.equal(cache.schemaVersion, CACHE_SCHEMA_VERSION);

  recordPassedNodeTests({
    cache,
    runId: "run-1",
    executedFiles: ["tests/view.test.mjs", "tests/unrelated.test.mjs", "tests/scanner.test.mjs"],
    digests: digests.tests,
    rows: [
      { suite: "node", file: "tests/view.test.mjs", name: "renders view", status: "passed" },
      { suite: "node", file: "tests/unrelated.test.mjs", name: "only one", status: "passed" },
      { suite: "node", file: "tests/scanner.test.mjs", name: "s", status: "skipped" },
    ],
  });
  recordPassedRustCrate({
    cache,
    runId: "run-1",
    manifest: "src-tauri/Cargo.toml",
    digest: digests.crates.get("src-tauri/Cargo.toml"),
    checkRow: {
      suite: "check",
      file: "src-tauri/Cargo.toml",
      name: "cargo clippy --locked --all-targets --manifest-path src-tauri/Cargo.toml -- -D warnings",
      status: "passed",
    },
    rows: [
      { suite: "rust", file: "src-tauri/src/lib.rs", name: "core::ok", status: "passed" },
      {
        suite: "rust",
        file: "src-tauri/src/lib.rs",
        name: "core::ignored_unmapped",
        status: "skipped",
      },
    ],
  });
  recordPassedRustCrate({
    cache,
    runId: "run-1",
    manifest: "integrations/worker/Cargo.toml",
    digest: digests.crates.get("integrations/worker/Cargo.toml"),
    checkRow: {
      suite: "check",
      file: "integrations/worker/Cargo.toml",
      name: "cargo clippy --locked --all-targets --manifest-path integrations/worker/Cargo.toml -- -D warnings",
      status: "passed",
    },
    rows: [
      {
        suite: "rust",
        file: "integrations/worker/src/lib.rs",
        name: "worker::other",
        status: "passed",
      },
      {
        suite: "rust",
        file: "integrations/worker/src/lib.rs",
        name: "worker::required",
        status: "skipped",
      },
    ],
  });
  await saveVerificationCache(cachePath, cache);
  cache = await loadVerificationCache(cachePath);

  const nodePart = partitionCachedNodeTests({
    tests: base.tests,
    digests: digests.tests,
    cache,
    expectations,
  });
  assert.deepEqual(nodePart.cachedFiles, ["tests/view.test.mjs"]);
  assert.deepEqual(nodePart.toRun, [
    "tests/unrelated.test.mjs",
    "tests/scanner.test.mjs",
    "tests/bridge/tools.test.mjs",
  ]);
  assert.equal(nodePart.cachedRows[0].cached, true);
  assert.equal(nodePart.cachedRows[0].cachedFrom, "run-1");

  const rustExpectations = new Map([
    ...expectations,
    ["integrations/worker/src/lib.rs", new Set(["worker::required"])],
  ]);
  const rustPart = partitionCachedRustCrates({
    crates: ["src-tauri/Cargo.toml", "integrations/worker/Cargo.toml"],
    digests: digests.crates,
    cache,
    expectations: rustExpectations,
  });
  assert.deepEqual(rustPart.cachedCrates, ["src-tauri/Cargo.toml"]);
  assert.deepEqual(rustPart.toRun, ["integrations/worker/Cargo.toml"]);
  assert.equal(rustPart.rustRowsByCrate.get("src-tauri/Cargo.toml")[0].cached, true);
});
