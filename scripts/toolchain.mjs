import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import {
  checkObservation,
  openRun,
  rustObservations,
  saveSuite,
  summarize,
} from "./verification.mjs";

import { cargoEnv } from "./cargo-target.mjs";
import { locateRustSources, sourceFiles } from "./source-snapshot.mjs";
import {
  computeTargetDigests,
  ensureTauriBundleResources,
  loadVerificationCache,
  mappedExpectations,
  partitionCachedRustCrates,
  recordPassedRustCrate,
  saveVerificationCache,
} from "./verification-cache.mjs";
import { manifests as crates, readPlanningSources } from "./verify-changed-plan.mjs";

const [command, ...args] = process.argv.slice(2);
const release =
  (command === "tauri" &&
    args[0] === "build" &&
    !args.includes("--debug") &&
    !args.includes("-d")) ||
  (command === "cargo" && args[0] === "build" && args.includes("--release"));
const env = {
  ...cargoEnv(process.env, { release }),
  CARGO_TERM_COLOR: "never",
  TZ: "Asia/Seoul",
  ...(["verify", "verify-crates", "test-records"].includes(command)
    ? { CARGO_INCREMENTAL: process.env.CARGO_INCREMENTAL ?? "0" }
    : {}),
  PATH: [process.env.PATH, join(homedir(), ".cargo", "bin")].join(delimiter),
};
if (release) {
  const project = process.cwd();
  const roots = new Map();
  for (const [path, label] of [
    [homedir(), "/build/home"],
    [tmpdir(), "/build/tmp"],
    [project, "/build/t2e"],
    [env.CARGO_HOME || join(homedir(), ".cargo"), "/build/cargo"],
    [env.RUSTUP_HOME || join(homedir(), ".rustup"), "/build/rust"],
    [env.CARGO_TARGET_DIR || join(project, "src-tauri/target"), "/build/target"],
  ]) {
    roots.set(resolve(path), label);
    if (existsSync(path)) roots.set(realpathSync(path), label);
  }
  const flags =
    env.CARGO_ENCODED_RUSTFLAGS !== undefined
      ? env.CARGO_ENCODED_RUSTFLAGS.split("\x1f").filter(Boolean)
      : (env.RUSTFLAGS || "").split(/\s+/u).filter(Boolean);
  for (const [from, to] of [...roots].sort(([a], [b]) => a.length - b.length)) {
    flags.push("--remap-path-prefix", `${from}=${to}`);
  }
  if (process.platform === "darwin") flags.push("-C", "link-arg=-Wl,-S");
  env.CARGO_ENCODED_RUSTFLAGS = flags.join("\x1f");
}
const selectedCrates = command === "verify-crates" ? args : crates;
if (selectedCrates.some((manifest) => !crates.includes(manifest)))
  throw Error("Unknown Rust crate");
const cargo = (manifest, ...flags) => ["cargo", ...flags, "--manifest-path", manifest];
let checks = [];
if (command === "format") checks = crates.map((m) => cargo(m, "fmt", "--check"));
if (["verify", "verify-crates"].includes(command)) {
  checks = selectedCrates.map((m) => [
    ...cargo(m, "clippy", "--locked", "--all-targets"),
    "--",
    "-D",
    "warnings",
  ]);
}
const record = ["format", "verify", "verify-crates", "test-records"].includes(command);
function cargoFailure(exit, signal, out) {
  if (signal) return String(signal);
  if (!exit) return null;
  return (
    out
      .split("\n")
      .find((line) => line.startsWith("error:"))
      ?.slice(0, 1024) ?? "Cargo tests failed"
  );
}

async function rustTests(manifest, verification) {
  const args = [
    "test",
    "--locked",
    "--no-fail-fast",
    "--manifest-path",
    manifest,
    "--",
    "--color",
    "never",
    "--format",
    "pretty",
  ];
  const child = spawn("/bin/sh", ["-c", 'exec "$@" 2>&1', "cargo-tests", "cargo", ...args], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const done = once(child, "close");
  let out = "";
  child.stdout.setEncoding("utf8");
  for await (const chunk of child.stdout) {
    process.stdout.write(chunk);
    out += chunk;
  }
  const [exit, signal] = await done;
  const rows = await locateRustSources(manifest, rustObservations(manifest, out));
  await saveSuite(
    verification,
    `rust-${manifest.split("/").slice(0, -1).join("-")}`,
    exit ?? 1,
    rows,
    cargoFailure(exit, signal, out),
  );
  return { exit: exit ?? 1, rows };
}
const run = record ? await openRun() : null;
const isVerify = ["verify", "verify-crates"].includes(command);
const cacheRead = isVerify && process.env.T2E_VERIFY_CACHE === "1";
const cacheWrite = isVerify && process.env.T2E_VERIFY_CACHE_WRITE !== "0";
const cacheFile = resolve(process.env.T2E_VERIFY_CACHE_PATH || ".out/verification/cache/v1.json");
const canUseCache =
  (cacheRead || cacheWrite) && existsSync(".git") && existsSync("quality/source-tests.json");
let rustDigests = null;
let activeCrates = selectedCrates;
const checkRows = [];

if (canUseCache) {
  const [sources, snapshot, planText, cache] = await Promise.all([
    readPlanningSources(),
    sourceFiles(),
    readFile("quality/source-tests.json", "utf8"),
    loadVerificationCache(cacheFile),
  ]);
  rustDigests = computeTargetDigests({
    sources,
    fileHashes: snapshot.files,
    tests: [],
  }).crates;
  if (cacheRead) {
    const expectations = mappedExpectations(JSON.parse(planText));
    const partitioned = partitionCachedRustCrates({
      crates: selectedCrates,
      digests: rustDigests,
      cache,
      expectations,
    });
    activeCrates = partitioned.toRun;
    if (partitioned.cachedCrates.length) {
      checkRows.push(...partitioned.checkRows);
      await saveSuite(run, "check-rust", checkRows.find((row) => row.exit)?.exit ?? 0, checkRows);
      for (const manifest of partitioned.cachedCrates) {
        const cachedRows = partitioned.rustRowsByCrate.get(manifest) ?? [];
        await saveSuite(
          run,
          `rust-${manifest.split("/").slice(0, -1).join("-")}`,
          0,
          cachedRows,
          null,
        );
      }
      console.log(`Rust cache hit: ${partitioned.cachedCrates.join(", ")}`);
    }
    checks = activeCrates.map((m) => [
      ...cargo(m, "clippy", "--locked", "--all-targets"),
      "--",
      "-D",
      "warnings",
    ]);
  }
}

if (isVerify && activeCrates.includes("src-tauri/Cargo.toml")) {
  ensureTauriBundleResources(env);
}

const clippyByManifest = new Map();
for (const [program, ...parameters] of record ? checks : [[command, ...args]]) {
  const startedAt = Date.now();
  const result = spawnSync(program, parameters, { stdio: "inherit", env });
  if (checks.length) {
    const manifest = parameters[parameters.indexOf("--manifest-path") + 1];
    const observation = checkObservation(
      manifest,
      [program, ...parameters],
      result.status ?? 1,
      Date.now() - startedAt,
    );
    clippyByManifest.set(manifest, observation);
    checkRows.push(observation);
    await saveSuite(
      run,
      command === "format" ? "check-rust-format" : "check-rust",
      checkRows.find((row) => row.exit)?.exit ?? 0,
      checkRows,
    );
  }
  if (result.error) {
    if (!record) throw result.error;
    console.error(result.error.message);
  }
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    if (!record || command === "format") break;
  }
}
if (["verify", "verify-crates", "test-records"].includes(command)) {
  const passedCrateRows = new Map();
  for (const manifest of activeCrates) {
    const result = await rustTests(manifest, run);
    if (result.exit) process.exitCode = result.exit;
    else passedCrateRows.set(manifest, result.rows);
  }
  if (cacheWrite && rustDigests && passedCrateRows.size) {
    const latest = await loadVerificationCache(cacheFile);
    for (const [manifest, rows] of passedCrateRows) {
      recordPassedRustCrate({
        cache: latest,
        runId: run.id,
        manifest,
        digest: rustDigests.get(manifest),
        checkRow: clippyByManifest.get(manifest),
        rows,
      });
    }
    await saveVerificationCache(cacheFile, latest);
  }
  await summarize(run);
}

if (
  !process.exitCode &&
  command === "tauri" &&
  args[0] === "build" &&
  !args.includes("--debug") &&
  !args.includes("-d")
) {
  const app = join(
    env.CARGO_TARGET_DIR || resolve("src-tauri/target"),
    "release/bundle/macos/t2e.app",
  );
  if (existsSync(app)) {
    const { publishDesktop } = await import("./local-builds.mjs");
    await publishDesktop(process.cwd(), app);
    console.log("Local app: .out/local-builds/desktop/latest.app");
  }
}
