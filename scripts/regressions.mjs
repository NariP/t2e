import { appendFile, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const key = (test) => JSON.stringify([test.suite, test.file, test.name]);
export function regressionReport(summary, suites, previous = []) {
  const mapped = new Map();
  const incomplete = {};
  for (const record of summary.records) {
    if (["not-run", "skipped", "unmapped"].includes(record.status)) {
      incomplete[record.status] ??= [];
      incomplete[record.status].push(record.id);
    }
    for (const test of record.tests) {
      const k = key(test);
      const ids = mapped.get(k) ?? new Set();
      ids.add(record.id);
      mapped.set(k, ids);
    }
  }
  const baseline = new Map(
    previous.flatMap((suite) => suite.rows.map((test) => [key(test), test.status])),
  );
  const failures = new Map();
  for (const suite of suites)
    for (const test of suite.rows) {
      if (test.status !== "failed") continue;
      const k = key(test);
      const prior = baseline.get(k);
      const classification =
        { passed: "new failure", failed: "still failing" }[prior] ?? "failed without baseline";
      failures.set(k, {
        suite: test.suite,
        file: test.file,
        name: test.name,
        ids: [...(mapped.get(k) ?? [])].sort(),
        classification,
        replay: test.replay ?? null,
      });
    }
  return {
    runId: summary.runId,
    failures: [...failures.values()].sort((a, b) => key(a).localeCompare(key(b))),
    incomplete,
    failedSuites: suites
      .filter((suite) => suite.exit !== 0)
      .map((suite) => ({ suite: suite.id, exit: suite.exit, tests: suite.rows.length })),
  };
}
const base = resolve(".out/verification");
async function loadRun(id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,90}$/.test(id))
    throw Error("Invalid verification run ID");
  const dir = join(base, id);
  const summary = await readJson(join(dir, "summary.json"));
  if (summary.kind !== "source-verification" || summary.runId !== id)
    throw Error("Verification summary belongs to another run");
  const suites = [];
  for (const name of (await readdir(dir))
    .filter((file) => /^(?:node(?:-[\w-]+)?|(?:check|rust)-[\w-]+)\.json$/.test(file))
    .sort()) {
    const value = await readJson(join(dir, name));
    if (value.runId !== id || value.kind !== "source-test-results")
      throw Error("Test report belongs to another run");
    suites.push(value);
  }
  return { dir, summary, suites };
}
if (import.meta.main) {
  const current = await loadRun(process.argv[2] ?? (await readJson(join(base, "current.json"))).id);
  const previous = process.argv[3] ? await loadRun(process.argv[3]) : null;
  const report = {
    ...regressionReport(current.summary, current.suites, previous?.suites),
    comparisonRun: previous?.summary.runId ?? null,
  };
  const target = join(current.dir, "regressions.json");
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(report, null, 2)}\n`);
  await rename(temp, target);
  const note = `Source verification \`${report.runId}\` recorded ${report.failures.length} failing tests and ${report.failedSuites.length} failing suites. Reproduction commands and affected feature IDs are in the source-verification artifact under \`regressions.json\`.`;
  console.log(note);
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${note}\n`);
}
