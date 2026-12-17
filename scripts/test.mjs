import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildDesktop } from "../tests/desktop/dom-fixture.mjs";
import { buildFixtureBinary, buildWorkerBinary } from "../tests/desktop/fixture-host.mjs";
import { discoverNodeTests, selectedTests, testBatches } from "./test-batches.mjs";
import { testPacing } from "./test-load.mjs";
import { openRun, saveSuite, summarize } from "./verification.mjs";

const tests = selectedTests(await discoverNodeTests(), process.argv.slice(2));
if (!tests.length) throw Error("No tests discovered");
const run = await openRun();
const rows = [];
let resultCode = 0;
let problem = null;
const root = await mkdtemp(join(tmpdir(), "t2e-test-build-"));
try {
  const env = { ...process.env, T2E_TEST_REPO_ROOT: process.cwd() };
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
