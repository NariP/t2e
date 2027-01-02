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
    "# Functional specification",
    "",
    "| Document | Subsections | ID count | ID range |",
    "|---|---:|---:|---|",
    ...rows,
    "",
  ].join("\n");
}

function sections(text, headings) {
  const parts = [];
  for (const { line, code } of markdownLines(text)) {
    const heading = code ? null : line.match(headings);
    if (heading && parts.at(-1)?.title !== undefined) parts.push({ lines: [] });
    if (parts.length === 0) parts.push({ lines: [] });
    const part = parts.at(-1);
    if (heading) part.title = (heading[1] ?? "").trim();
    part.lines.push(line);
  }
  return parts.map(({ title = "", lines }) => ({ title, text: lines.join("") }));
}

export function planSplit(text, { append = [], maxSectionBytes } = {}) {
  if (
    maxSectionBytes !== undefined &&
    (!Number.isSafeInteger(maxSectionBytes) || maxSectionBytes < 1)
  )
    throw Error("--max-section-bytes must be a positive safe integer");
  const headings = /^#{1,2}(?:[ \t]+(.*))?$/mu;
  const parts = [text, ...append].flatMap((source) => {
    if (maxSectionBytes === undefined) return sections(source, headings);
    return sections(source, /^#(?:[ \t]+(.*))?$/mu).flatMap((domain) =>
      !domain.title || Buffer.byteLength(domain.text) > maxSectionBytes
        ? sections(domain.text, headings)
        : [domain],
    );
  });
  const width = Math.max(2, String(parts.length).length);
  const shards = parts.map(({ title, text }, index) => ({
    file: `${String(index + 1).padStart(width, "0")}-${slug(title)}.md`,
    title,
    text,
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
      append: { type: "string", multiple: true, default: [] },
      "max-section-bytes": { type: "string" },
      output: { type: "string", default: "docs/spec" },
      scope: { type: "string", default: "quality/release-scope.json" },
      "dry-run": { type: "boolean", default: false },
      check: { type: "boolean", default: false },
    },
  });
  const limit = values["max-section-bytes"];
  const maxSectionBytes = limit === undefined ? undefined : Number(limit);
  if (limit !== undefined && !/^\d+$/u.test(limit))
    throw Error("--max-section-bytes must be a positive safe integer");
  const paths = [values.input, ...values.append];
  const buffers = await Promise.all(paths.map((path) => readFile(resolve(path))));
  const [text, ...append] = buffers.map((buffer, i) => {
    const decoded = buffer.toString("utf8");
    if (!decoded.trim()) throw Error(`${paths[i]} is empty`);
    if (!Buffer.from(decoded).equals(buffer)) throw Error(`${paths[i]} must be saved as UTF-8`);
    return decoded;
  });
  const source = Buffer.concat(buffers);
  const { shards, index } = planSplit(text, { append, maxSectionBytes });
  if (!Buffer.from(shards.map((shard) => shard.text).join("")).equals(source))
    throw Error(`${paths.join(" + ")} cannot be split without changing its bytes`);

  if (values["dry-run"]) {
    for (const shard of shards)
      process.stdout.write(`${shard.file}  ${Buffer.byteLength(shard.text)} bytes\n`);
    process.stdout.write(`${shards.length} shards, ${source.length} bytes\n`);
  }
  if (values.check) {
    const scope = JSON.parse(await readFile(resolve(values.scope), "utf8"));
    const errors = inspectShardIds(shards, scope, paths.join(" + "));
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
