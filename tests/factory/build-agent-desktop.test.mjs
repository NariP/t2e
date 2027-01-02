import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { agentDesktopPlan } from "../../scripts/build-agent-desktop.mjs";

test("every macOS verification job fetches agent-desktop after the Rust workspaces and before offline verification", async () => {
  const workflow = await readFile(".github/workflows/check.yml", "utf8");
  for (const jobName of ["check", "node"]) {
    const job = workflow.split(`\n  ${jobName}:\n`)[1].split(/\n {2}[\w-]+:\n/)[0];
    const fetch = job.indexOf("node scripts/build-agent-desktop.mjs --fetch-only");
    assert.ok(fetch >= 0, `missing agent-desktop prefetch step in ${jobName}`);
    const workspaces = job.matchAll(/cargo fetch --manifest-path .+ --locked/g);
    const positions = Array.from(workspaces, (match) => match.index);
    assert.equal(positions.length, 4, `expected 4 cargo fetches in ${jobName}`);
    assert.ok(positions.every((position) => position < fetch));
    const playwright = job.indexOf("pnpm exec playwright-core install chromium");
    const offline = job.indexOf('CARGO_NET_OFFLINE: "true"');
    assert.ok(fetch < playwright && playwright < offline, `step order mismatch in ${jobName}`);
  }
});

const source = join("src-tauri", "target", "agent-desktop", "source");
const manifest = join(source, "Cargo.toml");

test("fetch-only selects locked Cargo fetch with no binaries to copy or sign", () => {
  const plan = agentDesktopPlan(["--fetch-only"], source);
  assert.deepEqual(plan.cargo, ["cargo", "fetch", "--locked", "--manifest-path", manifest]);
  assert.deepEqual(plan.programs, []);
});

test("the default build still produces both release binaries for packaging and signing", () => {
  const plan = agentDesktopPlan([], source);
  assert.deepEqual(plan.programs, ["agent-desktop", "agent-desktop-macos-helper"]);
  assert.deepEqual(plan.cargo, [
    "cargo",
    "build",
    "--locked",
    "--release",
    "--manifest-path",
    manifest,
    "-p",
    "agent-desktop",
    "-p",
    "agent-desktop-macos",
    "--bin",
    "agent-desktop",
    "--bin",
    "agent-desktop-macos-helper",
  ]);
});

test("fetch-only applies both patches in order inside the checkout and leaves no packaged output", async (t) => {
  await mkdir(".out", { recursive: true });
  const root = await mkdtemp(resolve(".out/agent-desktop-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pin = join(root, "integrations/agent-desktop");
  const script = "scripts/build-agent-desktop.mjs";
  await mkdir(pin, { recursive: true });
  await mkdir(join(root, "scripts"));
  await copyFile(script, join(root, script));
  await writeFile(
    join(root, "scripts/toolchain.mjs"),
    "console.log(JSON.stringify(process.argv.slice(2)));",
  );
  await mkdir(join(root, "upstream"));
  await writeFile(join(root, "upstream/Cargo.toml"), "before\n");
  const archive = execFileSync("/usr/bin/tar", ["-czf", "-", "-C", root, "upstream"]);
  await writeFile(
    join(pin, "upstream.json"),
    JSON.stringify({
      url: `data:application/gzip;base64,${archive.toString("base64")}`,
      sha256: createHash("sha256").update(archive).digest("hex"),
      patches: ["local.patch", "daemon.patch"],
    }),
  );
  await writeFile(
    join(pin, "local.patch"),
    "diff --git a/Cargo.toml b/Cargo.toml\n--- a/Cargo.toml\n+++ b/Cargo.toml\n@@ -1 +1 @@\n-before\n+after\n",
  );
  await writeFile(
    join(pin, "daemon.patch"),
    "diff --git a/Cargo.toml b/Cargo.toml\n--- a/Cargo.toml\n+++ b/Cargo.toml\n@@ -1 +1 @@\n-after\n+daemon\n",
  );
  const result = execFileSync(process.execPath, [script, "--fetch-only"], {
    cwd: root,
    env: { PATH: "", APPLE_SIGNING_IDENTITY: "fixture", CARGO_NET_OFFLINE: "true" },
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(result), [
    "cargo",
    "fetch",
    "--locked",
    "--manifest-path",
    join(root, manifest),
  ]);
  assert.equal(await readFile(join(root, manifest), "utf8"), "daemon\n");
  assert.equal(existsSync(join(root, ".out/agent-desktop")), false);
});

test("the macOS watcher checks live aliases before preferring a unique regular app", async (t) => {
  const appkit = resolve(source, "crates/macos/src/system");
  if (process.platform !== "darwin" || !existsSync(join(appkit, "appkit_bridge.m"))) {
    t.skip("requires the patched macOS source from build:agent-desktop");
    return;
  }
  await mkdir(".out", { recursive: true });
  const root = await mkdtemp(resolve(".out/watcher-selection-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = resolve("tests/factory/fixtures/agent-desktop-watcher.m");
  const binary = join(root, "watcher-selection");
  execFileSync("/usr/bin/xcrun", [
    "--sdk",
    "macosx",
    "clang",
    "-fobjc-arc",
    "-fblocks",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-I",
    appkit,
    fixture,
    "-framework",
    "AppKit",
    "-framework",
    "ApplicationServices",
    "-o",
    binary,
  ]);
  execFileSync(binary, []);
});
