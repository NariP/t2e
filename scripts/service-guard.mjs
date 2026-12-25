import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compare } from "./korean-guard.mjs";
import { split } from "./rust-test-code.mjs";

const BASELINE = fileURLToPath(new URL("./service-guard-baseline.json", import.meta.url));
const NAMES = fileURLToPath(new URL("../quality/service-names.json", import.meta.url));
const MANIFEST = "src-tauri/src/artifacts/manifest.rs";
const ROOTS = ["src-tauri/src", "desktop-ui/src", "integrations/agent-bridge"];
const COUNTED = /\.(?:rs|ts|tsx)$/u;
const SKIPPED = /(?:^|\/)(?:node_modules|target|dist|gen|build|vendor|fixtures|\.out)\//u;
const TEST =
  /(?:\.test\.[a-z]+|_tests\.rs|\/tests\.rs|\/tests\/[^/]+|\/test_support\.rs|\.generated\.ts|\.d\.ts)$/u;
const KIND = /\bProvider::[A-Z]/u;

export const ADVICE =
  "The core names a specific service here. What is particular to one service belongs in its connector or add-on declaration, not in code every install runs.";

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export function inspect(file, source, names) {
  const named = new RegExp(
    `(?<![A-Za-z0-9])(?:${names.map(escaped).join("|")})(?![A-Za-z0-9])`,
    "iu",
  );
  const code = file.endsWith(".rs") ? split(file, source).product : source;
  return code
    .split("\n")
    .flatMap((line, index) => (named.test(line) || KIND.test(line) ? [index + 1] : []));
}

export function serviceKinds(manifest) {
  const body = /\benum Provider\s*\{([^}]*)\}/u.exec(manifest)?.[1] ?? "";
  return [...body.matchAll(/^\s*[A-Z]\w*\s*,?\s*$/gmu)].length;
}

export function judge({ kinds, found }, baseline) {
  const allowed = baseline.kinds;
  const changed = kinds > allowed ? "grew" : "shrank";
  const still = kinds > allowed ? "ceiling" : "ceiling still";
  return {
    ...compare(found, baseline.files),
    kinds:
      kinds === allowed
        ? null
        : `The fixed list of services ${changed} to ${kinds}, ${still} ${allowed}.`,
  };
}

async function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (SKIPPED.test(`${path}/`)) continue;
    if (entry.isDirectory()) await walk(path, out);
    else out.push(path);
  }
  return out;
}

async function scan() {
  const names = JSON.parse(await readFile(NAMES, "utf8"));
  const found = {};
  for (const root of ROOTS) {
    for (const file of await walk(root)) {
      if (!COUNTED.test(file) || TEST.test(file)) continue;
      const lines = inspect(file, await readFile(file, "utf8"), names);
      if (lines.length) found[file] = lines;
    }
  }
  return { found, kinds: serviceKinds(await readFile(MANIFEST, "utf8")) };
}

async function main() {
  const seen = await scan();
  const files = Object.fromEntries(
    Object.entries(seen.found)
      .map(([file, lines]) => [file, lines.length])
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const total = Object.values(files).reduce((sum, n) => sum + n, 0);
  const summary = `${total} line(s) in ${Object.keys(files).length} file(s), ${seen.kinds} fixed service kind(s)`;
  const record = () =>
    writeFile(BASELINE, `${JSON.stringify({ kinds: seen.kinds, files }, null, 2)}\n`);
  if (process.argv.includes("--record")) {
    await record();
    console.log(`Service guard: recorded ${summary}.`);
    return;
  }
  const { over, under, kinds } = judge(seen, JSON.parse(await readFile(BASELINE, "utf8")));
  const grew = kinds?.includes("grew");
  if (over.length || grew) {
    if (grew) console.error(kinds);
    for (const { file, lines, allowed } of over) {
      console.error(
        `${file}: ${lines.length} line(s) naming a service, ceiling ${allowed} (lines ${lines.slice(0, 12).join(", ")})`,
      );
    }
    console.error(ADVICE);
    process.exit(1);
  }
  if (process.argv.includes("--lower")) {
    await record();
    console.log(`Service guard: ceilings lowered to ${summary}.`);
    return;
  }
  if (under.length || kinds) {
    if (kinds) console.error(kinds);
    for (const { file, count, allowed } of under) {
      console.error(`${file}: ${count} line(s) naming a service, ceiling still ${allowed}`);
    }
    console.error("Lower the ceilings with node scripts/service-guard.mjs --lower.");
    process.exit(1);
  }
  console.log(`Service guard: 0 problem(s). Still in the core: ${summary}.`);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
