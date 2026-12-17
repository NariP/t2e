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

export function selectedTests(available, args) {
  if (!args.length) return available;
  const requested = new Set(args.map((file) => relative(".", resolve(file))));
  const selected = available.filter((file) => requested.has(file));
  if (selected.length !== requested.size) throw Error("Unknown Node test path");
  return selected;
}
