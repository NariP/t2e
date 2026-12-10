import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
const root = resolve("quality/formal");
const out = resolve(".out/formal");
await mkdir(out, { recursive: true });
const vectors = JSON.parse(await readFile(resolve(root, "selection-cases.json"), "utf8"));
const option = (value) => (value === null ? "none" : `(some ${value})`);
const original = await readFile(resolve(root, "AccountSelection.lean"), "utf8");
const cases = vectors.map(
  (row) =>
    `#guard AccountSelection.result [${row.allowed.join(",")}] ${option(row.explicit)} ${option(row.preferred)} == ${option(row.ready)}`,
);
const lean = resolve(out, "AccountSelection.lean");
await writeFile(lean, [original, ...cases].join("\n"));
const jar = process.env.TLA2TOOLS_JAR;
if (!jar) throw Error("Provide the official TLC JAR in TLA2TOOLS_JAR.");
for (const [program, args] of [
  ["lean", [lean]],
  [
    "java",
    [
      "-cp",
      resolve(jar),
      "tlc2.TLC",
      "-workers",
      "1",
      "-metadir",
      resolve(out, "states"),
      "-config",
      resolve(root, "Approval.cfg"),
      resolve(root, "Approval.tla"),
    ],
  ],
]) {
  const run = spawnSync(program, args, { stdio: "inherit", cwd: out });
  if (run.error) throw run.error;
  if (run.status !== 0) process.exit(run.status ?? 1);
}
