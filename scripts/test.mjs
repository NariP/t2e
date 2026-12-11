import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildDesktop } from "../tests/desktop/dom-fixture.mjs";
import { buildFixtureBinary, buildWorkerBinary } from "../tests/desktop/fixture-host.mjs";
import { testPacing } from "./test-load.mjs";
import { openRun, saveSuite, summarize } from "./verification.mjs";

const tests = (await readdir("tests", { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile() && /\.test\.(?:mjs|ts|js)$/.test(entry.name))
  .map((entry) => join(entry.parentPath, entry.name))
  .sort();
if (!tests.length) throw new Error("No tests discovered");
const run = await openRun();
const events = resolve(run.dir, "node.jsonl");
await writeFile(events, "");
let resultCode = 1;
let problem = null;
const root = await mkdtemp(join(tmpdir(), "t2e-test-build-"));
try {
  const ui = join(root, "desktop.js");
  await writeFile(ui, await buildDesktop());
  const bins = Object.fromEntries(
    ["workspace-fixture", "maintenance-fixture", "artifact_fixture"].map((name) => [
      name,
      buildFixtureBinary(name, root),
    ]),
  );
  bins["t2e-worker"] = buildWorkerBinary(root);
  const pacing = testPacing({
    load: loadavg()[0],
    cores: availableParallelism(),
    env: process.env,
  });
  console.log(
    `Machine load ${pacing.busy.toFixed(1)}x: ${pacing.concurrency} test files at a time, waits x${pacing.waitScale}.`,
  );
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "./tests/fixtures/network-guard.mjs",
      "--test",
      "--test-reporter=spec",
      "--test-reporter-destination=stdout",
      "--test-reporter=./scripts/node-reporter.mjs",
      `--test-reporter-destination=${events}`,
      `--test-timeout=${pacing.timeout}`,
      "--test-force-exit",
      `--test-concurrency=${pacing.concurrency}`,
      ...tests,
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        T2E_TEST_UI_BUNDLE: ui,
        T2E_TEST_BINARIES: JSON.stringify(bins),
        T2E_TEST_WAIT_SCALE: String(pacing.waitScale),
      },
    },
  );
  if (result.error) throw result.error;
  resultCode = result.status ?? 1;
  process.exitCode = resultCode;
} catch (error) {
  problem = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  const rows = (await readFile(events, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  for (const row of rows)
    if (row.status === "failed" && row.error?.includes("ended early"))
      console.error(`${row.file}: ${row.error}`);
  await saveSuite(run, "node", resultCode, rows, problem);
  await summarize(run);
  await rm(root, { recursive: true, force: true });
}
