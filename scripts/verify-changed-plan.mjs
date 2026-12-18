import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, extname, posix } from "node:path";

export const manifests = [
  "src-tauri/Cargo.toml",
  "integrations/chrome-host/Cargo.toml",
  "integrations/worker/Cargo.toml",
  "quality/rust-properties/Cargo.toml",
];

export const gitPaths = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean);

export const nodeTestPath =
  /^(?:tests\/|desktop-ui\/(?:tests|src\/lib)\/|addons\/[^/]+\/tests\/).+\.test\.(?:mjs|ts|js)$/u;
const sourcePath = /\.(?:[cm]?[jt]sx?|css|html|json|sql|rs|toml|yml|yaml|md|txt|patch)$/u;
const scriptPath = /\.(?:[cm]?[jt]sx?|css|html)$/u;
const globalInputs = [
  /^tests\/(?:fixtures|support)\//u,
  /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|Cargo\.lock|schema\.sql)$/u,
  /(?:^|\/)(?:vite\.config|tsconfig|biome|build|tauri\.conf)\.[^/]+$/u,
  /^scripts\/(?:verification(?:-[^/]*)?|verify-changed[^/]*|test(?:-[^/]*)?|toolchain|source-snapshot|react-compiler|node-reporter)\.mjs$/u,
  /^tests\/desktop\/(?:app|fixture-host|dom-fixture|wait-scale)\.mjs$/u,
];
const declarationPath = /^src-tauri\/declarations\/[^/]+\.json$/u;
const declarationSuites = /^tests\/bridge\//u;

export async function readPlanningSources() {
  const files = new Set(gitPaths("ls-files", "--cached", "--others", "--exclude-standard", "-z"));
  const entries = [...files].filter((file) => sourcePath.test(file));
  return new Map(
    await Promise.all(
      entries.map(async (file) => [file, scriptPath.test(file) ? await readSource(file) : ""]),
    ),
  );
}

async function readSource(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return "";
  }
}

function pathIndex(sources) {
  const names = new Map();
  for (const file of sources.keys()) {
    const name = posix.basename(file);
    const paths = names.get(name) ?? [];
    paths.push(file);
    names.set(name, paths);
  }
  return names;
}

const listsFolders = /\b(?:readdir|readdirSync|glob|globSync)\(|"ls-files"/u;
const folder = (path) => `folder:${path}`;

function folderIndex(sources) {
  const folders = new Set();
  for (const file of sources.keys())
    for (let path = dirname(file); path !== "."; path = dirname(path)) folders.add(path);
  return folders;
}

function changeOrigins(change) {
  const origins = [change];
  for (let path = dirname(change); path !== "."; path = dirname(path)) origins.push(folder(path));
  return origins;
}

function links(file, source, sources, names, folders) {
  const deps = new Set();
  const scans = listsFolders.test(source);
  const candidates = source.matchAll(/["'`]([@.\w][@\w./-]{1,250})["'`]/gu);
  for (const [, raw] of candidates) {
    if (raw === "desktop-ui/src/bootstrap.ts" && file === "tests/desktop/dom-fixture.mjs") continue;
    const local = raw.startsWith("@/") ? `desktop-ui/src/${raw.slice(2)}` : raw;
    for (const base of ["", dirname(file), "desktop-ui/src"]) {
      const path = posix.normalize(posix.join(base, local)).replace(/\/$/u, "");
      if (scans && folders.has(path)) deps.add(folder(path));
      for (const end of [
        "",
        ".ts",
        ".tsx",
        ".mjs",
        ".js",
        "/index.ts",
        "/index.tsx",
        "/index.mjs",
      ]) {
        if (sources.has(path + end)) deps.add(path + end);
      }
    }
    if (extname(local) && !local.startsWith("../")) {
      for (const match of names.get(posix.basename(local)) ?? []) {
        if (match.endsWith(`/${local}`)) deps.add(match);
      }
    }
  }
  if (/import\s*\{[^}]*\bbuildDesktop\b[^}]*\}\s*from/u.test(source)) {
    deps.add("desktop-ui/src/bootstrap.ts");
  }
  if (file === "tests/desktop/p5-ui-computer-use-smoke.test.mjs")
    deps.add("desktop-ui/src/bootstrap.ts");
  if (file === "tests/kit/chrome-control.test.mjs")
    deps.add("integrations/browser-engine/src/worker.mjs");
  if (file === "tests/kit/coexistence.test.mjs")
    deps.add("integrations/chrome-extension/build.mjs");
  if (source.includes("fixture-host.mjs")) deps.add("src-tauri/Cargo.toml");
  for (const [, name] of source.matchAll(/\.out\/agent-bridge\/([\w-]+)\.mjs/gu)) {
    const entry = `integrations/agent-bridge/${name}.ts`;
    if (sources.has(entry)) deps.add(entry);
  }
  if (source.includes("mountScreen(") && source.includes("render-harness.mjs"))
    deps.add("scripts/react-compiler.mjs");
  return deps;
}

const rendersStyles = "tests/desktop/p5-ui-computer-use-smoke.test.mjs";
const isScreenCode = (file) => /^(?:desktop-ui\/src|addons\/[^/]+\/ui)\/.+\.tsx?$/u.test(file);

function impacted(reversed, origins) {
  const style = origins[0].endsWith(".css");
  const seen = new Set(style ? [...origins, rendersStyles] : origins);
  const pending = [...origins];
  for (const path of pending) {
    for (const parent of reversed.get(path) ?? []) {
      if (seen.has(parent) || (style && isScreenCode(parent))) continue;
      seen.add(parent);
      pending.push(parent);
    }
  }
  return seen;
}

function crateScope(changes, global) {
  if (global || changes.some((file) => file.startsWith("vendor/agent-kit-task-queue/"))) {
    return manifests;
  }
  return manifests.filter((manifest) =>
    changes.some((file) => file.startsWith(`${dirname(manifest)}/`)),
  );
}

export function isGlobalInput(file) {
  return globalInputs.some((pattern) => pattern.test(file));
}

export function buildDependencyGraph(sources) {
  const forward = new Map();
  const reversed = new Map();
  const names = pathIndex(sources);
  const folders = folderIndex(sources);
  for (const [file, source] of sources) {
    if (!source) continue;
    const deps = links(file, source, sources, names, folders);
    forward.set(file, deps);
    for (const dep of deps) {
      const parents = reversed.get(dep) ?? new Set();
      parents.add(file);
      reversed.set(dep, parents);
    }
  }
  return { forward, reversed };
}

export function changedTestPlan(sources, files, changes) {
  const { reversed } = buildDependencyGraph(sources);
  const globalFile = changes.find((file) => isGlobalInput(file));
  const crates = crateScope(changes, globalFile);
  const related = new Map();
  let unresolved;
  for (const change of changes) {
    const paths = impacted(reversed, changeOrigins(change));
    const declaration = declarationPath.test(change);
    for (const manifest of crates) {
      if (!declaration && change.startsWith(`${dirname(manifest)}/`))
        for (const file of impacted(reversed, [manifest])) paths.add(file);
    }
    for (const file of files) {
      if (paths.has(file) || (declaration && declarationSuites.test(file)))
        related.set(file, [...(related.get(file) ?? []), change]);
    }
    const named = impacted(reversed, [change]);
    const known = declaration || /\.md$/u.test(change) || reversed.has(change);
    if (!known && !files.some((file) => named.has(file))) unresolved ??= change;
  }
  const fallback = globalFile
    ? `shared input ${globalFile}`
    : unresolved && `unresolved input ${unresolved}`;
  return {
    changes,
    crates:
      unresolved && /\.(?:rs|toml|sql)$/u.test(unresolved) && !crates.length ? manifests : crates,
    tests: files.map((file) => {
      const paths = related.get(file) ?? [];
      return {
        file,
        run: Boolean(fallback || paths.length),
        paths,
        reason: fallback || (paths.length ? paths.join(", ") : "no detected changed dependency"),
      };
    }),
  };
}
