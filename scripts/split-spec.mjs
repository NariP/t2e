import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { inspectShardIds, markdownLines, shardIds } from "./spec-gate.mjs";

function slug(title) {
  const words = title
    .normalize("NFC")
    .toLowerCase()
    .replace(/^\d+(?:\.\d+)*\.\s+/u, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-");
  const short = [...words.replace(/^-/u, "")].slice(0, 48).join("");
  return short.replace(/-$/u, "") || "section";
}

function idRanges(text) {
  const { features, acceptance } = shardIds(text);
  const ids = [...new Set([...features, ...acceptance])];
  const groups = new Map();
  for (const id of ids) {
    const group = id.slice(0, id.lastIndexOf("-"));
    groups.set(group, [...(groups.get(group) ?? []), id]);
  }
  const number = (id) => Number(id.slice(id.lastIndexOf("-") + 1));
  const ranges = [...groups.values()].map((group) => {
    const sorted = group.sort((a, b) => number(a) - number(b));
    return sorted.length > 1 ? `${sorted[0]} ~ ${sorted.at(-1)}` : sorted[0];
  });
  return { count: ids.length, ranges: ranges.join(", ") || "-" };
}

function indexOf(shards) {
  const rows = shards.map(({ file, title, text }) => {
    const sections = markdownLines(text).filter(
      ({ line, code }) => !code && /^###\s/u.test(line),
    ).length;
    const { count, ranges } = idRanges(text);
    const label = title.replace(/[[\]`|\\<>]+/gu, " ").trim() || file;
    return `| [${label}](${file}) | ${sections} | ${count} | ${ranges} |`;
  });
  return [
    "# 기능 명세",
    "",
    "| 문서 | 소절 | ID 수 | ID 범위 |",
    "|---|---:|---:|---|",
    ...rows,
    "",
  ].join("\n");
}

export function planSplit(text) {
  const parts = [];
  for (const { line, code } of markdownLines(text)) {
    const heading = code ? null : line.match(/^#{1,2}(?:[ \t]+(.*))?$/mu);
    if (heading && parts.at(-1)?.title !== undefined) parts.push({ lines: [] });
    if (parts.length === 0) parts.push({ lines: [] });
    const part = parts.at(-1);
    if (heading) part.title = (heading[1] ?? "").trim();
    part.lines.push(line);
  }
  const width = Math.max(2, String(parts.length).length);
  const shards = parts.map(({ title = "", lines }, index) => ({
    file: `${String(index + 1).padStart(width, "0")}-${slug(title)}.md`,
    title,
    text: lines.join(""),
  }));
  return { shards, index: indexOf(shards) };
}

async function writeSplit(dir, files) {
  const planned = new Map(files.map(({ file, text }) => [file.normalize("NFC"), text]));
  const conflicts = [];
  if (existsSync(dir)) {
    for (const name of (await readdir(dir)).filter((entry) => entry.endsWith(".md"))) {
      const text = planned.get(name.normalize("NFC"));
      if (text === undefined || text !== (await readFile(join(dir, name), "utf8")))
        conflicts.push(name);
    }
  }
  if (conflicts.length > 0)
    throw Error(
      `The output folder has files this split would replace or leave behind. Move them first: ${conflicts.join(", ")}`,
    );
  await mkdir(dir, { recursive: true });
  for (const [name, text] of planned) await writeFile(join(dir, name), text);
}

async function runCli() {
  const { values } = parseArgs({
    options: {
      input: { type: "string", default: "SPEC.md" },
      output: { type: "string", default: "docs/spec" },
      scope: { type: "string", default: "quality/release-scope.json" },
      "dry-run": { type: "boolean", default: false },
      check: { type: "boolean", default: false },
    },
  });
  const source = await readFile(resolve(values.input));
  const text = source.toString("utf8");
  if (!text.trim()) throw Error(`${values.input} is empty`);
  const { shards, index } = planSplit(text);
  if (!Buffer.from(shards.map((shard) => shard.text).join("")).equals(source))
    throw Error(`${values.input} cannot be split without changing its bytes; save it as UTF-8`);

  if (values["dry-run"]) {
    for (const shard of shards)
      process.stdout.write(`${shard.file}  ${Buffer.byteLength(shard.text)} bytes\n`);
    process.stdout.write(`${shards.length} shards, ${source.length} bytes\n`);
  }
  if (values.check) {
    const scope = JSON.parse(await readFile(resolve(values.scope), "utf8"));
    const errors = inspectShardIds(shards, scope, values.input);
    if (errors.length > 0) throw Error(errors.join("\n"));
    const count = (scope.features?.length ?? 0) + (scope.acceptance?.length ?? 0);
    process.stdout.write(`Split check passed (${shards.length} shards, ${count} scope IDs).\n`);
  }
  if (values["dry-run"] || values.check) return;
  await writeSplit(resolve(values.output), [...shards, { file: "README.md", text: index }]);
  process.stdout.write(`Wrote ${shards.length} shards and README.md to ${values.output}\n`);
}

if (import.meta.main) {
  try {
    await runCli();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
