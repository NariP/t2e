import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseSync, traverse } from "@babel/core";

const BASELINE = fileURLToPath(new URL("./test-time-guard-baseline.json", import.meta.url));
const SCRIPT_ROOTS = ["tests", "desktop-ui/tests", "desktop-ui/src", "addons"];
const RUST_ROOTS = ["src-tauri/src", "src-tauri/tests", "integrations", "vendor"];
const SKIPPED = /(?:^|\/)(?:node_modules|target|dist|gen|build)\//u;
const SCRIPT_TEST = /\.(?:mjs|cjs|js|ts|tsx)$/u;
const SOURCE_TEST = /\.test\.(?:mjs|ts|tsx)$/u;
const RUST_TEST_FILE = /(?:_tests\.rs|\/tests\.rs|\/tests\/.+\.rs|\/test_support\.rs)$/u;
export const WAITERS = new Set([
  "tests/desktop/dom-fixture.mjs",
  "tests/support/ui.mjs",
  "tests/support/ui-clock.mjs",
  "tests/support/processes.mjs",
  "src-tauri/src/test_support.rs",
  "src-tauri/tests/integration/waiting.rs",
]);

export const ADVICE = {
  waits:
    "A test waits a fixed time. Wait for what the test needs (waitFor, until, an event or a channel), or move a fake clock forward.",
  clock:
    "A test reads the real clock. Pass the time in, or freeze the clock, so the result does not depend on when the test runs.",
};

const TIMERS = new Set(["setTimeout", "setInterval"]);
const calleeName = (node) => node.name ?? (node.computed ? null : node.property?.name) ?? null;
const ownerName = (node) => node.object?.name ?? node.object?.property?.name ?? null;
const isZero = (node) => node?.type === "NumericLiteral" && node.value === 0;
const FAILS = new Set(["reject", "fail"]);
function failsTheTest(callback) {
  if (!callback?.isFunction()) return false;
  let fails = false;
  callback.traverse({
    ThrowStatement() {
      fails = true;
    },
    CallExpression({ node }) {
      if (FAILS.has(calleeName(node.callee))) fails = true;
    },
  });
  return fails;
}
export function inspectScriptTime(file, code) {
  const ast = parseSync(code, {
    filename: file,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["typescript", ...(file.endsWith("x") ? ["jsx"] : [])] },
  });
  const found = [];
  const add = (kind, node) => found.push({ kind, line: node.loc.start.line });
  traverse(ast, {
    ImportDeclaration({ node }) {
      if (/^(?:node:)?timers\/promises$/u.test(node.source.value)) add("waits", node);
    },
    CallExpression(path) {
      const { node } = path;
      const name = calleeName(node.callee);
      if (TIMERS.has(name)) {
        const delay = node.arguments[1];
        const isWait = name === "setInterval" || (delay && !isZero(delay));
        if (isWait && !failsTheTest(path.get("arguments.0"))) add("waits", node);
        return;
      }
      if (name !== "now" || node.callee.type !== "MemberExpression") return;
      if (["Date", "performance"].includes(ownerName(node.callee))) add("clock", node);
    },
    NewExpression({ node }) {
      if (node.callee.name === "Date" && node.arguments.length === 0) add("clock", node);
    },
  });
  return found;
}

const RUST_WAIT = /\b(?:thread::sleep|tokio::time::sleep)\s*\(/u;
const RUST_CLOCK = /\b(?:SystemTime|Utc|Local|clock)::now\s*\(|\.elapsed\s*\(\s*\)/u;
const TEST_MODULE = /^\s*#\[cfg\(test\)\]\s*$/u;
function rustTestStart(file, lines) {
  if (RUST_TEST_FILE.test(file)) return 0;
  for (let i = 0; i < lines.length; i++) {
    if (!TEST_MODULE.test(lines[i])) continue;
    const next = lines.slice(i + 1, i + 4).find((line) => line.trim() && !/^\s*#\[/u.test(line));
    if (/^\s*(?:pub(?:\([a-z]+\))?\s+)?mod\s+\w+\s*\{/u.test(next ?? "")) return i;
  }
  return -1;
}
export function inspectRustTime(file, code) {
  const lines = code.split("\n");
  const start = rustTestStart(file, lines);
  if (start < 0) return [];
  const found = [];
  for (let i = start; i < lines.length; i++) {
    const line = lines[i].replace(/\/\/.*$/u, "");
    if (RUST_WAIT.test(line)) found.push({ kind: "waits", line: i + 1 });
    if (RUST_CLOCK.test(line)) found.push({ kind: "clock", line: i + 1 });
  }
  return found;
}

function isTestScript(file) {
  if (!SCRIPT_TEST.test(file) || file.endsWith(".d.ts")) return false;
  if (file.startsWith("tests/") || file.startsWith("desktop-ui/tests/")) return true;
  return SOURCE_TEST.test(file) || /^addons\/[^/]+\/tests\//u.test(file);
}

async function files(root) {
  if (!existsSync(root)) return [];
  const listed = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath ?? entry.path, entry.name);
    if (!SKIPPED.test(file)) listed.push(file);
  }
  return listed;
}
export async function inspectTestTime() {
  const seen = {};
  const keep = (file, found) => {
    if (!found.length) return;
    seen[file] = { waits: [], clock: [] };
    for (const { kind, line } of found) seen[file][kind].push(line);
  };
  for (const root of SCRIPT_ROOTS)
    for (const file of await files(root))
      if (isTestScript(file) && !WAITERS.has(file))
        keep(file, inspectScriptTime(file, await readFile(file, "utf8")));
  for (const root of RUST_ROOTS)
    for (const file of await files(root))
      if (file.endsWith(".rs") && !WAITERS.has(file))
        keep(file, inspectRustTime(file, await readFile(file, "utf8")));
  return seen;
}
export function judge(seen, allowed) {
  const problems = [];
  for (const file of new Set([...Object.keys(seen), ...Object.keys(allowed)])) {
    for (const kind of ["waits", "clock"]) {
      const lines = seen[file]?.[kind] ?? [];
      const limit = allowed[file]?.[kind] ?? 0;
      if (lines.length > limit)
        problems.push(
          `${file}:${lines.join(",")} ${ADVICE[kind]} This file may hold ${limit}, found ${lines.length}.`,
        );
      if (lines.length < limit)
        problems.push(
          `${file} now holds ${lines.length} of ${limit} (${kind}). Run: node scripts/test-time-guard.mjs --lower`,
        );
    }
  }
  return problems.sort();
}
export function lowered(seen, allowed) {
  const next = {};
  for (const file of Object.keys(allowed).sort()) {
    const waits = Math.min(allowed[file].waits ?? 0, seen[file]?.waits.length ?? 0);
    const clock = Math.min(allowed[file].clock ?? 0, seen[file]?.clock.length ?? 0);
    if (waits || clock) next[file] = { waits, clock };
  }
  return next;
}

export async function readBaseline() {
  return JSON.parse(await readFile(BASELINE, "utf8"));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const seen = await inspectTestTime();
  let allowed = await readBaseline();
  if (process.argv.includes("--lower")) {
    allowed = lowered(seen, allowed);
    await writeFile(BASELINE, `${JSON.stringify(allowed, null, 2)}\n`);
  }
  const problems = judge(seen, allowed);
  for (const problem of problems) console.error(problem);
  const left = Object.values(allowed);
  const sum = (kind) => left.reduce((total, file) => total + file[kind], 0);
  console.log(
    `Test time guard: ${problems.length} problem(s). Still on the real clock: ${sum("waits")} waits and ${sum("clock")} clock reads in ${left.length} files.`,
  );
  if (problems.length) process.exitCode = 1;
}
