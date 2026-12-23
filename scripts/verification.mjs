import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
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
export async function openRun({
  fresh = false,
  cwd: runCwd = process.cwd(),
  id: requestedId,
} = {}) {
  const id = requestedId ?? process.env.T2E_VERIFICATION_RUN ?? randomUUID();
  if (!/^[a-zA-Z0-9_-]{1,90}$/u.test(id)) throw Error("Invalid verification run ID");
  const verificationBase = join(runCwd, base);
  const dir = join(verificationBase, id);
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
  const stamp = await sourceStamp(runCwd);
  const scope = await readJson(join(runCwd, "quality/release-scope.json"));
  const plan = await readJson(join(runCwd, "quality/source-tests.json"));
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
  await atomic(join(verificationBase, "current.json"), { id });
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

async function resolveShardDir(inputDir, runCwd) {
  const candidate = resolve(runCwd, inputDir);
  try {
    await readJson(join(candidate, "run.json"));
    return candidate;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const current = await readJson(join(candidate, "current.json"));
  if (!/^[a-zA-Z0-9_-]{1,90}$/u.test(current?.id))
    throw Error(`Invalid shard run ID in ${candidate}`);
  return join(candidate, current.id);
}

export async function mergeRuns(dirs, { cwd: runCwd = process.cwd(), id } = {}) {
  if (!dirs.length) throw Error("Pass at least one verification run directory.");
  const run = await openRun({ fresh: true, cwd: runCwd, id });
  const expectedStamp = await sourceStamp(runCwd);
  const phases = [];
  let hasFailedSuite = false;
  for (const rawDir of dirs) {
    const shardDir = await resolveShardDir(rawDir, runCwd);
    const shardMeta = await readJson(join(shardDir, "run.json"));
    if (
      shardMeta.kind !== "source-tests" ||
      shardMeta.sourceSha256 !== expectedStamp.sourceSha256
    ) {
      throw Error(
        `Snapshot mismatch in shard ${shardDir}: expected ${expectedStamp.sourceSha256}, got ${shardMeta.sourceSha256}`,
      );
    }
    try {
      const shardPhases = await readJson(join(shardDir, "phases.json"));
      if (Array.isArray(shardPhases?.phases)) phases.push(...shardPhases.phases);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    for (const file of (await readdir(shardDir)).sort()) {
      if (!/^(?:node(?:-[\w-]+)?|(?:check|rust)-[\w-]+)\.json$/u.test(file)) continue;
      const report = await readJson(join(shardDir, file));
      if (report.kind !== "source-test-results") continue;
      if (report.exit || report.problem) hasFailedSuite = true;
      await atomic(join(run.dir, file), { ...report, runId: run.id });
    }
  }
  await atomic(join(run.dir, "phases.json"), { kind: "verification-phases", phases });
  const summary = await summarize(run);
  const end = await sourceStamp(runCwd);
  const changedWhileRunning = expectedStamp.sourceSha256 !== end.sourceSha256;
  await atomic(join(run.dir, "completed.json"), {
    finishedAt: new Date().toISOString(),
    sourceSha256: end.sourceSha256,
    changedWhileRunning,
  });
  const invalid = summary.records.filter((r) => r.status !== "passed" && r.status !== "unmapped");
  return {
    runId: run.id,
    dir: run.dir,
    summary,
    invalid,
    changedWhileRunning,
    failed: hasFailedSuite || invalid.length > 0 || changedWhileRunning,
  };
}

function parseVerifyArgs(argv) {
  let phase = null;
  let shard = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--phase") phase = argv[++i];
    else if (arg.startsWith("--phase=")) phase = arg.slice("--phase=".length);
    else if (arg === "--shard") shard = argv[++i];
    else if (arg.startsWith("--shard=")) shard = arg.slice("--shard=".length);
    else throw Error(`Unknown verification argument: ${arg}`);
  }
  if (phase !== null && !["source", "rust", "node"].includes(phase)) {
    throw Error(`Unknown verification phase: ${phase}`);
  }
  return { phase, shard };
}

function phaseCommands(phase, shard) {
  if (phase === "source") {
    return {
      preflightCount: 2,
      checkSuiteId: "check-node-source",
      commands: [
        ["pnpm", ["lint"]],
        ["pnpm", ["typecheck"]],
        ["pnpm", ["compiler:report"]],
        [process.execPath, ["scripts/test.mjs", "--only-ui", "--suite-id", "node-ui"]],
      ],
    };
  }
  if (phase === "rust") {
    return {
      preflightCount: 1,
      checkSuiteId: "check-node-build",
      commands: [
        [process.execPath, ["scripts/toolchain.mjs", "format"]],
        ["pnpm", ["build"]],
        [process.execPath, ["scripts/toolchain.mjs", "verify"]],
      ],
    };
  }
  if (phase === "node") {
    const suiteId = shard ? `node-shard-${shard.replace("/", "-of-")}` : "node-independent";
    const shardArgs = shard ? ["--shard", shard] : [];
    return {
      preflightCount: 0,
      checkSuiteId: "check-node",
      commands: [
        [process.execPath, ["scripts/attribution.mjs", "--offline"]],
        [process.execPath, ["scripts/build-agent-desktop.mjs"]],
        [process.execPath, ["integrations/simulator/build.mjs"]],
        [process.execPath, ["integrations/agent-bridge/build.mjs"]],
        [process.execPath, ["integrations/browser-engine/build.mjs"]],
        [process.execPath, ["integrations/chrome-extension/build.mjs"]],
        [process.execPath, ["integrations/telegram/build.mjs"]],
        [
          process.execPath,
          ["scripts/test.mjs", "--prepare", "--exclude-ui", ...shardArgs, "--suite-id", suiteId],
        ],
      ],
    };
  }
  return {
    preflightCount: 3,
    checkSuiteId: "check-node",
    commands: [
      [process.execPath, ["scripts/toolchain.mjs", "format"]],
      ["pnpm", ["lint"]],
      ["pnpm", ["typecheck"]],
      ["pnpm", ["build"]],
      ["pnpm", ["compiler:report"]],
      ["pnpm", ["test"]],
      [process.execPath, ["scripts/toolchain.mjs", "verify"]],
    ],
  };
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode === "verify") {
    const { phase, shard } = parseVerifyArgs(process.argv.slice(3));
    const run = await openRun({ fresh: true });
    const baseLoad =
      process.env.GITHUB_ACTIONS === "true"
        ? "0"
        : (process.env.T2E_TEST_BASE_LOAD ?? String(loadavg()[0]));
    const env = { ...process.env, T2E_VERIFICATION_RUN: run.id, T2E_TEST_BASE_LOAD: baseLoad };
    let status = 0;
    const phases = [];
    const checks = [];
    const plan = phaseCommands(phase, shard);
    for (const [index, [cmd, args]] of plan.commands.entries()) {
      const startedAt = Date.now();
      const stepEnv =
        phase === null && cmd === "pnpm" && args[0] === "build"
          ? { ...env, T2E_SKIP_BUILD_TYPECHECK: "1" }
          : env;
      const p = spawnSync(cmd, args, { stdio: "inherit", env: stepEnv });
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
        await saveSuite(run, plan.checkSuiteId, checks.find((row) => row.exit)?.exit ?? 0, checks);
      }
      await atomic(join(run.dir, "phases.json"), { kind: "verification-phases", phases });
      if (p.error) console.error(p.error.message);
      status ||= exit;
      if (exit && index < plan.preflightCount) break;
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
    if (phase === null) {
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
    }
    const invalid =
      phase === null
        ? summary.records.filter((r) => r.status !== "passed" && r.status !== "unmapped")
        : [];
    if (invalid.length) console.error(invalid.map((r) => `${r.id} ${r.status}`).join("\n"));
    console.log(`Source verification: ${join(run.dir, "summary.json")}`);
    if (changedWhileRunning)
      console.error(
        "The source changed during this run. Repeat verification on a stable snapshot.",
      );
    process.exitCode = status || Number(invalid.length > 0 || changedWhileRunning);
  } else if (mode === "merge") {
    const dirs = process.argv.slice(3);
    const result = await mergeRuns(dirs);
    if (result.invalid.length) {
      console.error(result.invalid.map((r) => `${r.id} ${r.status}`).join("\n"));
    }
    console.log(`Merged verification: ${join(result.dir, "summary.json")}`);
    process.exitCode = Number(result.failed);
  } else if (mode === "summary") {
    const id = process.env.T2E_VERIFICATION_RUN ?? (await readJson(join(base, "current.json"))).id;
    if (!/^[a-zA-Z0-9_-]{1,90}$/.test(id)) throw Error("Invalid verification run ID");
    const summary = await summarize({ id, dir: join(base, id) });
    const counts = {};
    for (const { status } of summary.records) counts[status] = (counts[status] ?? 0) + 1;
    console.log(JSON.stringify(counts));
  } else throw Error("Use verify, merge or summary");
}
