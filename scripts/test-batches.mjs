import { readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const shared = new Set(["tests/onboarding/bot-eval.test.mjs"]);
const timing = (file) =>
  file.startsWith("tests/performance/") || file === "tests/desktop/dev-performance.test.mjs";
const ui = (file) => /^(desktop-ui|addons)\//u.test(file);

export async function discoverNodeTests(root = ".") {
  const folders = ["tests", "desktop-ui/tests", "desktop-ui/src/lib", "addons"];
  const files = await Promise.all(
    folders.map(async (folder) => {
      const entries = await readdir(join(root, folder), { recursive: true, withFileTypes: true });
      return entries
        .filter((entry) => entry.isFile() && /\.test\.(?:mjs|ts|js)$/u.test(entry.name))
        .map((entry) => relative(root, join(entry.parentPath, entry.name)))
        .filter((file) => folder !== "addons" || /^addons\/[^/]+\/tests\/[^/]+$/u.test(file));
    }),
  );
  return files.flat().sort();
}

export function testBatches(files, concurrency) {
  return [
    { name: "desktop-ui", cwd: "desktop-ui", concurrency, files: files.filter(ui) },
    {
      name: "independent",
      cwd: ".",
      concurrency,
      files: files.filter((file) => !ui(file) && !timing(file) && !shared.has(file)),
    },
    { name: "shared", cwd: ".", concurrency: 1, files: files.filter((file) => shared.has(file)) },
    { name: "performance", cwd: ".", concurrency: 1, files: files.filter(timing) },
  ].filter((batch) => batch.files.length > 0);
}

const defaultWeight = (file) => {
  if (/^tests\/(?:desktop|browser-engine|performance)\//u.test(file)) return 5;
  if (/^tests\/(?:kit|onboarding|backend)\//u.test(file)) return 3;
  return 1;
};

export function parseShard(spec) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(String(spec ?? "").trim());
  if (!match) throw Error(`Invalid shard specification: ${spec}`);
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (index < 1 || index > total) throw Error(`Invalid shard range: ${spec}`);
  return { index, total };
}

export function filterUiTests(files, mode) {
  if (mode === "only") return files.filter(ui);
  if (mode === "exclude") return files.filter((file) => !ui(file));
  return files;
}

export function shardFiles(files, spec, weights = new Map()) {
  const { index, total } = parseShard(spec);
  if (total === 1) return [...files];
  const buckets = Array.from({ length: total }, () => ({ load: 0, files: [] }));
  const ranked = [...files].sort((a, b) => {
    const wa = weights.get(a) ?? defaultWeight(a);
    const wb = weights.get(b) ?? defaultWeight(b);
    if (wb !== wa) return wb - wa;
    return a.localeCompare(b);
  });
  for (const file of ranked) {
    let target = buckets[0];
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].load < target.load) target = buckets[i];
    }
    target.files.push(file);
    target.load += weights.get(file) ?? defaultWeight(file);
  }
  return buckets[index - 1].files.sort((a, b) => a.localeCompare(b));
}

export function selectedTests(available, args) {
  if (!args.length) return available;
  const requested = new Set(args.map((file) => relative(".", resolve(file))));
  const selected = available.filter((file) => requested.has(file));
  if (selected.length !== requested.size) throw Error("Unknown Node test path");
  return selected;
}
