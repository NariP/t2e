import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { blockEnd, outline, split } from "./rust-test-code.mjs";

const FUNCTION = /\bfn\s+([A-Za-z_]\w*)/gu;
const TRAIT_IMPL = /\bimpl\b[^{};]*\sfor\s[^{};]*\{/gu;
const NAME = /[A-Za-z_]\w*/gu;
const TEST_MODULE =
  /(?:#\[\s*path\s*=\s*"([^"]+)"\s*\]\s*)?(?:pub(?:\([a-z]+\))?\s+)?mod\s+(\w+)\s*;/gu;
const TEST_SIDE =
  /(?:^|\/)(?:tests|fixtures|examples)\/|^quality\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:_tests?|\/test_support)\.rs$/u;
const CHECKED = /^(?:integrations|addons)\//u;
const BY_CONVENTION =
  /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|Cargo\.(?:toml|lock)|[^/]*\.md|LICENSE[^/]*|\.[^/]+)$/u;
const READ =
  /\.(?:[cm]?[jt]sx?|rs|json|html|css|swift|[hm]|toml|ya?ml|sh|plist|webmanifest|svg)$|^\.husky\/[^/]+$/u;
const NOT_A_CALLER = /\.md$|(?:^|\/)(?:pnpm-lock\.yaml|Cargo\.lock)$|^scripts\/[^/]+\.json$/u;
const IMPORT = /(?:from\s*|import\s*\(\s*|import\s+|require\(\s*)["'`]([^"'`$]+)["'`]/gu;
const PATH = /[\w@.~-]*(?:\/[\w@.~-]+)+\.[A-Za-z0-9]+/gu;
const BARE = /["'`]([\w@.-]+\.[A-Za-z0-9]{1,12})["'`]/gu;
const ENDINGS = [
  "",
  ".ts",
  ".tsx",
  ".mjs",
  ".js",
  ".json",
  "/index.ts",
  "/index.tsx",
  "/index.mjs",
];
const ALIASES = { "@/": "desktop-ui/src/" };
const SCRIPT = /\.[cm]?[jt]sx?$/u;
const EXPORTED =
  /^export\s+(?:async\s+)?(?:function\*?|const|let|class|enum)\s+([A-Za-z_$][\w$]*)/gmu;
const DEFAULT = /^export\s+default\s+(?:async\s+)?(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/mu;
const TAKES_DEFAULT =
  /(?:import\s+(?!type\b)[A-Za-z_$][\w$]*\s*(?:,\s*\{[^}]*\}\s*)?from\s*|(?:import|export)\s*\{[^}]*\bdefault\b[^}]*\}\s*from\s*|import\s*\(\s*)["'`]([^"'`$]+)["'`]/gu;
const EXPORT_CHECKED = /^(?:desktop-ui\/src|integrations\/[^/]+|addons)\//u;
const NOT_SOURCE = /(?:^|\/)(?:vendor|node_modules|dist)\/|\.generated\.|\.d\.m?ts$/u;
const KEPT = "quality/test-only.json";

function count(texts) {
  const seen = new Map();
  for (const text of texts)
    for (const [name] of text.matchAll(NAME)) seen.set(name, (seen.get(name) ?? 0) + 1);
  return seen;
}

function declaredTestFiles(parts) {
  const declared = new Set();
  for (const [file, part] of parts) {
    const own = /(?:^|\/)(?:mod|lib|main)\.rs$/u.test(file)
      ? posix.dirname(file)
      : file.replace(/\.rs$/u, "");
    for (const [, path, name] of part.tests.matchAll(TEST_MODULE)) {
      const folder = path ? posix.dirname(file) : own;
      const module = posix.join(folder, path ?? name).replace(/\.rs$/u, "");
      for (const other of parts.keys())
        if (other === `${module}.rs` || other.startsWith(`${module}/`)) declared.add(other);
    }
  }
  return declared;
}

function traitImpls(shape) {
  return [...shape.matchAll(TRAIT_IMPL)].map((found) => [
    found.index,
    blockEnd(shape, found.index + found[0].length - 1),
  ]);
}

export function calledOnlyByTests({ rust, tests = [], product = [] }) {
  const parts = new Map([...rust].map(([file, code]) => [file, split(file, code)]));
  for (const file of declaredTestFiles(parts))
    parts.set(file, { product: "", tests: outline(rust.get(file)).text, shape: "" });
  const all = [...parts.values()];
  const called = count([...all.map((part) => part.product), ...product]);
  const tested = count([...all.map((part) => part.tests), ...tests]);
  const defined = new Map();
  for (const [file, part] of parts) {
    const skipped = traitImpls(part.shape);
    for (const found of part.shape.matchAll(FUNCTION)) {
      if (skipped.some(([start, end]) => found.index >= start && found.index < end)) continue;
      defined.set(found[1], [...(defined.get(found[1]) ?? []), file]);
    }
  }
  const found = [];
  for (const [name, files] of defined) {
    if (name === "main" || (called.get(name) ?? 0) > files.length) continue;
    for (const file of new Set(files)) {
      const key = `${file}::${name}`;
      const message = tested.has(name)
        ? `${key} is called only by tests`
        : `${key} is not called by product code`;
      found.push({ key, message });
    }
  }
  return found.sort((a, b) => a.key.localeCompare(b.key));
}

function resolver(paths) {
  const known = new Set(paths);
  const endings = new Map();
  for (const path of paths) {
    const segments = path.split("/");
    for (let i = 1; i < segments.length - 1; i++) {
      const ending = segments.slice(i).join("/");
      endings.set(ending, [...(endings.get(ending) ?? []), path]);
    }
  }
  return (from, text) => {
    const found = new Set();
    const folder = posix.dirname(from);
    const add = (path) => known.has(path) && found.add(path);
    for (const [, name] of text.matchAll(IMPORT)) {
      const alias = Object.keys(ALIASES).find((prefix) => name.startsWith(prefix));
      if (!alias && !name.startsWith(".")) continue;
      const base = alias
        ? posix.join(ALIASES[alias], name.slice(alias.length))
        : posix.join(folder, name);
      for (const ending of ENDINGS) add(base + ending);
      for (const ending of [".ts", ".tsx", ".mts"]) add(base.replace(/\.[cm]?js$/u, ending));
    }
    for (const [name] of text.matchAll(PATH)) {
      const plain = name.replace(/^(?:\.{0,2}\/)+/u, "");
      add(posix.join(folder, name));
      add(plain);
      if (plain.includes("/")) for (const path of endings.get(plain) ?? []) found.add(path);
    }
    for (const [, name] of text.matchAll(BARE)) add(posix.join(folder, name));
    found.delete(from);
    return found;
  };
}

export function reachedOnlyByTests({ texts, paths }) {
  const references = resolver(paths);
  const callers = { product: new Map(), tests: new Map() };
  const note = (side, from, text) => {
    for (const to of references(from, text))
      callers[side].set(to, [...(callers[side].get(to) ?? []), from]);
  };
  for (const [path, text] of texts) {
    if (NOT_A_CALLER.test(path)) continue;
    if (TEST_SIDE.test(path)) note("tests", path, text);
    else if (path.endsWith(".rs")) {
      const part = split(path, text);
      note("product", path, part.product);
      note("tests", path, part.tests);
    } else note("product", path, text);
  }
  const checked = paths.filter(
    (path) =>
      CHECKED.test(path) &&
      !TEST_SIDE.test(path) &&
      !path.endsWith(".rs") &&
      !BY_CONVENTION.test(path),
  );
  const inside = new Set(checked);
  const live = new Set();
  const queue = checked.filter((path) => {
    const from = callers.product.get(path) ?? [];
    return from.length ? from.some((caller) => !inside.has(caller)) : !callers.tests.has(path);
  });
  const loads = new Map();
  for (const [to, from] of callers.product)
    for (const caller of from) loads.set(caller, [...(loads.get(caller) ?? []), to]);
  while (queue.length) {
    const path = queue.pop();
    if (live.has(path)) continue;
    live.add(path);
    queue.push(...(loads.get(path) ?? []));
  }
  return checked
    .filter((path) => !live.has(path))
    .sort()
    .map((key) => {
      const by = (callers.tests.get(key) ?? callers.product.get(key))[0];
      return { key, by, message: `${key} is loaded only by tests (${by})` };
    });
}

const moduleName = (path) => posix.basename(path).replace(SCRIPT, "");

export function exportedOnlyForTests({ texts }) {
  const defaults = new Map();
  const product = [];
  const tests = [];
  const defined = new Map();
  for (const [path, text] of texts) {
    const isScript = SCRIPT.test(path);
    if ((!isScript && !path.endsWith(".html")) || NOT_SOURCE.test(path)) continue;
    if (TEST_SIDE.test(path)) {
      tests.push(text);
      continue;
    }
    product.push(text);
    if (!isScript || !EXPORT_CHECKED.test(path)) continue;
    const main = DEFAULT.exec(text)?.[1];
    if (main) defaults.set(path, main);
    for (const [, name] of text.matchAll(EXPORTED))
      defined.set(name, [...(defined.get(name) ?? []), path]);
  }
  const used = count(product);
  const tested = count(tests);
  const found = [];
  for (const [name, files] of defined) {
    if ((used.get(name) ?? 0) > files.length) continue;
    for (const file of new Set(files)) {
      const key = `${file}::${name}`;
      const message = tested.has(name)
        ? `${key} is exported only for tests`
        : `${key} is exported but nothing uses it`;
      found.push({ key, message });
    }
  }
  const taken = new Set(
    product.flatMap((text) =>
      [...text.matchAll(TAKES_DEFAULT)].map(([, from]) => moduleName(from)),
    ),
  );
  for (const [file, name] of defaults)
    if (!taken.has(moduleName(file)))
      found.push({
        key: `${file}::${name}`,
        message: `${file}::${name} is exported only for tests`,
      });
  return found.sort((a, b) => a.key.localeCompare(b.key));
}

export function judge(found, kept) {
  const problems = found.filter(({ key }) => !kept[key]).map(({ message }) => message);
  const keys = new Set(found.map(({ key }) => key));
  for (const [key, reason] of Object.entries(kept)) {
    if (!keys.has(key))
      problems.push(`${key} is called by product code again or gone: remove it from ${KEPT}`);
    if (typeof reason !== "string" || reason.trim().length < 20)
      problems.push(`${key} needs a reason in ${KEPT}`);
  }
  return problems;
}

async function main() {
  const root = resolve(import.meta.dirname, "..");
  const paths = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 },
  )
    .split("\0")
    .filter(Boolean);
  const texts = new Map();
  const present = [];
  await Promise.all(
    paths.map(async (path) => {
      const text = await readFile(resolve(root, path), READ.test(path) ? "utf8" : null).catch(
        () => undefined,
      );
      if (text === undefined) return;
      present.push(path);
      if (typeof text === "string") texts.set(path, text);
    }),
  );
  const rust = (pattern) => [...texts].filter(([path]) => pattern.test(path));
  const found = [
    ...calledOnlyByTests({
      rust: new Map(rust(/^(?:src-tauri|integrations\/[^/]+)\/src\/.*\.rs$/u)),
      tests: rust(
        /^(?:src-tauri\/(?:tests|examples)|quality|integrations\/[^/]+\/tests)\/.*\.rs$/u,
      ).map(([, text]) => text),
      product: [...texts]
        .filter(([path]) => /^src-tauri\/(?:native\/|build\.rs$)/u.test(path))
        .map(([, text]) => text),
    }),
    ...reachedOnlyByTests({ texts, paths: present.sort() }),
    ...exportedOnlyForTests({ texts }),
  ];
  const kept = JSON.parse(await readFile(resolve(root, KEPT), "utf8"));
  const problems = judge(found, kept);
  for (const problem of problems) console.error(problem);
  console.log(`Test-only guard: ${problems.length} problem(s), ${Object.keys(kept).length} kept.`);
  if (problems.length) process.exitCode = 1;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
