import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SNAPSHOT = "scripts/schema-guard-coverage.json";

function normalize(sql) {
  return sql
    .trim()
    .replace(/;$/u, "")
    .replace(/'(?:[^']|'')*'|\s+/gu, (part) => (part.startsWith("'") ? part : " "));
}

function key(sql) {
  return createHash("sha256").update(normalize(sql)).digest("hex");
}

export async function sqlCoverage(root, prepared) {
  const covered = new Set(JSON.parse(await readFile(join(root, SNAPSHOT), "utf8")));
  const shapes = new Map(prepared.map((sql) => [key(sql), normalize(sql)]));
  return [...shapes]
    .filter(([hash]) => !covered.has(hash))
    .map(([, sql]) => sql)
    .sort();
}

export async function recordSqlCoverage(root, directory, prepared) {
  const source = new Set(prepared.map(key));
  const path = join(root, SNAPSHOT);
  const covered = new Set(JSON.parse(await readFile(path, "utf8")));
  for (const name of await readdir(directory)) {
    if (!/^\d+\.jsonl$/u.test(name)) continue;
    const contents = await readFile(join(directory, name), "utf8");
    for (const line of contents.split("\n").filter(Boolean)) covered.add(key(JSON.parse(line)));
  }
  const matching = [...covered].filter((hash) => source.has(hash)).sort();
  await writeFile(path, `${JSON.stringify(matching, null, 2)}\n`);
  return matching.length;
}
