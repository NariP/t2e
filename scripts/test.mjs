import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildDesktop } from "../tests/desktop/dom-fixture.mjs";
import { buildFixtureBinary, buildWorkerBinary } from "../tests/desktop/fixture-host.mjs";
import { cargoEnv, ensureCargoConfig } from "./cargo-target.mjs";
import { discoverNodeTests, selectedTests, testBatches } from "./test-batches.mjs";
import { testPacing } from "./test-load.mjs";
import { openRun, saveSuite, summarize } from "./verification.mjs";

const loadBeforeBuilds = loadavg()[0];
const args = process.argv.slice(2);
const prepare = args[0] === "--prepare";
const tests = selectedTests(await discoverNodeTests(), args.slice(prepare ? 1 : 0));
if (!tests.length) throw Error("No tests discovered");
const run = await openRun();
const rows = [];
let resultCode = 0;
let problem = null;
const root = await mkdtemp(join(tmpdir(), "t2e-test-build-"));
try {
  ensureCargoConfig();
  const env = { ...cargoEnv(), TZ: "Asia/Seoul", T2E_TEST_REPO_ROOT: process.cwd() };
  if (prepare) {
    const inputs = new Map([
      ["tests/desktop/dev-servers.test.mjs", "integrations/agent-bridge/build.mjs"],
      ["tests/kit/chrome-control.test.mjs", "integrations/browser-engine/build.mjs"],
      ["tests/kit/coexistence.test.mjs", "integrations/chrome-extension/build.mjs"],
    ]);
    const builds = [...new Set(tests.map((file) => inputs.get(file)).filter(Boolean))].map(
      (file) => [process.execPath, file],
    );
    if (tests.includes("tests/desktop/p5-ui-computer-use-smoke.test.mjs")) {
      env.T2E_TEST_WEB_DIST = join(root, "web");
      builds.push(["pnpm", "exec", "vite", "build", "--outDir", env.T2E_TEST_WEB_DIST]);
    }
    for (const [command, ...argv] of builds) {
      const result = spawnSync(command, argv, { env, stdio: "inherit" });
      if (result.status !== 0) throw result.error ?? Error(`${argv.join(" ")} failed`);
    }
  }

  if (tests.some((file) => /^tests\/(desktop|performance|onboarding|backend)\//u.test(file))) {
    const ui = join(root, "desktop.js");
    await writeFile(ui, await buildDesktop());
    const bins = Object.fromEntries(
      ["workspace-fixture", "maintenance-fixture", "artifact_fixture"].map((name) => [
        name,
        buildFixtureBinary(name, root),
      ]),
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
  for (const batch of testBatches(tests, pacing.concurrency)) {
    const { name, cwd, concurrency, files } = batch;
    const events = resolve(run.dir, `node-${name}.jsonl`);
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
} catch (error) {
  resultCode ||= 1;
  problem = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  try {
    for (const row of rows)
      if (row.status === "failed" && row.error?.includes("ended early"))
        console.error(`${row.file}: ${row.error}`);
    await saveSuite(run, "node", resultCode, rows, problem);
    await summarize(run);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
process.exitCode = resultCode;
