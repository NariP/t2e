import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  cargoConfig,
  cargoEnv,
  ensureCargoConfig,
  sharedTargetDir,
} from "../../scripts/cargo-target.mjs";

const toolchain = resolve("scripts/toolchain.mjs");

async function checkouts(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "t2e-cargo-target-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const main = join(base, "main");
  const worktree = join(base, "trees", "task");
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "ignore" });
  await mkdir(main);
  git(main, "init", "-q", "-b", "main");
  await writeFile(join(main, "README"), "synthetic\n");
  git(main, "add", "README");
  git(main, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "init");
  git(main, "worktree", "add", "-q", "-b", "task", worktree);
  return { base, main, worktree, shared: join(main, ".out", "cargo-target") };
}

test("every worktree shares one target folder outside itself", async (t) => {
  const { main, worktree, shared } = await checkouts(t);
  assert.equal(sharedTargetDir(main), shared);
  assert.equal(sharedTargetDir(worktree), shared);
  assert.equal(sharedTargetDir(tmpdir()), null);
});

test("scripts point cargo at the shared folder but keep release builds in the checkout", async (t) => {
  const { worktree, shared } = await checkouts(t);
  assert.equal(cargoEnv({}, { cwd: worktree }).CARGO_TARGET_DIR, shared);
  assert.equal(
    cargoEnv({}, { cwd: worktree, release: true }).CARGO_TARGET_DIR,
    join(worktree, "src-tauri/target"),
  );
  assert.equal(
    cargoEnv({ CARGO_TARGET_DIR: "/mine" }, { cwd: worktree }).CARGO_TARGET_DIR,
    "/mine",
  );

  const bin = join(worktree, "fake-bin");
  await mkdir(bin);
  await writeFile(join(bin, "cargo"), '#!/bin/sh\nprintf "%s" "$CARGO_TARGET_DIR"\n');
  await chmod(join(bin, "cargo"), 0o755);
  const run = (...args) =>
    execFileSync(process.execPath, [toolchain, "cargo", ...args], {
      cwd: worktree,
      encoding: "utf8",
      env: { ...process.env, CARGO_TARGET_DIR: "", PATH: `${bin}:${process.env.PATH}` },
    });
  assert.equal(run("test", "--no-run"), shared);
  assert.equal(run("build", "--release"), join(worktree, "src-tauri/target"));
});

test("plain cargo in a checkout follows the generated local config", async (t) => {
  const { main, worktree, shared } = await checkouts(t);
  const file = ensureCargoConfig(worktree);
  assert.equal(file, join(worktree, ".cargo", "config.toml"));
  assert.equal(await readFile(file, "utf8"), cargoConfig(shared));
  assert.equal(ensureCargoConfig(worktree), file);
  await mkdir(join(main, ".cargo"));
  await writeFile(join(main, ".cargo", "config.toml"), "[build]\njobs = 2\n");
  assert.equal(ensureCargoConfig(main), null);
  assert.equal(await readFile(join(main, ".cargo", "config.toml"), "utf8"), "[build]\njobs = 2\n");

  const crate = join(worktree, "demo");
  await mkdir(join(crate, "src"), { recursive: true });
  await writeFile(
    join(crate, "Cargo.toml"),
    '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n',
  );
  await writeFile(join(crate, "src", "lib.rs"), "");
  const env = { ...process.env };
  env.CARGO_TARGET_DIR = undefined;
  const metadata = JSON.parse(
    execFileSync(
      "cargo",
      [
        "metadata",
        "--offline",
        "--no-deps",
        "--format-version",
        "1",
        "--manifest-path",
        "demo/Cargo.toml",
      ],
      { cwd: worktree, encoding: "utf8", env },
    ),
  );
  assert.equal(metadata.target_directory, shared);
});
