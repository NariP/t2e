import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function selectors(code) {
  return [...code.replace(/\/\*[\s\S]*?\*\//gu, "").matchAll(/([^{};]+)\{/gu)]
    .map((m) => m[1].replace(/\[[^\]]*\]/gu, ""))
    .filter((s) => !s.trimStart().startsWith("@"));
}
export function cssStats(code) {
  return {
    lines: code ? code.trimEnd().split("\n").length : 0,
    important: (code.match(/!\s*important\b/giu) ?? []).length,
    tags: selectors(code).filter((s) => /(?:^|[\s,>+~(])(?:button|svg)(?![\w-])/iu.test(s)).length,
  };
}
export async function cssInventory(root = "desktop-ui/src") {
  const files = new Map();
  const stats = { lines: 0, important: 0, tags: 0 };
  const owners = new Map();
  let source = "";
  for (const file of (await readdir(root, { recursive: true })).sort()) {
    if (!/\.(css|tsx?|jsx?)$/u.test(file) || /\.(test|d)\.tsx?$/u.test(file)) continue;
    const code = await readFile(join(root, file), "utf8");
    if (!file.endsWith(".css")) {
      source += `${code}\n`;
      continue;
    }
    files.set(file, code);
    const n = cssStats(code);
    for (const k of Object.keys(stats)) stats[k] += n[k];
    for (const s of selectors(code))
      for (const [, name] of s.matchAll(/\.([_a-zA-Z][\w-]*)/gu)) {
        if (!owners.has(name)) owners.set(name, new Set());
        owners.get(name).add(file);
      }
  }
  const shared = [...owners].filter(([, v]) => v.size > 1).sort((a, b) => b[1].size - a[1].size);
  const names = new Set(source.match(/[\w-]+/gu));
  const unseen = [...owners.keys()].filter((k) => !names.has(k));
  return { files, stats, owners, shared, unseen };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { files, stats, owners, shared, unseen } = await cssInventory();
  console.log({
    files: files.size,
    ...stats,
    classes: owners.size,
    shared: shared.length,
    unseen: unseen.length,
  });
  if (process.argv.includes("--details")) {
    for (const [k, v] of shared) console.log(k, ...v);
    for (const [file] of files)
      console.log(file, unseen.filter((k) => owners.get(k).has(file)).join(" "));
  }
}

const legacy = {
  "workbench.css": 2044,
  "components/bots.css": 1861,
  "dashboard.css": 1559,
  "components/remote.css": 809,
  "compact-composer.css": 741,
  "vault.css": 656,
  "workspace.css": 565,
  "utility-pages.css": 494,
  "components/deployment-dashboard.css": 472,
  "components/chat-blocks/agent-ui.css": 402,
  "theme.css": 386,
  "components/journal-panel.css": 341,
};
export function cssProblems(files, budget = { lines: 17049, important: 85, tags: 189 }) {
  const problems = [];
  const total = { lines: 0, important: 0, tags: 0 };
  for (const [file, code] of files) {
    const counts = cssStats(code);
    for (const k of Object.keys(total)) total[k] += counts[k];
    const limit = legacy[file] ?? 300;
    if (counts.lines > limit)
      problems.push({
        file,
        line: limit + 1,
        message: `CSS file has ${counts.lines} lines (limit ${limit}).`,
      });
  }
  for (const [key, value] of Object.entries(total)) {
    if (value > budget[key])
      problems.push({
        file: "index.css",
        line: 1,
        message: `CSS ${key}: ${value} exceeds ${budget[key]}.`,
      });
  }
  return problems;
}
