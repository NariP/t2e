import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compare } from "./korean-guard.mjs";
import { split } from "./rust-test-code.mjs";

const BASELINE = fileURLToPath(new URL("./service-guard-baseline.json", import.meta.url));
const NAMES = fileURLToPath(new URL("../quality/service-names.json", import.meta.url));
const HOSTS = fileURLToPath(new URL("../quality/core-hosts.json", import.meta.url));
const MANIFEST = "src-tauri/src/artifacts/manifest.rs";
const COUNTED = /\.(?:rs|ts|tsx)$/u;
const ENGINE = "integrations/browser-engine";
const SHIPPED_WITH_ENGINE = /\.(?:mjs|json)$/u;
const ROOTS = {
  "src-tauri/src": COUNTED,
  "desktop-ui/src": COUNTED,
  "integrations/agent-bridge": COUNTED,
  [ENGINE]: SHIPPED_WITH_ENGINE,
};
const ADDRESSED = /\.(?:rs|ts|mjs|js)$/u;
const HOST_ROOTS = {
  "src-tauri/src": ADDRESSED,
  "integrations/agent-bridge": ADDRESSED,
  [ENGINE]: SHIPPED_WITH_ENGINE,
  "integrations/chrome-extension": ADDRESSED,
  "integrations/chrome-host/src": ADDRESSED,
};
const HOST = /https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gu;
const NEUTRAL_HOST =
  /^(?:localhost|127\.0\.0\.1|[a-z0-9-]+\.(?:example|test|invalid)|example\.(?:com|org|net))$/u;
const SKIPPED = /(?:^|\/)(?:node_modules|target|dist|gen|build|vendor|fixtures|\.out)\//u;
const TEST =
  /(?:\.test\.[a-z]+|_tests\.rs|\/tests\.rs|\/tests\/[^/]+|\/test_support\.rs|\.generated\.ts|\.d\.ts)$/u;
const KIND = /\bProvider::[A-Z]/u;

export const ADVICE =
  "The core names a specific service here. What is particular to one service belongs in its connector or add-on declaration, not in code every install runs.";
const HOST_ADVICE =
  "The core names a site address here. Move it into a connector or add-on declaration.";

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export function inspect(file, source, names) {
  const named = new RegExp(
    `(?<![A-Za-z0-9])(?:${names.map(escaped).join("|")})(?![A-Za-z0-9])`,
    "iu",
  );
  return productCode(file, source)
    .split("\n")
    .flatMap((line, index) => (named.test(line) || KIND.test(line) ? [index + 1] : []));
}

const productCode = (file, source) => (file.endsWith(".rs") ? split(file, source).product : source);

export function siteHosts(file, source) {
  const hosts = [...productCode(file, source).matchAll(HOST)]
    .map(([, host]) => host)
    .filter((host) => !NEUTRAL_HOST.test(host));
  return [...new Set(hosts)].sort();
}

export function judgeHosts(found, allowed) {
  const beyond = (listed, known) => {
    const rows = [];
    for (const [file, hosts] of Object.entries(listed)) {
      const extra = hosts.filter((host) => !(known[file] ?? []).includes(host));
      if (extra.length) rows.push({ file, hosts: extra });
    }
    return rows;
  };
  return { added: beyond(found, allowed), gone: beyond(allowed, found) };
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

async function walk(project, folder, out = []) {
  if (!existsSync(join(project, folder))) return out;
  for (const entry of await readdir(join(project, folder), { withFileTypes: true })) {
    const file = join(folder, entry.name);
    if (SKIPPED.test(`${file}/`)) continue;
    if (entry.isDirectory()) await walk(project, file, out);
    else out.push(file);
  }
  return out;
}

async function sources(project, roots) {
  const files = [];
  for (const [root, counted] of Object.entries(roots)) {
    for (const file of await walk(project, root)) {
      if (!counted.test(file) || TEST.test(file)) continue;
      files.push([file, await readFile(join(project, file), "utf8")]);
    }
  }
  return files;
}

export async function scan(project, names) {
  const found = {};
  for (const [file, source] of await sources(project, ROOTS)) {
    const lines = inspect(file, source, names);
    if (lines.length) found[file] = lines;
  }
  const hosts = {};
  for (const [file, source] of await sources(project, HOST_ROOTS)) {
    const named = siteHosts(file, source);
    if (named.length) hosts[file] = named;
  }
  const manifest = await readFile(join(project, MANIFEST), "utf8");
  return { found, hosts, kinds: serviceKinds(manifest) };
}

async function main() {
  const seen = await scan(".", JSON.parse(await readFile(NAMES, "utf8")));
  const hosts = judgeHosts(seen.hosts, JSON.parse(await readFile(HOSTS, "utf8")));
  const files = Object.fromEntries(
    Object.entries(seen.found)
      .map(([file, lines]) => [file, lines.length])
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const total = Object.values(files).reduce((sum, n) => sum + n, 0);
  const addresses = Object.values(seen.hosts).reduce((sum, list) => sum + list.length, 0);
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
  if (hosts.added.length || hosts.gone.length) {
    for (const { file, hosts: added } of hosts.added)
      console.error(`${file}: names ${added.join(", ")}`);
    if (hosts.added.length) console.error(HOST_ADVICE);
    for (const { file, hosts: gone } of hosts.gone)
      console.error(
        `${file} no longer names ${gone.join(", ")}: remove it from quality/core-hosts.json.`,
      );
    process.exit(1);
  }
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
  console.log(
    `Service guard: 0 problem(s). Still in the core: ${summary}, ${addresses} site address(es).`,
  );
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
