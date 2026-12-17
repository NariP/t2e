import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { sourceStamp } from "./source-snapshot.mjs";
const base = ".out/verification";
const cwd = process.cwd();
const root = process.env.T2E_TEST_REPO_ROOT ?? cwd;
const pathInRepo = (file) => (isAbsolute(file) ? relative(root, file) : file);
const shell = (value) =>
  /^[\w./:=+-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
async function atomic(file, data) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`);
  await rename(tmp, file);
}
export function checkObservation(file, argv, exit, durationMs) {
  const command = argv.map(shell).join(" ");
  return {
    suite: "check",
    file,
    name: command,
    status: exit ? "failed" : "passed",
    exit,
    durationMs,
    replay: command,
  };
}
function nodeStatus(type, data) {
  if (data.skip !== undefined) return "skipped";
  if (data.todo !== undefined) return "todo";
  return type === "test:pass" ? "passed" : "failed";
}

export function nodeObservation({ type, data }) {
  if (!["test:pass", "test:fail"].includes(type) || !data.file) return null;
  const file = pathInRepo(data.file);
  const status = nodeStatus(type, data);
  const row = {
    suite: "node",
    file,
    name: data.name,
    status,
    durationMs: data.details?.duration_ms ?? null,
    replay:
      (cwd === root ? "" : `cd ${shell(relative(root, cwd))} && `) +
      [
        "node",
        "--import",
        cwd === root ? "./tests/fixtures/network-guard.mjs" : "../tests/fixtures/network-guard.mjs",
        "--test",
        ...(data.nesting > 0 ? [] : ["--test-name-pattern", `^${escapeRegex(data.name)}$`]),
        cwd === root ? file : relative(cwd, join(root, file)),
      ]
        .map(shell)
        .join(" "),
  };
  if (data.line) row.line = data.line;
  if (status === "failed") {
    const error = data.details?.error;
    const cause =
      error?.exitCode != null || error?.signal != null || typeof error?.cause !== "object"
        ? error
        : error.cause;
    const ended =
      cause?.exitCode != null || cause?.signal != null
        ? ` (the test file process ended early: exit code ${cause.exitCode ?? "none"}, signal ${cause.signal ?? "none"})`
        : "";
    row.error = `${String(error?.message ?? "Test failed")}${ended}`.slice(0, 2048);
  }
  if (status === "skipped" || status === "todo") row.reason = String(data.skip ?? data.todo);
  return row;
}
function rustSelector(entry) {
  if (entry.startsWith("tests/")) return ["--test", basename(entry, ".rs")];
  if (entry === "src/lib.rs") return ["--lib"];
  if (entry.startsWith("src/bin/")) return ["--bin", basename(entry, ".rs")];
  return [];
}

export function rustObservations(manifest, output) {
  let target = null;
  let depth = 0;
  let diagnostic = false;
  const rows = [];
  for (const line of output.split(/\r?\n/u)) {
    const start = line.match(/^\s*Running (?:unittests )?(.+?\.rs) \([^)]+\)\s*$/u);
    if (start) {
      const entry = start[1];
      const file = join(dirname(manifest), entry);
      target = { file, selector: rustSelector(entry) };
      depth = 0;
      diagnostic = false;
      continue;
    }
    if (/^\s*Doc-tests /u.test(line)) {
      target = { file: join(dirname(manifest), "src/lib.rs"), selector: ["--doc"] };
      depth = 0;
      diagnostic = false;
      continue;
    }
    if (/^running \d+ tests?$/u.test(line)) {
      depth += 1;
      continue;
    }
    if (/^test result:/u.test(line)) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (line === "failures:" && depth === 1) diagnostic = true;
    const m =
      depth === 1 &&
      !diagnostic &&
      target &&
      line.match(/^test (.+?) \.\.\. (ok|FAILED|ignored)(?:, (.*))?$/u);
    if (!m) continue;
    const name = m[1];
    const status = { ok: "passed", FAILED: "failed", ignored: "skipped" }[m[2]];
    const args = [
      "cargo",
      "test",
      "--locked",
      "--manifest-path",
      manifest,
      ...target.selector,
      name,
      "--",
      "--exact",
    ];
    if (status === "skipped") args.push("--ignored");
    rows.push({
      suite: "rust",
      file: target.file,
      name,
      status,
      ...(m[3] ? { reason: m[3] } : {}),
      replay: args.map(shell).join(" "),
    });
  }
  return rows;
}
const key = (row) => JSON.stringify([row.suite, row.file, row.name]);
function aggregateStatus(tests) {
  if (!tests.length) return "unmapped";
  if (tests.some((t) => t.status === "failed")) return "failed";
  if (tests.some((t) => t.status === "not-run")) return "not-run";
  if (tests.some((t) => t.status !== "passed")) return "skipped";
  return "passed";
}

export function evaluate(ids, plan, rows) {
  const seen = new Map();
  for (const row of rows) {
    const k = key(row);
    const prev = seen.get(k);
    if (prev && prev.status !== row.status)
      seen.set(k, { ...row, status: "failed", error: "Conflicting outcomes in the same run" });
    else seen.set(k, row);
  }
  const known = new Set(ids);
  const grouped = new Map();
  for (const entry of plan) {
    if (
      !["node", "rust", "check"].includes(entry.suite) ||
      !entry.file ||
      !entry.name ||
      !entry.ids.length
    )
      throw Error("Invalid source test reference");
    for (const id of new Set(entry.ids)) {
      if (!known.has(id)) throw Error(`Unknown source test ID ${id}`);
      const tests = grouped.get(id) ?? [];
      if (tests.some((t) => key(t) === key(entry))) throw Error(`Duplicate source test for ${id}`);
      tests.push(
        seen.get(key(entry)) ?? {
          suite: entry.suite,
          file: entry.file,
          name: entry.name,
          status: "not-run",
        },
      );
      grouped.set(id, tests);
    }
  }
  return ids.map((id) => {
    const tests = grouped.get(id) ?? [];
    return { id, status: aggregateStatus(tests), tests };
  });
}
export async function openRun({ fresh = false } = {}) {
  const id = process.env.T2E_VERIFICATION_RUN ?? randomUUID();
  if (!/^[a-zA-Z0-9_-]{1,90}$/u.test(id)) throw Error("Invalid verification run ID");
  const dir = join(base, id);
  await mkdir(dir, { recursive: true });
  if (!fresh) {
    try {
      const previous = await readJson(join(dir, "run.json"));
      if (previous.kind !== "source-tests" || previous.id !== id)
        throw Error("Verification run metadata disagree");
      return { id, dir };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const stamp = await sourceStamp();
  const scope = await readJson("quality/release-scope.json");
  const plan = await readJson("quality/source-tests.json");
  try {
    await writeFile(
      join(dir, "run.json"),
      `${JSON.stringify(
        {
          id,
          kind: "source-tests",
          version: 1,
          scope: [...scope.features, ...scope.acceptance, ...scope.quality],
          plan,
          ...stamp,
          platform: process.platform,
          architecture: process.arch,
          node: process.version,
          startedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      { flag: "wx" },
    );
  } catch (error) {
    if (fresh || error.code !== "EEXIST") throw error;
  }
  await atomic(join(base, "current.json"), { id });
  return { id, dir };
}
export async function saveSuite(run, id, exit, rows, problem = null) {
  await atomic(join(run.dir, `${id}.json`), {
    kind: "source-test-results",
    runId: run.id,
    id,
    exit,
    problem,
    rows,
  });
}
export async function summarize(run) {
  const definition = await readJson(join(run.dir, "run.json"));
  if (
    definition.version !== 1 ||
    !Array.isArray(definition.plan) ||
    !Array.isArray(definition.scope)
  )
    throw Error("This run has no recorded source test plan");
  const suites = [];
  for (const f of await readdir(run.dir)) {
    if (!f.endsWith(".json") || f === "summary.json" || f === "run.json") continue;
    const report = await readJson(join(run.dir, f));
    if (report.kind === "source-test-results" && report.runId === run.id) suites.push(report);
  }
  const records = evaluate(
    definition.scope,
    definition.plan,
    suites.flatMap((s) => s.rows),
  );
  const summary = {
    kind: "source-verification",
    runId: run.id,
    suites: suites.map((s) => ({
      id: s.id,
      exit: s.exit,
      count: s.rows.length,
      problem: s.problem,
    })),
    records,
  };
  await atomic(join(run.dir, "summary.json"), summary);
  return summary;
}
if (import.meta.main) {
  const mode = process.argv[2];
  if (mode === "verify") {
    const run = await openRun({ fresh: true });
    const env = { ...process.env, T2E_VERIFICATION_RUN: run.id };
    let status = 0;
    const phases = [];
    const checks = [];
    const preflight = [
      [process.execPath, ["scripts/toolchain.mjs", "format"]],
      ["pnpm", ["lint"]],
      ["pnpm", ["typecheck"]],
    ];
    for (const [index, [cmd, args]] of [
      ...preflight,
      ["pnpm", ["build"]],
      ["pnpm", ["compiler:report"]],
      ["pnpm", ["test"]],
      [process.execPath, ["scripts/toolchain.mjs", "verify"]],
    ].entries()) {
      const startedAt = Date.now();
      const p = spawnSync(cmd, args, { stdio: "inherit", env });
      const exit = p.status ?? 1;
      const durationMs = Date.now() - startedAt;
      const argv = [cmd === process.execPath ? "node" : cmd, ...args];
      phases.push({
        command: argv.map(shell).join(" "),
        exit,
        durationMs,
        problem: p.error?.message ?? null,
      });
      if (cmd === "pnpm" && ["build", "lint", "typecheck", "compiler:report"].includes(args[0])) {
        checks.push(checkObservation("package.json", argv, exit, durationMs));
        await saveSuite(run, "check-node", checks.find((row) => row.exit)?.exit ?? 0, checks);
      }
      await atomic(join(run.dir, "phases.json"), { kind: "verification-phases", phases });
      if (p.error) console.error(p.error.message);
      status ||= exit;
      if (exit && index < preflight.length) break;
    }
    const summary = await summarize(run);
    const end = await sourceStamp();
    const changedWhileRunning =
      (await readJson(join(run.dir, "run.json"))).sourceSha256 !== end.sourceSha256;
    await atomic(join(run.dir, "completed.json"), {
      finishedAt: new Date().toISOString(),
      sourceSha256: end.sourceSha256,
      changedWhileRunning,
    });
    try {
      const changed = await readJson(join(base, "changed", `${end.sourceSha256}.json`));
      const fullNode = await readJson(join(run.dir, "node.json"));
      const skipped = [
        ...new Set(
          fullNode.rows
            .filter((row) => row.status === "failed" && !changed.selected.includes(row.file))
            .map((row) => row.file),
        ),
      ];
      for (const file of skipped)
        console.error(
          `verify:changed missed ${file}. Check dependencies from: ${changed.changes.join(", ")}`,
        );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const invalid = summary.records.filter((r) => r.status !== "passed" && r.status !== "unmapped");
    if (invalid.length) console.error(invalid.map((r) => `${r.id} ${r.status}`).join("\n"));
    console.log(`Source verification: ${join(run.dir, "summary.json")}`);
    if (changedWhileRunning)
      console.error(
        "The source changed during this run. Repeat verification on a stable snapshot.",
      );
    process.exitCode = status || Number(invalid.length > 0 || changedWhileRunning);
  } else if (mode === "summary") {
    const id = process.env.T2E_VERIFICATION_RUN ?? (await readJson(join(base, "current.json"))).id;
    if (!/^[a-zA-Z0-9_-]{1,90}$/.test(id)) throw Error("Invalid verification run ID");
    const summary = await summarize({ id, dir: join(base, id) });
    const counts = {};
    for (const { status } of summary.records) counts[status] = (counts[status] ?? 0) + 1;
    console.log(JSON.stringify(counts));
  } else throw Error("Use verify or summary");
}
