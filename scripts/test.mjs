import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildDesktop } from "../tests/desktop/dom-fixture.mjs";
import { buildFixtureBinary, buildWorkerBinary } from "../tests/desktop/fixture-host.mjs";
import { cargoEnv, ensureCargoConfig } from "./cargo-target.mjs";
import { sourceFiles } from "./source-snapshot.mjs";
import {
  discoverNodeTests,
  filterUiTests,
  selectedTests,
  shardFiles,
  testBatches,
} from "./test-batches.mjs";
import { testPacing } from "./test-load.mjs";
import {
  computeTargetDigests,
  ensureTauriBundleResources,
  loadVerificationCache,
  mappedExpectations,
  partitionCachedNodeTests,
  recordPassedNodeTests,
  saveVerificationCache,
} from "./verification-cache.mjs";
import { openRun, saveSuite, summarize } from "./verification.mjs";
import { readPlanningSources } from "./verify-changed-plan.mjs";

function parseArgs(argv) {
  let prepare = false;
  let uiMode = null;
  let shard = null;
  let suiteId = "node";
  let useCache = false;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--prepare") {
      prepare = true;
    } else if (arg === "--only-ui") {
      uiMode = "only";
    } else if (arg === "--exclude-ui") {
      uiMode = "exclude";
    } else if (arg === "--cache") {
      useCache = true;
    } else if (arg === "--shard") {
      shard = argv[++i];
    } else if (arg.startsWith("--shard=")) {
      shard = arg.slice("--shard=".length);
    } else if (arg === "--suite-id") {
      suiteId = argv[++i];
    } else if (arg.startsWith("--suite-id=")) {
      suiteId = arg.slice("--suite-id=".length);
    } else {
      positional.push(arg);
    }
  }
  if (!/^[a-zA-Z0-9_-]{1,80}$/u.test(suiteId)) throw Error(`Invalid suite ID: ${suiteId}`);
  return { prepare, uiMode, shard, suiteId, useCache, positional };
}

function durationWeights(cache) {
  const weights = new Map();
  for (const [file, entry] of Object.entries(cache?.node ?? {})) {
    if (!Array.isArray(entry?.rows) || !entry.rows.length) continue;
    const totalMs = entry.rows.reduce((sum, row) => sum + (Number(row.durationMs) || 0), 0);
    if (totalMs > 0) weights.set(file, totalMs);
  }
  return weights;
}

const loadBeforeBuilds = loadavg()[0];
const options = parseArgs(process.argv.slice(2));
const discovered = await discoverNodeTests();
let tests = options.positional.length ? selectedTests(discovered, options.positional) : discovered;
if (options.uiMode) tests = filterUiTests(tests, options.uiMode);

const cacheFile = resolve(process.env.T2E_VERIFY_CACHE_PATH || ".out/verification/cache/v1.json");
const cacheRead = options.useCache || process.env.T2E_VERIFY_CACHE === "1";
const cacheWrite = process.env.T2E_VERIFY_CACHE_WRITE !== "0";
const canUseCache =
  (cacheRead || cacheWrite) && existsSync(".git") && existsSync("quality/source-tests.json");
const cache = canUseCache ? await loadVerificationCache(cacheFile) : null;
if (options.shard) tests = shardFiles(tests, options.shard, durationWeights(cache));
if (!tests.length && !options.shard && !options.uiMode) throw Error("No tests discovered");

const run = await openRun();
const rows = [];
let resultCode = 0;
let problem = null;
const root = await mkdtemp(join(tmpdir(), "t2e-test-build-"));
let activeTests = tests;
let targetDigests = null;

try {
  ensureCargoConfig();
  const baseLoad =
    process.env.GITHUB_ACTIONS === "true" && process.env.T2E_TEST_BASE_LOAD === undefined
      ? "0"
      : process.env.T2E_TEST_BASE_LOAD;
  const env = {
    ...cargoEnv(),
    TZ: "Asia/Seoul",
    T2E_TEST_REPO_ROOT: process.cwd(),
    ...(baseLoad !== undefined ? { T2E_TEST_BASE_LOAD: baseLoad } : {}),
  };

  if (canUseCache && tests.length) {
    const [sources, snapshot, planText] = await Promise.all([
      readPlanningSources(),
      sourceFiles(),
      readFile("quality/source-tests.json", "utf8"),
    ]);
    targetDigests = computeTargetDigests({
      sources,
      fileHashes: snapshot.files,
      tests,
    });
    if (cacheRead) {
      const expectations = mappedExpectations(JSON.parse(planText));
      const partitioned = partitionCachedNodeTests({
        tests,
        digests: targetDigests.tests,
        cache,
        expectations,
      });
      activeTests = partitioned.toRun;
      rows.push(...partitioned.cachedRows);
      if (partitioned.cachedFiles.length) {
        console.log(`Node cache hit: ${partitioned.cachedFiles.length}/${tests.length} files`);
      }
    }
  }

  const needsFixtures = activeTests.some((file) =>
    /^tests\/(desktop|performance|onboarding|backend)\//u.test(file),
  );
  if (options.prepare && activeTests.length) {
    const inputs = new Map([
      ["tests/desktop/dev-servers.test.mjs", "integrations/agent-bridge/build.mjs"],
      ["tests/kit/chrome-control.test.mjs", "integrations/browser-engine/build.mjs"],
      ["tests/kit/coexistence.test.mjs", "integrations/chrome-extension/build.mjs"],
    ]);
    const builds = [...new Set(activeTests.map((file) => inputs.get(file)).filter(Boolean))].map(
      (file) => [process.execPath, file],
    );
    if (activeTests.includes("tests/desktop/p5-ui-computer-use-smoke.test.mjs")) {
      const prebuiltDist = resolve("dist");
      if (env.T2E_TEST_WEB_DIST) {
        builds.push([]);
      } else if (existsSync(join(prebuiltDist, "index.html"))) {
        env.T2E_TEST_WEB_DIST = prebuiltDist;
      } else {
        env.T2E_TEST_WEB_DIST = join(root, "web");
        builds.push(["pnpm", "exec", "vite", "build", "--outDir", env.T2E_TEST_WEB_DIST]);
      }
    }
    for (const [command, ...argv] of builds.filter((b) => b.length > 0)) {
      const result = spawnSync(command, argv, { env, stdio: "inherit" });
      if (result.status !== 0) throw result.error ?? Error(`${argv.join(" ")} failed`);
    }
  }

  if (needsFixtures) {
    ensureTauriBundleResources(env);
    const ui = join(root, "desktop.js");
    await writeFile(ui, await buildDesktop());
    const bins = Object.fromEntries(
      ["workspace-fixture", "maintenance-fixture", "artifact_fixture", "review-market"].map(
        (name) => [name, buildFixtureBinary(name, root)],
      ),
    );
    bins["t2e-worker"] = buildWorkerBinary(root);
    env.T2E_TEST_UI_BUNDLE = ui;
    env.T2E_TEST_BINARIES = JSON.stringify(bins);
  }

  const pacing = testPacing({
    load: loadavg()[0],
    before: [loadBeforeBuilds],
    cores: availableParallelism(),
    env,
  });
  env.T2E_TEST_WAIT_SCALE = String(pacing.waitScale);
  for (const batch of testBatches(activeTests, pacing.concurrency)) {
    const { name, cwd, concurrency, files } = batch;
    const events = resolve(run.dir, `${options.suiteId}-${name}.jsonl`);
    await writeFile(events, "");
    console.log(
      `Node ${name}: ${files.length} files, ${concurrency} at a time, waits x${pacing.waitScale}`,
    );
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        resolve("tests/fixtures/network-guard.mjs"),
        "--test",
        "--test-reporter=spec",
        "--test-reporter-destination=stdout",
        `--test-reporter=${resolve("scripts/node-reporter.mjs")}`,
        `--test-reporter-destination=${events}`,
        `--test-timeout=${pacing.timeout}`,
        "--test-force-exit",
        `--test-concurrency=${concurrency}`,
        ...files.map((file) => resolve(file)),
      ],
      { cwd, stdio: "inherit", env },
    );
    if (result.error) throw result.error;
    resultCode ||= result.status ?? 1;
    rows.push(
      ...(await readFile(events, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    );
  }

  if (cacheWrite && targetDigests && activeTests.length) {
    const latest = await loadVerificationCache(cacheFile);
    recordPassedNodeTests({
      cache: latest,
      runId: run.id,
      executedFiles: activeTests,
      digests: targetDigests.tests,
      rows,
    });
    await saveVerificationCache(cacheFile, latest);
  }
} catch (error) {
  resultCode ||= 1;
  problem = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  try {
    for (const row of rows)
      if (row.status === "failed" && row.error?.includes("ended early"))
        console.error(`${row.file}: ${row.error}`);
    await saveSuite(run, options.suiteId, resultCode, rows, problem);
    await summarize(run);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
process.exitCode = resultCode;
