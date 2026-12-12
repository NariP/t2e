import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { inspectSpecIntegrity } from "../../scripts/spec-gate.mjs";
import { planSplit } from "../../scripts/split-spec.mjs";

const script = fileURLToPath(new URL("../../scripts/split-spec.mjs", import.meta.url));
const scope = { features: ["N-01", "F01-01", "F01-02"], acceptance: ["AC-01"], quality: [] };
const spec = [
  "Front matter line",
  "",
  "# Sample spec",
  "",
  "Intro with trailing spaces  ",
  "",
  "## 1. New Things!",
  "",
  "| ID | Name |",
  "|---|---|",
  "| N-01 | One |",
  "",
  "```md",
  "## not a heading",
  "```",
  "",
  "## 2. 대화 · 목록",
  "",
  "### 2.1 Chat",
  "",
  "| F01-01 | Two |",
  "| `F01-02` | Three, see AC-01 |",
  "",
  "### 2.2 More",
  "",
  "## ***",
  "last line without newline",
].join("\n");

async function seed(t, text = spec) {
  const root = await mkdtemp(join(tmpdir(), "t2e-split-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "quality"));
  await writeFile(join(root, "SPEC.md"), text);
  await writeFile(join(root, "quality/release-scope.json"), JSON.stringify(scope));
  await writeFile(join(root, "quality/source-tests.json"), "[]");
  const run = (...args) =>
    spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
  return { root, run, out: join(root, "docs/spec") };
}

test("a spec is split at top-level headings into numbered shards that join back to the same bytes", () => {
  const { shards, index } = planSplit(spec);
  assert.deepEqual(
    shards.map((shard) => shard.file),
    ["01-sample-spec.md", "02-new-things.md", "03-대화-목록.md", "04-section.md"],
  );
  assert.equal(shards.map((shard) => shard.text).join(""), spec);
  assert.ok(shards[0].text.startsWith("Front matter line"));
  assert.ok(shards[1].text.includes("## not a heading"));
  assert.match(
    index,
    /\| \[2\. 대화 · 목록\]\(03-대화-목록\.md\) \| 2 \| 3 \| F01-01 ~ F01-02, AC-01 \|/,
  );
  assert.match(index, /\| \[1\. New Things!\]\(02-new-things\.md\) \| 0 \| 1 \| N-01 \|/);
});

test("splitting keeps every byte for any text and repeats exactly", () => {
  const line = fc.oneof(
    fc.constantFrom(
      "# A",
      "## B",
      "### C",
      "```",
      "~~~",
      "````",
      "## `code` | x",
      "#tag",
      "| N-01 | x |",
      "",
    ),
    fc.string({ maxLength: 20 }),
  );
  fc.assert(
    fc.property(fc.array(line, { maxLength: 40 }), fc.constantFrom("\n", "\r\n"), (lines, eol) => {
      const text = lines.join(eol);
      const plan = planSplit(text);
      assert.equal(plan.shards.map((shard) => shard.text).join(""), text);
      assert.equal(new Set(plan.shards.map((shard) => shard.file)).size, plan.shards.length);
      assert.deepEqual(planSplit(text), plan);
    }),
  );
});

test("the default run writes shards and an index that pass the spec gate on their own", async (t) => {
  const { root, run, out } = await seed(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const names = (await readdir(out)).sort();
  assert.equal(names.length, 5);
  const joined = await Promise.all(
    names.filter((name) => name !== "README.md").map((name) => readFile(join(out, name), "utf8")),
  );
  assert.equal(joined.join(""), spec);
  await rm(join(root, "SPEC.md"));
  const gate = await inspectSpecIntegrity(root);
  assert.deepEqual(gate.errors, []);
  assert.equal(gate.hasSpec, true);
});

test("paths can be chosen and a repeated run changes nothing", async (t) => {
  const { root, run } = await seed(t);
  await writeFile(join(root, "other.md"), "## Only\n\n| N-01 | One |\n");
  const args = ["--input", "other.md", "--output", "parts"];
  assert.equal(run(...args).status, 0);
  assert.deepEqual((await readdir(join(root, "parts"))).sort(), ["01-only.md", "README.md"]);
  assert.equal(run(...args).status, 0);
  assert.equal(
    await readFile(join(root, "parts/01-only.md"), "utf8"),
    "## Only\n\n| N-01 | One |\n",
  );
});

test("existing shards that were edited or would be left over are never overwritten or deleted", async (t) => {
  const { run, out } = await seed(t);
  assert.equal(run().status, 0);
  await writeFile(join(out, "02-new-things.md"), "edited\n");
  await writeFile(join(out, "09-old.md"), "old\n");
  const before = await readFile(join(out, "README.md"), "utf8");
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /02-new-things\.md/);
  assert.match(result.stderr, /09-old\.md/);
  assert.equal(await readFile(join(out, "02-new-things.md"), "utf8"), "edited\n");
  assert.equal(await readFile(join(out, "09-old.md"), "utf8"), "old\n");
  assert.equal(await readFile(join(out, "README.md"), "utf8"), before);
});

test("--dry-run prints each planned shard with its size and writes nothing", async (t) => {
  const { run, out } = await seed(t);
  const result = run("--dry-run");
  assert.equal(result.status, 0, result.stderr);
  for (const shard of planSplit(spec).shards)
    assert.ok(
      result.stdout.includes(`${shard.file}  ${Buffer.byteLength(shard.text)} bytes`),
      shard.file,
    );
  assert.match(result.stdout, new RegExp(`${Buffer.byteLength(spec)} bytes`));
  assert.equal(existsSync(out), false);
});

test("--check passes on matching IDs and fails on missing, unknown or repeated ones without writing", async (t) => {
  const good = await seed(t);
  const passed = good.run("--check");
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /4 scope IDs/);
  assert.equal(existsSync(good.out), false);
  const bad = await seed(
    t,
    "## A\n\n| N-01 | One |\n| F01-01 | Two |\n\n## B\n\n| N-01 | Again |\n| F09-09 | Extra |\n",
  );
  const failed = bad.run("--check", "--scope", "quality/release-scope.json");
  assert.equal(failed.status, 1);
  for (const expected of [
    /"F01-02" is missing/,
    /"AC-01" is missing/,
    /"F09-09" is missing from release-scope/,
    /"N-01" more than once: 01-a\.md, 02-b\.md/,
  ])
    assert.match(failed.stderr, expected);
  assert.equal(existsSync(bad.out), false);
});

test("wrong arguments and unreadable files end with a reason and exit code 1", async (t) => {
  const { run, out } = await seed(t);
  for (const [args, reason] of [
    [["--outptu", "x"], /--outptu/],
    [["--input"], /--input/],
    [["--input", "none.md"], /none\.md/],
    [["--check", "--scope", "none.json"], /none\.json/],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, reason);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  }
  assert.equal(existsSync(out), false);
});
