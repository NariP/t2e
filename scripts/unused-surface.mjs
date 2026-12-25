import { readFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const CODE = /\.(?:[cm]?[jt]sx?)$/u;
const IMPORTS =
  /(?:from\s*|import\s*\(\s*|import\s+|require\(\s*|new URL\(\s*)["'`]([^"'`$]+)["'`]/gu;
const TEST = /(?:^|\/)(?:tests|fixtures|examples)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|_tests?\.rs$/u;
const SUFFIXES = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx"];

async function files(folder) {
  const rows = await readdir(folder, { recursive: true, withFileTypes: true });
  return rows
    .filter(
      (row) => row.isFile() && CODE.test(row.name) && !row.parentPath.includes("node_modules"),
    )
    .map((row) => join(row.parentPath, row.name));
}

export function reachable(sources, entries, aliases) {
  const seen = new Set();
  const queue = [...entries];
  const find = (from, name) => {
    const alias = Object.entries(aliases).find(([prefix]) => name.startsWith(prefix));
    if (!alias && !name.startsWith(".")) return undefined;
    const base = alias ? join(alias[1], name.slice(alias[0].length)) : resolve(dirname(from), name);
    return SUFFIXES.map((suffix) => base + suffix).find((path) => sources.has(path));
  };
  while (queue.length) {
    const file = queue.pop();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    for (const [, name] of (sources.get(file) ?? "").matchAll(IMPORTS))
      queue.push(find(file, name));
  }
  return seen;
}

export function registeredCommands(main) {
  const list = main.match(/generate_handler!\[([\s\S]*?)\]/u)?.[1] ?? "";
  return [...list.matchAll(/(\w+)\s*(?:,|$)/gu)].map(([, name]) => name);
}

function keptWithoutCaller(name, caller, read) {
  if (typeof caller !== "string" || read(caller) === undefined)
    return `${name} needs the file that calls it`;
  if (TEST.test(caller)) return `${name}: a test does not keep product code`;
  const word = name
    .split("/")
    .at(-1)
    .replace(/\.[^.]+$/u, "");
  if (!new RegExp(`(?<![A-Za-z0-9_])${word}(?![A-Za-z0-9_])`, "u").test(read(caller)))
    return `${name}: ${caller} does not mention it`;
}

export function unusedSurface({ sources, entries, aliases, screens, commands, kept, read }) {
  const live = reachable(sources, entries, aliases);
  const text = [...live].map((file) => sources.get(file));
  const unused = [
    ...screens.filter((file) => !live.has(file.path)).map((file) => file.name),
    ...commands.filter((name) => {
      const word = new RegExp(`["'\`]${name}["'\`]`, "u");
      return !text.some((source) => word.test(source));
    }),
  ];
  const problems = unused.filter((name) => !kept[name]).map((name) => `${name} has no caller`);
  for (const [name, caller] of Object.entries(kept)) {
    if (!unused.includes(name))
      problems.push(`${name} is used again or gone: remove it from the list`);
    const problem = keptWithoutCaller(name, caller, read);
    if (problem) problems.push(problem);
  }
  return problems;
}

async function main() {
  const root = resolve(import.meta.dirname, "..");
  const ui = join(root, "desktop-ui/src");
  const folders = ["desktop-ui", "addons", "integrations"].map((name) => join(root, name));
  const paths = (await Promise.all(folders.map(files))).flat();
  const sources = new Map(
    await Promise.all(paths.map(async (path) => [path, await readFile(path, "utf8")])),
  );
  const pages = (await readdir(join(root, "desktop-ui"), { recursive: true }))
    .filter((name) => name.endsWith(".html") && !name.includes("node_modules"))
    .map((name) => join(root, "desktop-ui", name));
  const entries = [];
  for (const page of pages)
    for (const [, name] of (await readFile(page, "utf8")).matchAll(/<script[^>]+src="([^"]+)"/gu))
      entries.push(
        ...[join(root, "desktop-ui", name), resolve(dirname(page), name)].filter((path) =>
          sources.has(path),
        ),
      );
  entries.push(...paths.filter((path) => !path.startsWith(ui) && !path.includes("/tests/")));
  const screens = paths
    .filter((path) => path.startsWith(ui) && !/\.(?:test|d)\.[cm]?[jt]s$/u.test(path))
    .map((path) => ({ path, name: relative(root, path) }));
  const kept = JSON.parse(await readFile(join(root, "quality/unused-surface.json"), "utf8"));
  const problems = unusedSurface({
    sources,
    entries,
    aliases: { "@/": ui },
    screens,
    commands: registeredCommands(await readFile(join(root, "src-tauri/src/main.rs"), "utf8")),
    kept,
    read: (path) => {
      try {
        return readFileSync(join(root, path), "utf8");
      } catch {
        return undefined;
      }
    },
  });
  for (const problem of problems) console.error(problem);
  console.log(`Unused surface: ${problems.length} problem(s), ${Object.keys(kept).length} kept.`);
  if (problems.length) process.exitCode = 1;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
