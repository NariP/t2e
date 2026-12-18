import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { isolatedGitEnv, git as runGit } from "../support/git.mjs";

test("the commit check formats the index and preserves partially staged files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "staged-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => runGit(root, ...args);
  git("init", "--quiet");
  await mkdir(join(root, "tests"));
  await copyFile(resolve("biome.json"), join(root, "biome.json"));
  await symlink(resolve("node_modules"), join(root, "node_modules"));
  const staged = join(root, "tests/staged.mjs");
  const partial = join(root, "tests/partial.mjs");
  const rust = join(root, "staged.rs");
  await writeFile(staged, "export const count=1;\n");
  await writeFile(partial, "export const sample = 0;\n");
  await writeFile(rust, "fn example()->u8{1}\n");
  git("add", "tests", "staged.rs");
  const unstaged = "export const sample=1;\n";
  await writeFile(partial, unstaged);
  const result = spawnSync(process.execPath, [resolve("scripts/staged-check.mjs")], {
    cwd: root,
    encoding: "utf8",
    env: isolatedGitEnv(),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git("show", ":tests/staged.mjs"), "export const count = 1;\n");
  assert.equal(git("show", ":tests/partial.mjs"), "export const sample = 0;\n");
  assert.equal(await readFile(partial, "utf8"), unstaged);
  assert.equal(git("show", ":staged.rs"), "fn example() -> u8 {\n    1\n}\n");
});
