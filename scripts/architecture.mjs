import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, extname, join, normalize, relative, resolve } from "node:path";
import { parseSync } from "vite";

export async function inspectSources(root) {
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((row) => row.isFile() && /\.[cm]?[jt]sx?$/.test(row.name))
    .map((row) => relative(root, join(row.parentPath, row.name)))
    .sort();
  const all = new Set(files);
  const edges = new Map();
  const hostDependencies = new Map();
  const issues = [];
  for (const name of files) {
    const source = await readFile(join(root, name), "utf8");
    const parsed = parseSync(name, source);
    if (parsed.errors.length) {
      issues.push(`${name} syntax errors`);
      continue;
    }
    for (const comment of parsed.comments) {
      if (!/^\s*SPDX-(?:License-Identifier|FileCopyrightText):\s+\S+\s*$/u.test(comment.value)) {
        const line = source.slice(0, comment.start).split("\n").length;
        issues.push(`${name}:${line} unreviewed source comment`);
      }
    }
    const imports = [];
    for (const node of parsed.program.body) {
      if (!node.source || node.importKind === "type" || node.exportKind === "type") continue;
      if (
        node.specifiers?.length &&
        node.specifiers.every((s) => s.importKind === "type" || s.exportKind === "type")
      )
        continue;
      imports.push(node.source.value);
    }
    for (const entry of parsed.module.dynamicImports) {
      const expr = source.slice(entry.moduleRequest.start, entry.moduleRequest.end);
      if (/^(["']).*\1$/u.test(expr)) imports.push(expr.slice(1, -1));
    }
    const targets = [];
    for (const spec of imports) {
      if (
        /^(?:@tauri-apps\/|react(?:$|\/)|openai(?:$|\/)|@anthropic-ai\/|@google\/)|(?:^|\/)bridge(?:\/|$)/u.test(
          spec,
        )
      ) {
        const entries = hostDependencies.get(name) ?? [];
        entries.push(spec);
        hostDependencies.set(name, entries);
      }
      if (!spec.startsWith(".")) continue;
      const path = normalize(join(dirname(name), spec));
      const options = [
        path,
        ...[".ts", ".tsx", ".js", ".mjs"].flatMap((ext) => [path + ext, join(path, `index${ext}`)]),
      ];
      const target = options.find((p) => all.has(p));
      if (target) targets.push(target);
      else if (
        (/^\.\.\/(?:vendor|lib)\//u.test(path) || /^(?:\.\.\/)+addons\//u.test(path)) &&
        (await stat(join(root, path)).catch(() => null))?.isFile()
      )
        continue;
      else if (!extname(path) || /\.[mc]?[jt]sx?$/.test(path))
        issues.push(`${name} unresolved import ${spec}`);
    }
    edges.set(name, targets);
  }
  for (const policy of files.filter((file) => /(?:^|\/)(?:[\w-]+-)?policy\.tsx?$/u.test(file))) {
    const followed = new Set();
    function inspect(file, route) {
      if (followed.has(file)) return;
      followed.add(file);
      for (const dependency of hostDependencies.get(file) ?? [])
        issues.push(
          `${policy} policy imports host dependency ${[...route, dependency].join(" → ")}`,
        );
      for (const next of edges.get(file) ?? []) inspect(next, [...route, next]);
    }
    inspect(policy, [policy]);
  }
  const visited = new Set();
  const stack = new Set();
  const visit = (file) => {
    if (stack.has(file)) {
      issues.push(`runtime dependency cycle ${[...stack, file].join(" → ")}`);
      return;
    }
    if (visited.has(file)) return;
    visited.add(file);
    stack.add(file);
    for (const target of edges.get(file) ?? []) visit(target);
    stack.delete(file);
  };
  for (const name of files) visit(name);
  return issues;
}
const allowedComment = (value) =>
  /^\s*SPDX-(?:License-Identifier|FileCopyrightText):\s+\S+\s*$/u.test(value) ||
  /^\s*biome-ignore\s+\S+:\s*\S/u.test(value) ||
  /^\/\s*<reference\s/u.test(value);

export async function inspectComments(files) {
  const issues = [];
  for (const name of files) {
    const source = await readFile(name, "utf8");
    const line = (offset) => source.slice(0, offset).split("\n").length;
    if (name.endsWith(".css")) {
      for (const match of source.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//gu))
        if (match[0].startsWith("/*"))
          issues.push(`${name}:${line(match.index)} unreviewed source comment`);
      continue;
    }
    const parsed = parseSync(name, source);
    if (parsed.errors.length) {
      issues.push(`${name} syntax errors`);
      continue;
    }
    for (const comment of parsed.comments)
      if (!allowedComment(comment.value))
        issues.push(`${name}:${line(comment.start)} unreviewed source comment`);
  }
  return issues;
}

async function allSourceFiles() {
  const { execFileSync } = await import("node:child_process");
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter((name) => /\.(?:[cm]?[jt]sx?|css)$/u.test(name) && !/(?:^|\/)vendor\//u.test(name));
}

async function filesOutsideStrictSource() {
  return (await allSourceFiles()).filter(
    (name) => !(name.startsWith("desktop-ui/src/features/") && !name.endsWith(".css")),
  );
}

export const MAX_BIOME_IGNORES = 20;

export async function inspectBiomeIgnoreBudget(files, max = MAX_BIOME_IGNORES) {
  const locations = [];
  for (const name of files) {
    const source = await readFile(name, "utf8");
    if (name.endsWith(".css")) {
      for (const match of source.matchAll(/\/\*[\s\S]*?\*\//gu)) {
        if (/biome-ignore(?:-all)?\b/u.test(match[0])) {
          const lineNumber = source.slice(0, match.index).split("\n").length;
          locations.push(`${name}:${lineNumber}`);
        }
      }
      continue;
    }
    const parsed = parseSync(name, source);
    for (const comment of parsed.comments) {
      if (/biome-ignore(?:-all)?\b/u.test(comment.value)) {
        const lineNumber = source.slice(0, comment.start).split("\n").length;
        locations.push(`${name}:${lineNumber}`);
      }
    }
  }
  const issues =
    locations.length > max
      ? [
          `biome-ignore budget exceeded (${locations.length}/${max}; delete or refactor instead of adding suppressions):\n${locations.join("\n")}`,
        ]
      : [];
  return { count: locations.length, max, locations, issues };
}

if (import.meta.main) {
  const allFiles = await allSourceFiles();
  const budget = await inspectBiomeIgnoreBudget(allFiles);
  const issues = [
    ...(await inspectSources(resolve("desktop-ui/src/features"))),
    ...(await inspectComments(await filesOutsideStrictSource())),
    ...budget.issues,
  ];
  if (issues.length) {
    console.error(issues.join("\n"));
    process.exitCode = 1;
  } else
    process.stdout.write(
      `TypeScript source boundaries, comments and runtime dependencies passed. Biome suppressions: ${budget.count}/${MAX_BIOME_IGNORES}.\n`,
    );
}
