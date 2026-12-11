import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compileReact } from "./react-compiler.mjs";

export const BUDGETS = [
  { root: "desktop-ui/src", skips: 1 },
  { root: "addons", skips: 0 },
];

export async function compilerReport(roots = BUDGETS) {
  const results = [];
  for (const { root, skips } of roots) {
    const files = await readdir(root, { recursive: true, withFileTypes: true });
    let compiled = 0;
    const skipped = [];
    for (const entry of files) {
      if (!entry.isFile() || !/\.tsx?$/u.test(entry.name) || /\.(test|d)\.tsx?$/u.test(entry.name))
        continue;
      const file = join(entry.parentPath, entry.name);
      const result = await compileReact(file, await readFile(file, "utf8"));
      compiled += result.compiled;
      skipped.push(...result.skipped);
    }
    skipped.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    results.push({ root, budget: skips, compiled, skipped });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const results = await compilerReport();
  await mkdir(".out", { recursive: true });
  await writeFile(".out/react-compiler.json", `${JSON.stringify(results, null, 2)}\n`);
  for (const { root, budget, compiled, skipped } of results) {
    for (const row of skipped) console.log(`${row.file}:${row.line} ${row.reason}`);
    console.log(
      `${root}: compiled ${compiled} functions. Skipped ${skipped.length} (budget ${budget}).`,
    );
    if (compiled === 0 || skipped.length > budget) process.exitCode = 1;
  }
}
